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
  DIRECTION,
  signedAmount,
  TX_KIND,
  TX_STATUS,
  type TreasuryTransaction,
  txTone,
} from './treasury-model';

/** Movimentos de tesouraria (11.1): pendentes (por confirmar), confirmados (só de acréscimo) e cancelados. */
@Component({
  selector: 'app-finance-transactions',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef],
  template: `
    <app-entity-list-page
      title="Movimentos de tesouraria"
      subtitle="Registar não é confirmar: um movimento só conta no saldo depois de outra pessoa o confirmar. Confirmado não se altera; corrige-se com estorno."
      feature="finance"
    >
      @if (canMove()) {
        <div actions class="flex flex-wrap gap-2">
          <a
            class="btn-secondary"
            routerLink="/financas/transferencias/nova"
            data-testid="ft-transfer"
            >Transferência</a
          >
          <a class="btn-primary" routerLink="/financas/movimentos/novo" data-testid="ft-new"
            >Novo movimento</a
          >
        </div>
      }
      <app-filter-bar
        id="ft"
        label="movimentos"
        placeholder="Descrição, referência ou entidade"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Movimentos de tesouraria"
        tableId="finance-transactions"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há movimentos."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="description" let-row>
          <a class="link" [routerLink]="['/financas/movimentos', row.id]" data-testid="ft-link">{{
            row.description
          }}</a>
        </ng-template>
        <ng-template appCell="amount" let-row>
          <span class="tabular-nums">{{
            money(signed(row.direction, row.amount), row.currency)
          }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status)" data-testid="ft-status">{{
            status(row.status)
          }}</span>
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceTransactions {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly signed = signedAmount;
  protected readonly tone = txTone;
  protected readonly status = (s: string) => TX_STATUS[s] ?? s;
  protected readonly canMove = computed(
    () =>
      this.workspace.canAny('finance.treasury.manage') ||
      this.workspace.canAny('finance.cash.operate'),
  );
  protected readonly filters: FilterDef[] = [
    {
      key: 'status',
      label: 'Estado',
      options: Object.entries(TX_STATUS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'kind',
      label: 'Tipo',
      options: Object.entries(TX_KIND).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'direction',
      label: 'Sentido',
      options: Object.entries(DIRECTION).map(([value, label]) => ({ value, label })),
    },
    { key: 'from', label: 'Desde', type: 'date' },
    { key: 'to', label: 'Até', type: 'date' },
  ];
  protected readonly columns: Column<TreasuryTransaction>[] = [
    { key: 'valueDate', label: 'Data' },
    { key: 'description', label: 'Descrição', required: true, value: (t) => t.description },
    { key: 'account', label: 'Conta', value: (t) => t.account.code },
    { key: 'kind', label: 'Tipo', hideOnMobile: true, value: (t) => TX_KIND[t.kind] ?? t.kind },
    {
      key: 'category',
      label: 'Categoria',
      hiddenByDefault: true,
      value: (t) => t.category?.name ?? '—',
    },
    {
      key: 'reference',
      label: 'Referência',
      hideOnMobile: true,
      value: (t) => t.reference ?? '—',
    },
    { key: 'amount', label: 'Montante', align: 'end', value: (t) => t.amount },
    { key: 'status', label: 'Estado', value: (t) => TX_STATUS[t.status] },
    {
      key: 'createdBy',
      label: 'Registado por',
      hiddenByDefault: true,
      value: (t) => t.createdBy ?? '—',
    },
  ];
  protected readonly list = new ListState<TreasuryTransaction>(this.api, {
    url: 'finance/transactions',
    filterKeys: ['status', 'kind', 'direction', 'from', 'to'],
    sortFields: [],
    limit: 25,
  });
}
