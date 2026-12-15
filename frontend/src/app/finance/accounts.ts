import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { FilterBar, type FilterDef } from '../ui/filter-bar';
import { Icon } from '../ui/icon';
import { ListState } from '../ui/list-state';
import { EntityListPage } from '../ui/templates';
import { money } from '../inventory/valuation-model';
import { type FinancialAccount, KIND } from './treasury-model';

/**
 * Contas financeiras (11.1): bancos (sobre as contas bancárias aprovadas) e caixas, com o saldo derivado dos
 * movimentos confirmados e o estado da caixa.
 */
@Component({
  selector: 'app-finance-accounts',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef, Icon],
  template: `
    <app-entity-list-page
      title="Contas e caixas"
      subtitle="Saldo das contas bancárias e das caixas: só contam os movimentos confirmados."
      feature="finance"
    >
      <div actions class="flex flex-wrap gap-2">
        @if (canMove()) {
          <a
            class="btn-secondary"
            routerLink="/financas/transferencias/nova"
            data-testid="fa-transfer"
            >Transferência</a
          >
          <a class="btn-secondary" routerLink="/financas/movimentos/novo" data-testid="fa-move"
            >Novo movimento</a
          >
        }
        @if (canManage()) {
          <a class="btn-primary" routerLink="/financas/contas/nova" data-testid="fa-new">
            <app-icon name="plus" [size]="16" />Nova conta
          </a>
        }
      </div>
      <app-filter-bar
        id="fa"
        label="contas"
        placeholder="Código ou nome"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Contas financeiras"
        tableId="finance-accounts"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há contas financeiras."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="code" let-row>
          <a class="link" [routerLink]="['/financas/contas', row.id]" data-testid="fa-link">{{
            row.code
          }}</a>
        </ng-template>
        <ng-template appCell="balance" let-row>
          <span class="tabular-nums" data-testid="fa-balance">{{
            money(row.balance, row.currency)
          }}</span>
        </ng-template>
        <ng-template appCell="session" let-row>
          @if (row.kind === 'CASH') {
            <span
              class="badge"
              [class]="
                row.sessionOpen ? 'bg-success-soft text-success-text' : 'bg-surface-2 text-muted'
              "
              >{{ row.sessionOpen ? 'Aberta' : 'Fechada' }}</span
            >
          } @else {
            —
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceAccounts {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly canManage = computed(() => this.workspace.canAny('finance.accounts.manage'));
  protected readonly canMove = computed(
    () =>
      this.workspace.canAny('finance.treasury.manage') ||
      this.workspace.canAny('finance.cash.operate'),
  );
  protected readonly filters: FilterDef[] = [
    {
      key: 'kind',
      label: 'Tipo',
      options: Object.entries(KIND).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'status',
      label: 'Estado',
      options: [
        { value: 'ACTIVE', label: 'Activa' },
        { value: 'INACTIVE', label: 'Inactiva' },
      ],
    },
  ];
  protected readonly columns: Column<FinancialAccount>[] = [
    { key: 'code', label: 'Código', required: true, value: (a) => a.code },
    { key: 'name', label: 'Nome', value: (a) => a.name },
    { key: 'kind', label: 'Tipo', value: (a) => KIND[a.kind] },
    {
      key: 'bank',
      label: 'Banco',
      hideOnMobile: true,
      value: (a) => (a.bank ? `${a.bank.bankName} ${a.bank.identifier ?? ''}`.trim() : '—'),
    },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (a) => a.legalEntity.code },
    { key: 'balance', label: 'Saldo', align: 'end', value: (a) => a.balance },
    { key: 'session', label: 'Caixa', value: (a) => (a.sessionOpen ? 'Aberta' : '') },
    {
      key: 'status',
      label: 'Estado',
      hiddenByDefault: true,
      value: (a) => (a.status === 'ACTIVE' ? 'Activa' : 'Inactiva'),
    },
  ];
  protected readonly list = new ListState<FinancialAccount>(this.api, {
    url: 'finance/accounts',
    filterKeys: ['kind', 'status'],
    sortFields: [],
    limit: 25,
  });
}
