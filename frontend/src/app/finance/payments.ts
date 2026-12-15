import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { FilterBar, type FilterDef } from '../ui/filter-bar';
import { ListState } from '../ui/list-state';
import { EntityListPage } from '../ui/templates';
import { money } from '../inventory/valuation-model';
import {
  type FinancePayment,
  METHOD,
  PAYMENT_DIRECTION,
  PAYMENT_STATUS,
  paymentTone,
} from './payments-model';

/**
 * Pagamentos e recebimentos (11.3): afectados a títulos da carteira; executados por outra pessoa, liquidam nas origens
 * e movem a conta.
 */
@Component({
  selector: 'app-finance-payments',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef],
  template: `
    <app-entity-list-page
      title="Pagamentos e recebimentos"
      subtitle="Registar não é executar: outra pessoa executa, e só então os títulos ficam liquidados e a conta se move."
      feature="finance"
    >
      @if (canRegister()) {
        <div actions class="flex flex-wrap gap-2">
          <a
            class="btn-secondary"
            routerLink="/financas/pagamentos/novo"
            [queryParams]="{ direction: 'IN' }"
            data-testid="fp-new-in"
            >Novo recebimento</a
          >
          <a
            class="btn-primary"
            routerLink="/financas/pagamentos/novo"
            [queryParams]="{ direction: 'OUT' }"
            data-testid="fp-new-out"
            >Novo pagamento</a
          >
        </div>
      }
      <app-filter-bar
        id="fp"
        label="pagamentos"
        placeholder="Contraparte ou referência"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Pagamentos e recebimentos"
        tableId="finance-payments"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há pagamentos nem recebimentos."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="party" let-row>
          <a class="link" [routerLink]="['/financas/pagamentos', row.id]" data-testid="fp-link">{{
            row.party
          }}</a>
        </ng-template>
        <ng-template appCell="amount" let-row>
          <span class="tabular-nums">{{ money(row.amount, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status)" data-testid="fp-status">{{
            status(row.status)
          }}</span>
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinancePayments {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly tone = paymentTone;
  protected readonly status = (s: string) => PAYMENT_STATUS[s] ?? s;
  protected readonly canRegister = computed(() => this.workspace.canAny('finance.payments.manage'));
  protected readonly filters: FilterDef[] = [
    {
      key: 'direction',
      label: 'Tipo',
      options: Object.entries(PAYMENT_DIRECTION).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'status',
      label: 'Estado',
      options: Object.entries(PAYMENT_STATUS).map(([value, label]) => ({ value, label })),
    },
  ];
  protected readonly columns: Column<FinancePayment>[] = [
    { key: 'valueDate', label: 'Data' },
    { key: 'party', label: 'Contraparte', required: true, value: (p) => p.party },
    { key: 'direction', label: 'Tipo', value: (p) => PAYMENT_DIRECTION[p.direction] },
    { key: 'account', label: 'Conta', hideOnMobile: true, value: (p) => p.account.code },
    {
      key: 'method',
      label: 'Meio',
      hideOnMobile: true,
      value: (p) => METHOD[p.method] ?? p.method,
    },
    {
      key: 'reference',
      label: 'Referência',
      hiddenByDefault: true,
      value: (p) => p.reference ?? '—',
    },
    { key: 'amount', label: 'Montante', align: 'end', value: (p) => p.amount },
    { key: 'status', label: 'Estado', value: (p) => PAYMENT_STATUS[p.status] },
  ];
  protected readonly list = new ListState<FinancePayment>(this.api, {
    url: 'finance/payments',
    filterKeys: ['direction', 'status'],
    sortFields: [],
    limit: 25,
  });
}
