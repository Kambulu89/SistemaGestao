import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { Workspace } from '../core/workspace';
import { AuditHistory } from '../ui/audit-history';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  DIRECTION,
  EVENT_STATUS,
  eventTone,
  type FinanceEvent,
  TX_KIND,
  TX_STATUS,
  type TreasuryTransaction,
  txTone,
} from './treasury-model';

type Dialog = 'confirm' | 'cancel' | 'reverse' | null;

/**
 * Movimento de tesouraria: confirmação por outra pessoa (a transferência confirma as duas pernas), cancelamento do
 * pendente e estorno do confirmado (contra-movimento, com motivo), com a contabilização e a sua repetição.
 */
@Component({
  selector: 'app-finance-transaction-detail',
  imports: [
    FormsModule,
    RouterLink,
    EntityFormPage,
    FormField,
    FieldControl,
    Modal,
    ErrorAlert,
    AuditHistory,
  ],
  template: `
    <app-entity-form-page
      [title]="x() ? kind(x()!.kind) + ' · ' + x()!.account.code : 'Movimento'"
      [subtitle]="x() ? x()!.description : ''"
      formId="finance-transaction-detail"
      [loading]="!x()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (x(); as t) {
        <section class="card space-y-3" aria-label="Estado" data-testid="ftd-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" [class]="tone(t.status)" data-testid="ftd-status">{{
              status(t.status)
            }}</span>
            <span class="text-sm text-muted">{{ direction(t.direction) }}</span>
            @if (t.decisionReason) {
              <span class="text-sm text-muted">{{ t.decisionReason }}</span>
            }
          </div>
          @if (t.status === 'PENDING') {
            <p class="text-sm text-muted">Ainda não conta no saldo: falta a confirmação.</p>
          }
          <dl class="grid gap-2 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Montante</dt>
              <dd class="font-semibold tabular-nums" data-testid="ftd-amount">
                {{ money(t.amount, t.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Conta</dt>
              <dd>
                <a class="link" [routerLink]="['/financas/contas', t.account.id]">{{
                  t.account.code
                }}</a>
                — {{ t.account.name }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Data-valor</dt>
              <dd>{{ t.valueDate }}</dd>
            </div>
            <div>
              <dt class="text-muted">Categoria</dt>
              <dd>{{ t.category?.name ?? '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Referência</dt>
              <dd>{{ t.reference ?? '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Contraparte</dt>
              <dd>{{ t.counterparty ?? '—' }}</dd>
            </div>
          </dl>
          <p class="text-sm">
            Registado por {{ t.createdBy ?? '—' }} em {{ when(t.createdAt)
            }}{{
              t.confirmedBy
                ? ' · confirmado por ' + t.confirmedBy + ' em ' + when(t.confirmedAt)
                : ''
            }}
          </p>
          @if (t.counterpart; as c) {
            <p class="text-sm" data-testid="ftd-counterpart">
              {{ c.direction === 'IN' ? 'Entra em' : 'Sai de' }}
              <a class="link" [routerLink]="['/financas/movimentos', c.id]">{{ c.account.code }}</a>
              · {{ money(c.amount, c.currency) }} · {{ status(c.status) }}
            </p>
          }
          @if (t.reversalOfId) {
            <p class="text-sm">
              Estorno de
              <a class="link" [routerLink]="['/financas/movimentos', t.reversalOfId]"
                >outro movimento</a
              >.
            </p>
          }
          @if (t.reversedById) {
            <p class="text-sm" data-testid="ftd-reversed">
              Estornado:
              <a class="link" [routerLink]="['/financas/movimentos', t.reversedById]"
                >ver o estorno</a
              >.
            </p>
          }
          @if (t.status === 'PENDING' && !t.can?.confirm) {
            <p class="text-sm text-muted" data-testid="ftd-other">
              Confirma-o outra pessoa (não quem registou) com permissão para confirmar.
            </p>
          }
          @if (dialog() === null && act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="false" />
          }
          <div class="flex flex-wrap gap-2">
            @if (t.can?.confirm) {
              <button
                type="button"
                class="btn-primary"
                data-testid="ftd-confirm"
                (click)="open('confirm')"
              >
                Confirmar
              </button>
            }
            @if (t.can?.cancel) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="ftd-cancel"
                (click)="open('cancel')"
              >
                Cancelar movimento
              </button>
            }
            @if (t.can?.reverse) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="ftd-reverse"
                (click)="open('reverse')"
              >
                Estornar
              </button>
            }
          </div>
        </section>

        @if (t.accounting?.length) {
          <section class="card space-y-2" aria-labelledby="ftd-acc" data-testid="ftd-accounting">
            <h2 id="ftd-acc" class="font-semibold">Contabilização</h2>
            <ul class="space-y-1 text-sm">
              @for (e of t.accounting; track e.id) {
                <li class="flex flex-wrap items-center gap-2">
                  <span class="badge" [class]="etone(e.status)" data-testid="ftd-event-status">{{
                    estatus(e.status)
                  }}</span>
                  {{ e.event }}
                  @if (e.total) {
                    · {{ money(e.total) }}
                  }
                  @if (e.entry) {
                    ·
                    <a
                      class="link"
                      data-testid="ftd-entry"
                      [routerLink]="['/contabilidade/lancamentos', e.entry.id]"
                      >{{ e.entry.number ?? 'lançamento' }}</a
                    >
                  }
                  @if (e.error) {
                    · <em class="text-danger-text">{{ e.error }}</em>
                  }
                  @if (e.status === 'FAILED' && canRetry()) {
                    <button type="button" class="link" data-testid="ftd-retry" (click)="retry(e)">
                      Repetir
                    </button>
                  }
                </li>
              }
            </ul>
          </section>
        }

        <app-audit-history
          entityType="treasury_transaction"
          [entityId]="t.id"
          [refreshKey]="t.version"
        />
      }
    </app-entity-form-page>

    <app-modal [title]="dialogTitle()" [open]="dialog() !== null" (closed)="dialog.set(null)">
      <app-error-alert [error]="act.error()" [showDetails]="false" />
      @if (dialog() === 'confirm') {
        <p class="text-sm">
          Confirma que {{ money(x()?.amount ?? '0', x()?.currency) }}
          {{ x()?.direction === 'IN' ? 'entraram em' : 'saíram de' }} {{ x()?.account?.code }}
          @if (x()?.counterpart; as c) {
            e {{ money(c.amount, c.currency) }}
            {{ c.direction === 'IN' ? 'entraram em' : 'saíram de' }}
            {{ c.account.code }}
          }
          ? O saldo muda e o movimento deixa de se poder alterar.
        </p>
      } @else {
        @if (dialog() === 'reverse') {
          <p class="mb-3 text-sm">
            O estorno é um contra-movimento confirmado já, com a data de hoje{{
              x()?.transferId ? ', nas duas contas da transferência' : ''
            }}. O original fica como está.
          </p>
        }
        <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
          <textarea
            appControl
            class="input min-h-16"
            name="reason"
            data-testid="ftd-reason"
            [(ngModel)]="reason"
          ></textarea>
        </app-field>
      }
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="ftd-ok"
          [disabled]="act.busy()"
          (click)="submit()"
        >
          Confirmar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceTransactionDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  private readonly workspace = inject(Workspace);
  protected readonly x = signal<TreasuryTransaction | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly dialog = signal<Dialog>(null);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = txTone;
  protected readonly etone = eventTone;
  protected readonly status = (s: string) => TX_STATUS[s] ?? s;
  protected readonly estatus = (s: string) => EVENT_STATUS[s] ?? s;
  protected readonly kind = (k: string) => TX_KIND[k] ?? k;
  protected readonly direction = (d: 'IN' | 'OUT') => DIRECTION[d];
  protected readonly canRetry = computed(() => this.workspace.canAny('finance.treasury.manage'));
  protected reason = '';

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected dialogTitle() {
    return {
      confirm: 'Confirmar o movimento',
      cancel: 'Cancelar o movimento',
      reverse: 'Estornar o movimento',
    }[this.dialog() ?? 'confirm'];
  }

  protected async load() {
    this.loadError.set(null);
    try {
      this.set(await this.api.get<TreasuryTransaction>(`finance/transactions/${this.id()}`));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }
  private set(t: TreasuryTransaction) {
    this.x.set(t);
    this.breadcrumbs.setCurrent(`${this.kind(t.kind)} ${t.account.code}`);
  }
  protected back() {
    void this.router.navigate(['/financas/movimentos']);
  }
  protected open(d: Dialog) {
    this.act.error.set(null);
    this.reason = '';
    this.dialog.set(d);
  }

  protected async submit() {
    const t = this.x()!;
    const d = this.dialog()!;
    const res = await this.act.run(() =>
      this.api.post<TreasuryTransaction>(`finance/transactions/${t.id}/${d}`, {
        expectedVersion: t.version,
        ...(d === 'confirm' ? {} : { reason: this.reason }),
      }),
    );
    if (!res) return;
    this.dialog.set(null);
    this.toasts.show(
      {
        confirm: 'Movimento confirmado.',
        cancel: 'Movimento cancelado.',
        reverse: 'Movimento estornado.',
      }[d],
    );
    if (d === 'reverse') await this.router.navigate(['/financas/movimentos', res.id]);
    else this.set(res);
  }

  protected async retry(e: FinanceEvent) {
    const r = await this.act.run(() =>
      this.api.post<FinanceEvent>(`finance/events/${e.id}/retry`, { expectedVersion: e.version }),
    );
    if (!r) return;
    this.toasts.show(
      r.status === 'POSTED' ? 'Evento lançado.' : 'Evento repetido: ' + this.estatus(r.status),
    );
    await this.load();
  }
}
