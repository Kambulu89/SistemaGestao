import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { ConfirmService } from '../ui/confirm';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { Action } from '../ui/load';
import { EntityListPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import { METHOD } from './payments-model';
import { originLink, payableFrom, type PendingRefund, REFUND_ORIGIN } from './refunds-model';

/**
 * Reembolsos a clientes (11.7b): registados nas Vendas (crédito de notas e adiantamentos por usar) e pagos aqui por
 * outra pessoa, que escolhe a conta; a conta move-se e o reembolso fica confirmado nas Vendas.
 */
@Component({
  selector: 'app-finance-refunds',
  imports: [FormsModule, RouterLink, EntityListPage, DataTable, CellDef, ErrorAlert],
  template: `
    <app-entity-list-page
      title="Reembolsos a clientes"
      subtitle="Registados nas Vendas e pagos aqui por outra pessoa: a conta move-se e o reembolso fica confirmado."
      feature="finance"
    >
      @if (act.error(); as err) {
        <app-error-alert [error]="err" [showDetails]="true" />
      }
      <app-data-table
        label="Reembolsos por pagar"
        tableId="finance-refunds"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [loading]="loading()"
        [error]="error()"
        [limit]="200"
        emptyText="Não há reembolsos por pagar."
        (retry)="load()"
      >
        <ng-template appCell="customer" let-row>
          {{ row.customer }}
          <span class="block text-xs text-muted"
            >{{ origin(row.origin.kind) }}
            <a class="link" [routerLink]="link(row.origin)">{{ row.origin.number }}</a> · registado
            por {{ row.createdBy ?? '—' }}</span
          >
        </ng-template>
        <ng-template appCell="amount" let-row>
          <span class="tabular-nums">{{ money(row.amount, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="pay" let-row>
          @if (row.can.execute) {
            <div class="flex flex-wrap items-center gap-2">
              <select
                class="input w-56"
                [attr.aria-label]="'Conta que paga o reembolso de ' + row.customer"
                [attr.data-testid]="'rf-account-' + (row.reference ?? row.id)"
                [(ngModel)]="choice[row.id]"
              >
                <option value="">Escolha a conta…</option>
                @for (a of payable(row); track a.id) {
                  <option [value]="a.id">
                    {{ a.code }} — {{ a.name }} · {{ money(a.balance, row.currency) }}
                  </option>
                }
              </select>
              <button
                type="button"
                class="btn-primary"
                [attr.data-testid]="'rf-pay-' + (row.reference ?? row.id)"
                [disabled]="act.busy() || !choice[row.id]"
                (click)="pay(row)"
              >
                Pagar
              </button>
            </div>
            @if (!payable(row).length) {
              <span class="text-xs text-warning-text"
                >Sem {{ row.method === 'CASH' ? 'caixa' : 'conta bancária' }} com saldo nesta
                entidade e moeda.</span
              >
            }
          } @else {
            <span class="text-xs text-muted">Outra pessoa paga</span>
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceRefunds {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly money = money;
  protected readonly origin = (k: string) => REFUND_ORIGIN[k] ?? k;
  protected readonly link = originLink;
  protected readonly payable = payableFrom;
  protected readonly rows = signal<PendingRefund[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly act = new Action();
  protected choice: Record<string, string> = {};
  protected readonly columns: Column<PendingRefund>[] = [
    { key: 'refundDate', label: 'Data', value: (r) => r.refundDate },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (r) => r.legalEntity.code },
    { key: 'customer', label: 'Cliente', required: true, value: (r) => r.customer },
    {
      key: 'method',
      label: 'Meio',
      hideOnMobile: true,
      value: (r) => `${METHOD[r.method] ?? r.method}${r.reference ? ' · ' + r.reference : ''}`,
    },
    { key: 'amount', label: 'Montante', align: 'end', value: (r) => r.amount },
    { key: 'pay', label: 'Pagar', value: () => '' },
  ];

  constructor() {
    void this.load();
  }

  protected async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.rows.set(await this.api.get<PendingRefund[]>('finance/refunds'));
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async pay(r: PendingRefund) {
    const account = r.accounts.find((a) => a.id === this.choice[r.id]);
    if (!account) return;
    const ok = await this.confirm.ask({
      title: 'Pagar o reembolso',
      message: `Saem ${money(r.amount, r.currency)} de ${account.code} para ${r.customer}. O reembolso fica confirmado nas Vendas. Não se altera depois.`,
      confirmLabel: 'Pagar',
      danger: true,
    });
    if (!ok) return;
    const res = await this.act.run(() =>
      this.api.post(`finance/refunds/${r.id}/execute`, {
        accountId: account.id,
        expectedVersion: r.version,
      }),
    );
    if (!res) return;
    this.toasts.show('Reembolso pago.');
    await this.load();
  }
}
