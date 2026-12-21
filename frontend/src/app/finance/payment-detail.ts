import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { ConfirmService } from '../ui/confirm';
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
  type PaymentReversal,
  paymentTone,
  REVERSAL_STATUS,
  reversalTone,
} from './payments-model';
import { ORIGIN } from './titles-model';

type Alloc = NonNullable<FinancePayment['allocations']>[number];
type Dialog = 'confirm' | 'cancel' | 'reversal' | 'reject' | 'withdraw' | null;
const REASON_DIALOGS: Dialog[] = ['cancel', 'reversal', 'reject', 'withdraw'];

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
          @if (x.isSupplierAdvance) {
            <p class="text-sm" data-testid="fpd-advance-info">
              Adiantamento ao fornecedor, sem factura.
              @if (x.supplierAdvance; as sa) {
                Saldo {{ money(sa.balance, x.currency) }} ·
                <a class="link" [routerLink]="['/financas/adiantamentos-fornecedores', sa.id]"
                  >ver o adiantamento</a
                >
              } @else {
                Nasce quando for executado.
              }
            </p>
          }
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

        @if (x.reversal || x.canRequestReversal) {
          <section
            class="card space-y-2"
            aria-labelledby="fpd-rev-title"
            data-testid="fpd-reversal"
          >
            <h2 id="fpd-rev-title" class="font-semibold">Estorno</h2>
            @if (x.reversal; as r) {
              <div class="flex flex-wrap items-center gap-2">
                <span class="badge" [class]="revTone(r.status)" data-testid="fpd-rev-status">{{
                  revStatus(r.status)
                }}</span>
                <span class="text-sm">{{ r.reason }}</span>
              </div>
              <p class="text-sm text-muted">
                Pedido por {{ r.requestedBy ?? '—' }} em {{ when(r.requestedAt)
                }}{{
                  r.decidedBy ? ' · decidido por ' + r.decidedBy + ' em ' + when(r.decidedAt) : ''
                }}{{ r.decisionReason ? ' · ' + r.decisionReason : '' }}
              </p>
              @if (r.treasuryTransactionId) {
                <a
                  class="link text-sm"
                  data-testid="fpd-rev-movement"
                  [routerLink]="['/financas/movimentos', r.treasuryTransactionId]"
                  >Ver o contra-movimento da conta</a
                >
              }
            } @else {
              <p class="text-sm text-muted">
                Um estorno desfaz a liquidação nas origens (o recibo é anulado, em simulação; o
                pagamento ao fornecedor ou de salários volta a ficar por pagar) e devolve o
                movimento da conta. Outra pessoa executa-o.
              </p>
            }
            <div class="flex flex-wrap gap-2">
              @if (x.canRequestReversal) {
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="fpd-rev-request"
                  (click)="open('reversal')"
                >
                  Pedir estorno
                </button>
              }
              @if (x.reversal?.can?.execute) {
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="fpd-rev-execute"
                  [disabled]="act.busy()"
                  (click)="executeReversal()"
                >
                  Executar estorno
                </button>
              }
              @if (x.reversal?.can?.reject) {
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="fpd-rev-reject"
                  (click)="open('reject')"
                >
                  Recusar
                </button>
              }
              @if (x.reversal?.can?.cancel) {
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="fpd-rev-withdraw"
                  (click)="open('withdraw')"
                >
                  Anular o pedido
                </button>
              }
            </div>
          </section>
        }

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
              @if (row.originSettlementId && x.status === 'REVERSED') {
                <span class="badge bg-danger-soft text-danger-text" data-testid="fpd-settled"
                  >Estornado na origem</span
                >
              } @else if (row.originSettlementId) {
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

    <app-modal [title]="dialogTitle()" [open]="dialog() !== null" (closed)="dialog.set(null)">
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      @if (dialog() === 'confirm') {
        <p class="text-sm">
          {{ p()?.direction === 'IN' ? 'Confirma que entraram' : 'Confirma que saíram' }}
          {{ money(p()?.amount ?? '0', p()?.currency) }} na conta {{ p()?.account?.code }}? Cada
          título fica liquidado na origem e a conta move-se. Não se altera depois.
        </p>
      } @else {
        @if (dialog() === 'reversal') {
          <p class="mb-2 text-sm">
            O pedido fica pendente: outra pessoa executa-o ou recusa-o. Nada muda até lá.
          </p>
        }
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
  private readonly confirmService = inject(ConfirmService);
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
  protected readonly revStatus = (s: string) => REVERSAL_STATUS[s] ?? s;
  protected readonly revTone = reversalTone;
  protected readonly dialogTitle = () =>
    ({
      confirm: 'Executar',
      cancel: 'Cancelar',
      reversal: 'Pedir estorno',
      reject: 'Recusar o estorno',
      withdraw: 'Anular o pedido de estorno',
    })[this.dialog() ?? 'cancel'];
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
    {
      key: 'settled',
      label: 'Origem',
      value: (a) =>
        !a.originSettlementId ? '—' : this.p()?.status === 'REVERSED' ? 'Estornado' : 'Liquidado',
    },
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
    const rev = p.reversal;
    const reason = { reason: this.reason };
    const call = (): Promise<unknown> => {
      if (d === 'reversal')
        return this.api.post(`finance/payments/${p.id}/reversal`, {
          requestKey: `estorno-${crypto.randomUUID()}`,
          ...reason,
        });
      if (d === 'reject' || d === 'withdraw')
        return this.api.post(
          `finance/payment-reversals/${rev!.id}/${d === 'reject' ? 'reject' : 'cancel'}`,
          { expectedVersion: rev!.version, ...reason },
        );
      return this.api.post<FinancePayment>(`finance/payments/${p.id}/${d}`, {
        expectedVersion: p.version,
        ...(REASON_DIALOGS.includes(d) ? reason : {}),
      });
    };
    const res = await this.act.run(call);
    if (!res) return;
    this.dialog.set(null);
    await this.load();
    this.toasts.show(
      {
        confirm: 'Executado: títulos liquidados.',
        cancel: 'Cancelado.',
        reversal: 'Estorno pedido: falta a decisão de outra pessoa.',
        reject: 'Estorno recusado.',
        withdraw: 'Pedido de estorno anulado.',
      }[d],
    );
  }

  protected async executeReversal() {
    const p = this.p()!;
    const rev = p.reversal!;
    const ok = await this.confirmService.ask({
      title: 'Executar o estorno',
      message: `${p.direction === 'IN' ? 'Saem' : 'Voltam'} ${money(p.amount, p.currency)} ${
        p.direction === 'IN' ? 'da' : 'para a'
      } conta ${p.account.code}. Nas origens, ${
        p.direction === 'IN'
          ? 'o recibo é anulado (em simulação) e as facturas voltam a ficar em dívida'
          : 'o pagamento é estornado e a dívida volta a ficar por pagar'
      }. Não se desfaz.`,
      confirmLabel: 'Executar estorno',
      danger: true,
    });
    if (!ok) return;
    const res = await this.act.run(() =>
      this.api.post<PaymentReversal>(`finance/payment-reversals/${rev.id}/execute`, {
        expectedVersion: rev.version,
      }),
    );
    if (!res) return;
    await this.load();
    this.toasts.show('Estornado: liquidação desfeita e conta devolvida.');
  }
}
