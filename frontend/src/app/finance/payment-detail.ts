import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  type FinancePayment,
  METHOD,
  PAYMENT_DIRECTION,
  PAYMENT_STATUS,
  paymentTone,
} from './payments-model';
import { ORIGIN } from './titles-model';

type Alloc = NonNullable<FinancePayment['allocations']>[number];
type Dialog = 'confirm' | 'cancel' | null;

/**
 * Pagamento ou recebimento: dados, títulos afectados e o registo criado em cada origem; execução por outra pessoa
 * (liquida nas origens e move a conta, tudo ou nada) ou cancelamento com motivo.
 */
@Component({
  selector: 'app-finance-payment-detail',
  imports: [
    FormsModule,
    RouterLink,
    EntityFormPage,
    DataTable,
    CellDef,
    FormField,
    FieldControl,
    Modal,
    ErrorAlert,
    AuditHistory,
  ],
  template: `
    <app-entity-form-page
      [title]="p() ? direction(p()!.direction) + ' · ' + p()!.party : 'Pagamento'"
      [subtitle]="p() ? p()!.legalEntity.code + ' · ' + p()!.account.code : ''"
      formId="finance-payment-detail"
      [loading]="!p()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (p(); as x) {
        <section class="card space-y-3" aria-label="Estado" data-testid="fpd-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" [class]="tone(x.status)" data-testid="fpd-status">{{
              status(x.status)
            }}</span>
            @if (x.decisionReason) {
              <span class="text-sm text-muted">{{ x.decisionReason }}</span>
            }
          </div>
          @if (x.status === 'PENDING') {
            <p class="text-sm text-muted">
              Ainda não liquidou nada: quem executa tem de ser outra pessoa.
            </p>
          }
          <dl class="grid gap-2 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Montante</dt>
              <dd class="text-lg font-semibold tabular-nums" data-testid="fpd-amount">
                {{ money(x.amount, x.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Meio · referência</dt>
              <dd>{{ method(x.method) }}{{ x.reference ? ' · ' + x.reference : '' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Data</dt>
              <dd>{{ x.valueDate }}</dd>
            </div>
            <div>
              <dt class="text-muted">Conta</dt>
              <dd>{{ x.account.code }} — {{ x.account.name }}</dd>
            </div>
            @if (x.advance !== '0.00') {
              <div>
                <dt class="text-muted">Adiantamento do cliente</dt>
                <dd class="tabular-nums" data-testid="fpd-advance">
                  {{ money(x.advance, x.currency) }}
                </dd>
              </div>
            }
          </dl>
          <p class="text-sm">
            Registado por {{ x.createdBy ?? '—' }} em {{ when(x.createdAt)
            }}{{
              x.confirmedBy
                ? ' · executado por ' + x.confirmedBy + ' em ' + when(x.confirmedAt)
                : ''
            }}
          </p>
          @if (x.treasuryTransactionId) {
            <a
              class="link text-sm"
              data-testid="fpd-movement"
              [routerLink]="['/financas/movimentos', x.treasuryTransactionId]"
              >Ver o movimento da conta</a
            >
          }
          @if (dialog() === null && act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="true" />
          }
          <div class="flex flex-wrap gap-2">
            @if (x.can?.confirm) {
              <button
                type="button"
                class="btn-primary"
                data-testid="fpd-confirm"
                (click)="open('confirm')"
              >
                Executar
              </button>
            }
            @if (x.can?.cancel) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="fpd-cancel"
                (click)="open('cancel')"
              >
                Cancelar
              </button>
            }
          </div>
        </section>

        <section class="card space-y-2" aria-labelledby="fpd-alloc-title">
          <h2 id="fpd-alloc-title" class="font-semibold">Títulos</h2>
          <app-data-table
            label="Títulos do pagamento"
            tableId="finance-payment-allocations"
            [columns]="columns"
            [rows]="x.allocations ?? []"
            [total]="x.allocations?.length ?? 0"
            [limit]="100"
          >
            <ng-template appCell="originRef" let-row>
              <a class="link" [routerLink]="['/financas/titulos', row.titleId]">{{
                row.originRef
              }}</a>
              <span class="block text-xs text-muted">{{ origin(row.originType) }}</span>
            </ng-template>
            <ng-template appCell="settled" let-row>
              @if (row.originSettlementId) {
                <span class="badge bg-success-soft text-success-text" data-testid="fpd-settled"
                  >Liquidado na origem</span
                >
              } @else {
                —
              }
            </ng-template>
          </app-data-table>
        </section>

        <app-audit-history
          entityType="finance_payment"
          [entityId]="x.id"
          [refreshKey]="x.version"
        />
      }
    </app-entity-form-page>

    <app-modal
      [title]="dialog() === 'confirm' ? 'Executar' : 'Cancelar'"
      [open]="dialog() !== null"
      (closed)="dialog.set(null)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      @if (dialog() === 'confirm') {
        <p class="text-sm">
          {{ p()?.direction === 'IN' ? 'Confirma que entraram' : 'Confirma que saíram' }}
          {{ money(p()?.amount ?? '0', p()?.currency) }} na conta {{ p()?.account?.code }}? Cada
          título fica liquidado na origem e a conta move-se. Não se altera depois.
        </p>
      } @else {
        <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
          <textarea
            appControl
            class="input min-h-16"
            name="reason"
            data-testid="fpd-reason"
            [(ngModel)]="reason"
          ></textarea>
        </app-field>
      }
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="fpd-ok"
          [disabled]="act.busy()"
          (click)="submit()"
        >
          Confirmar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinancePaymentDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly p = signal<FinancePayment | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly dialog = signal<Dialog>(null);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = paymentTone;
  protected readonly status = (s: string) => PAYMENT_STATUS[s] ?? s;
  protected readonly direction = (d: string) => PAYMENT_DIRECTION[d] ?? d;
  protected readonly method = (m: string) => METHOD[m] ?? m;
  protected readonly origin = (o: string) => ORIGIN[o] ?? o;
  protected reason = '';
  protected readonly columns: Column<Alloc>[] = [
    { key: 'originRef', label: 'Título', required: true, value: (a) => a.originRef },
    { key: 'amount', label: 'Afectado', align: 'end', value: (a) => money(a.amount) },
    {
      key: 'titleOpen',
      label: 'Em aberto agora',
      align: 'end',
      hideOnMobile: true,
      value: (a) => money(a.titleOpen),
    },
    { key: 'settled', label: 'Origem', value: (a) => (a.originSettlementId ? 'Liquidado' : '—') },
  ];

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load() {
    this.loadError.set(null);
    try {
      this.set(await this.api.get<FinancePayment>(`finance/payments/${this.id()}`));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }
  private set(p: FinancePayment) {
    this.p.set(p);
    this.breadcrumbs.setCurrent(`${this.direction(p.direction)} ${p.party}`);
  }
  protected back() {
    void this.router.navigate(['/financas/pagamentos']);
  }
  protected open(d: Dialog) {
    this.act.error.set(null);
    this.reason = '';
    this.dialog.set(d);
  }
  protected async submit() {
    const p = this.p()!;
    const d = this.dialog()!;
    const res = await this.act.run(() =>
      this.api.post<FinancePayment>(`finance/payments/${p.id}/${d}`, {
        expectedVersion: p.version,
        ...(d === 'cancel' ? { reason: this.reason } : {}),
      }),
    );
    if (!res) return;
    this.set(res);
    this.dialog.set(null);
    this.toasts.show(d === 'confirm' ? 'Executado: títulos liquidados.' : 'Cancelado.');
  }
}
