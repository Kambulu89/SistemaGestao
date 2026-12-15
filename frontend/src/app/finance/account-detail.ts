import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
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
  type CashSession,
  countDifference,
  DIRECTION,
  type FinancialAccount,
  KIND,
  signedAmount,
  TX_KIND,
  TX_STATUS,
  type TreasuryTransaction,
  txTone,
} from './treasury-model';

type Dialog = 'open' | 'close' | 'edit' | null;

/**
 * Conta financeira: saldo (só confirmados), banco com o identificador mascarado, sessão de caixa (abrir e fechar com
 * contagem; a diferença exige motivo), últimos movimentos e histórico das sessões.
 */
@Component({
  selector: 'app-finance-account-detail',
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
      [title]="a() ? a()!.code + ' — ' + a()!.name : 'Conta financeira'"
      [subtitle]="
        a() ? kind(a()!.kind) + ' · ' + a()!.legalEntity.code + ' · ' + a()!.currency : ''
      "
      formId="finance-account-detail"
      [loading]="!a()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (a(); as x) {
        <section class="card space-y-3" aria-label="Saldo e estado" data-testid="fad-state">
          <dl class="grid gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Saldo</dt>
              <dd class="text-lg font-semibold tabular-nums" data-testid="fad-balance">
                {{ money(x.balance, x.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Estado</dt>
              <dd>{{ x.status === 'ACTIVE' ? 'Activa' : 'Inactiva' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Saldo negativo</dt>
              <dd>{{ x.allowNegative ? 'Permitido' : 'Não permitido' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Por confirmar</dt>
              <dd data-testid="fad-pending">{{ x.pendingCount ?? 0 }} movimento(s)</dd>
            </div>
            @if (x.bank) {
              <div class="sm:col-span-2">
                <dt class="text-muted">Banco</dt>
                <dd>
                  {{ x.bank.bankName }} · {{ x.bank.holderName }} ·
                  <span data-testid="fad-identifier">{{ x.bank.identifier ?? '—' }}</span>
                </dd>
              </div>
            }
            @if (x.branch) {
              <div>
                <dt class="text-muted">Filial</dt>
                <dd>{{ x.branch.code }}</dd>
              </div>
            }
          </dl>
          @if (dialog() === null && act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="false" />
          }
          <div class="flex flex-wrap gap-2">
            @if (x.can?.move) {
              <a
                class="btn-primary"
                data-testid="fad-move"
                routerLink="/financas/movimentos/novo"
                [queryParams]="{ accountId: x.id }"
                >Novo movimento</a
              >
            }
            @if (x.can?.openSession) {
              <button
                type="button"
                class="btn-primary"
                data-testid="fad-open"
                (click)="open('open')"
              >
                Abrir caixa
              </button>
            }
            @if (x.can?.closeSession) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="fad-close"
                (click)="open('close')"
              >
                Fechar caixa
              </button>
            }
            @if (x.can?.edit) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="fad-edit"
                (click)="open('edit')"
              >
                Alterar
              </button>
            }
          </div>
        </section>

        @if (x.kind === 'CASH') {
          <section class="card space-y-2" aria-labelledby="fad-session-title">
            <h2 id="fad-session-title" class="font-semibold">Sessão de caixa</h2>
            @if (x.openSession; as s) {
              <p class="text-sm" data-testid="fad-session">
                Aberta por {{ s.openedBy ?? '—' }} em {{ when(s.openedAt) }} · contado na abertura
                {{ money(s.openingCounted, x.currency) }}
                @if (s.openingReason) {
                  · {{ s.openingReason }}
                }
              </p>
            } @else {
              <p class="text-sm text-muted" data-testid="fad-session">
                Fechada: o dinheiro só entra ou sai com a caixa aberta.
              </p>
            }
            @if (sessions().length) {
              <app-data-table
                label="Sessões de caixa"
                tableId="finance-sessions"
                [columns]="sessionColumns"
                [rows]="sessions()"
                [total]="sessions().length"
                [limit]="50"
              />
            }
          </section>
        }

        <section class="card space-y-2" aria-labelledby="fad-moves-title">
          <h2 id="fad-moves-title" class="font-semibold">Movimentos</h2>
          <app-data-table
            label="Movimentos da conta"
            tableId="finance-account-moves"
            [columns]="moveColumns"
            [rows]="moves()"
            [total]="movesTotal()"
            [limit]="50"
            emptyText="Ainda não há movimentos."
          >
            <ng-template appCell="description" let-row>
              <a class="link" [routerLink]="['/financas/movimentos', row.id]">{{
                row.description
              }}</a>
            </ng-template>
            <ng-template appCell="amount" let-row>
              <span class="tabular-nums">{{ money(signed(row.direction, row.amount)) }}</span>
            </ng-template>
            <ng-template appCell="status" let-row>
              <span class="badge" [class]="tone(row.status)" data-testid="fad-move-status">{{
                status(row.status)
              }}</span>
            </ng-template>
          </app-data-table>
        </section>

        <app-audit-history
          entityType="financial_account"
          [entityId]="x.id"
          [refreshKey]="x.version"
        />
      }
    </app-entity-form-page>

    <app-modal [title]="dialogTitle()" [open]="dialog() !== null" (closed)="dialog.set(null)">
      <app-error-alert [error]="act.error()" [showDetails]="false" />
      @if (dialog() === 'edit') {
        <div class="space-y-3">
          <app-field label="Nome" [required]="true" [error]="act.field('name')">
            <input appControl class="input" name="name" [(ngModel)]="edit.name" />
          </app-field>
          <app-field label="Estado" [error]="act.field('status')">
            <select
              appControl
              class="input"
              name="status"
              data-testid="fad-status"
              [(ngModel)]="edit.status"
            >
              <option value="ACTIVE">Activa</option>
              <option value="INACTIVE">Inactiva</option>
            </select>
          </app-field>
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" name="neg" [(ngModel)]="edit.allowNegative" />
            Permitir saldo negativo
          </label>
        </div>
      } @else {
        <p class="mb-3 text-sm">
          Conte o dinheiro na caixa. Saldo esperado:
          <strong data-testid="fad-expected">{{ money(a()?.balance ?? '0', a()?.currency) }}</strong
          >.
        </p>
        <div class="space-y-3">
          <app-field label="Valor contado" [required]="true" [error]="act.field('counted')">
            <input
              appControl
              class="input w-40"
              inputmode="decimal"
              name="counted"
              data-testid="fad-counted"
              [(ngModel)]="count.counted"
              (ngModelChange)="onCounted($event)"
            />
          </app-field>
          @if (difference(); as d) {
            @if (d !== '0.00') {
              <p class="text-sm text-warning-text" data-testid="fad-difference">
                Diferença de {{ money(d, a()?.currency) }}: fica registada como movimento, com o
                motivo.
              </p>
            }
          }
          <app-field label="Motivo da diferença" [error]="act.field('reason')">
            <textarea
              appControl
              class="input min-h-16"
              name="reason"
              data-testid="fad-reason"
              [(ngModel)]="count.reason"
            ></textarea>
          </app-field>
        </div>
      }
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Cancelar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="fad-ok"
          [disabled]="act.busy()"
          (click)="submit()"
        >
          Confirmar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceAccountDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly a = signal<FinancialAccount | null>(null);
  protected readonly moves = signal<TreasuryTransaction[]>([]);
  protected readonly movesTotal = signal(0);
  protected readonly sessions = signal<CashSession[]>([]);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly dialog = signal<Dialog>(null);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = txTone;
  protected readonly signed = signedAmount;
  protected readonly kind = (k: 'BANK' | 'CASH') => KIND[k];
  protected readonly status = (s: string) => TX_STATUS[s] ?? s;
  protected count = { counted: '', reason: '' };
  protected edit = { name: '', status: 'ACTIVE', allowNegative: false };
  private readonly counted = signal('');
  protected readonly difference = computed(() =>
    this.counted() ? countDifference(this.counted(), this.a()?.balance ?? '0') : null,
  );
  protected readonly moveColumns: Column<TreasuryTransaction>[] = [
    { key: 'valueDate', label: 'Data' },
    { key: 'description', label: 'Descrição', required: true, value: (t) => t.description },
    { key: 'kind', label: 'Tipo', hideOnMobile: true, value: (t) => TX_KIND[t.kind] ?? t.kind },
    {
      key: 'direction',
      label: 'Sentido',
      hideOnMobile: true,
      value: (t) => DIRECTION[t.direction],
    },
    { key: 'amount', label: 'Montante', align: 'end', value: (t) => t.amount },
    { key: 'status', label: 'Estado', value: (t) => TX_STATUS[t.status] },
  ];
  protected readonly sessionColumns: Column<CashSession>[] = [
    { key: 'openedAt', label: 'Aberta', value: (s) => formatDateTime(s.openedAt) },
    { key: 'openedBy', label: 'Por', hideOnMobile: true, value: (s) => s.openedBy ?? '—' },
    {
      key: 'closedAt',
      label: 'Fechada',
      value: (s) => (s.closedAt ? formatDateTime(s.closedAt) : 'Aberta'),
    },
    {
      key: 'closing',
      label: 'Esperado · contado',
      align: 'end',
      value: (s) =>
        s.closingCounted === null
          ? '—'
          : `${money(s.closingExpected)} · ${money(s.closingCounted)}`,
    },
    {
      key: 'reason',
      label: 'Motivo',
      hideOnMobile: true,
      value: (s) => s.closingReason ?? s.openingReason ?? '—',
    },
  ];

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected dialogTitle() {
    return { open: 'Abrir a caixa', close: 'Fechar a caixa', edit: 'Alterar a conta' }[
      this.dialog() ?? 'open'
    ];
  }

  protected async load() {
    this.loadError.set(null);
    try {
      const a = await this.api.get<FinancialAccount>(`finance/accounts/${this.id()}`);
      this.set(a);
      await this.related(a);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }
  private set(a: FinancialAccount) {
    this.a.set(a);
    this.breadcrumbs.setCurrent(a.code);
  }
  private async related(a: FinancialAccount) {
    const page = await this.api.page<TreasuryTransaction>('finance/transactions', {
      accountId: a.id,
      limit: 50,
    });
    this.moves.set(page.items);
    this.movesTotal.set(page.total);
    this.sessions.set(
      a.kind === 'CASH'
        ? await this.api.get<CashSession[]>(`finance/accounts/${a.id}/sessions`)
        : [],
    );
  }
  protected back() {
    void this.router.navigate(['/financas/contas']);
  }
  protected open(d: Dialog) {
    const a = this.a()!;
    this.act.error.set(null);
    this.count = { counted: '', reason: '' };
    this.counted.set('');
    this.edit = { name: a.name, status: a.status, allowNegative: a.allowNegative };
    this.dialog.set(d);
  }

  protected async submit() {
    const a = this.a()!;
    const d = this.dialog()!;
    this.counted.set(this.count.counted);
    const body = {
      counted: this.count.counted.trim().replace(',', '.'),
      reason: this.count.reason.trim() || null,
    };
    const res = await this.act.run(() => {
      if (d === 'edit')
        return this.api.patch<FinancialAccount>(`finance/accounts/${a.id}`, {
          ...this.edit,
          expectedVersion: a.version,
        });
      if (d === 'open')
        return this.api.post<FinancialAccount>(`finance/accounts/${a.id}/sessions`, body);
      return this.api.post<FinancialAccount>(`finance/cash-sessions/${a.openSession!.id}/close`, {
        ...body,
        expectedVersion: a.openSession!.version,
      });
    });
    if (!res) return;
    this.set(res);
    this.dialog.set(null);
    this.toasts.show(
      { open: 'Caixa aberta.', close: 'Caixa fechada.', edit: 'Conta alterada.' }[d],
    );
    await this.related(res);
  }

  protected onCounted(v: string) {
    this.counted.set(v);
  }
}
