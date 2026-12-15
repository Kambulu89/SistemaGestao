import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { EntityListPage } from '../ui/templates';
import { money } from '../inventory/valuation-model';
import { type ReconAccount } from './reconciliation-model';

/** Conciliação bancária (11.6): contas bancárias com o que falta conciliar e o último extracto importado. */
@Component({
  selector: 'app-finance-reconciliation',
  imports: [RouterLink, EntityListPage, DataTable, CellDef],
  template: `
    <app-entity-list-page
      title="Conciliação bancária"
      subtitle="Liga cada linha do extracto aos movimentos da tesouraria — automática só quando a escolha é única e explicável."
      feature="finance"
    >
      <app-data-table
        label="Contas bancárias a conciliar"
        tableId="finance-reconciliation-accounts"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [loading]="loading()"
        [error]="error()"
        [limit]="200"
        emptyText="Sem contas bancárias."
        (retry)="load()"
      >
        <ng-template appCell="account" let-row>
          <a class="link" [routerLink]="['/financas/conciliacao', row.id]" data-testid="rc-link"
            >{{ row.code }} — {{ row.name }}</a
          >
        </ng-template>
        <ng-template appCell="balance" let-row>
          <span class="tabular-nums">{{ money(row.balance, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="unreconciledLines" let-row>
          @if (row.unreconciledLines) {
            <span class="badge bg-warning-soft text-warning-text" data-testid="rc-open">{{
              row.unreconciledLines
            }}</span>
          } @else {
            <span class="text-muted">0</span>
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceReconciliation {
  private readonly api = inject(Api);
  protected readonly money = money;
  protected readonly rows = signal<ReconAccount[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly columns: Column<ReconAccount>[] = [
    { key: 'account', label: 'Conta', required: true, value: (a) => `${a.code} — ${a.name}` },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (a) => a.legalEntity.code },
    { key: 'balance', label: 'Saldo na tesouraria', align: 'end', value: (a) => a.balance },
    {
      key: 'lastStatementTo',
      label: 'Último extracto até',
      hideOnMobile: true,
      value: (a) => a.lastStatementTo ?? '—',
    },
    {
      key: 'unreconciledLines',
      label: 'Linhas por conciliar',
      align: 'end',
      value: (a) => String(a.unreconciledLines),
    },
    {
      key: 'pendingReceipts',
      label: 'Recebimentos pendentes',
      align: 'end',
      hideOnMobile: true,
      value: (a) => String(a.pendingReceipts),
    },
  ];

  constructor() {
    void this.load();
  }

  protected async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.rows.set(await this.api.get<ReconAccount[]>('finance/reconciliation/accounts'));
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }
}
