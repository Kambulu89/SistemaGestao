import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { FilterBar, type FilterDef } from '../ui/filter-bar';
import { ListState } from '../ui/list-state';
import { EntityListPage } from '../ui/templates';
import { money } from '../inventory/valuation-model';
import { type BankStatement, STATEMENT_STATUS, statementTone } from './statements-model';

/** Extractos bancários (11.5): importados de ficheiros no formato documentado, conferidos e contínuos por conta. */
@Component({
  selector: 'app-finance-statements',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef],
  template: `
    <app-entity-list-page
      title="Extractos bancários"
      subtitle="A prova do banco, conta a conta: cada extracto continua o anterior e os saldos têm de fechar."
      feature="finance"
    >
      @if (canImport()) {
        <a
          actions
          class="btn-primary"
          routerLink="/financas/extractos/importar"
          data-testid="bs-import"
          >Importar extracto</a
        >
      }
      <app-filter-bar
        id="bs"
        label="extractos"
        [searchable]="false"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Extractos bancários"
        tableId="finance-statements"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há extractos importados."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="period" let-row>
          <a class="link" [routerLink]="['/financas/extractos', row.id]" data-testid="bs-link"
            >{{ row.periodFrom }} a {{ row.periodTo }}</a
          >
          @if (row.number) {
            <span class="block text-xs text-muted">N.º {{ row.number }}</span>
          }
        </ng-template>
        <ng-template appCell="openingBalance" let-row>
          <span class="tabular-nums">{{ money(row.openingBalance, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="closingBalance" let-row>
          <span class="tabular-nums">{{ money(row.closingBalance, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status)" data-testid="bs-status">{{
            status(row.status)
          }}</span>
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceStatements {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly tone = statementTone;
  protected readonly status = (s: string) => STATEMENT_STATUS[s] ?? s;
  protected readonly canImport = computed(() => this.workspace.canAny('finance.statements.import'));
  protected readonly filters: FilterDef[] = [
    {
      key: 'status',
      label: 'Estado',
      options: Object.entries(STATEMENT_STATUS).map(([value, label]) => ({ value, label })),
    },
  ];
  protected readonly columns: Column<BankStatement>[] = [
    {
      key: 'period',
      label: 'Período',
      required: true,
      value: (s) => `${s.periodFrom} a ${s.periodTo}`,
    },
    { key: 'account', label: 'Conta', value: (s) => `${s.account.code} — ${s.account.name}` },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (s) => s.legalEntity.code },
    {
      key: 'openingBalance',
      label: 'Saldo inicial',
      align: 'end',
      hideOnMobile: true,
      value: (s) => s.openingBalance,
    },
    { key: 'closingBalance', label: 'Saldo final', align: 'end', value: (s) => s.closingBalance },
    {
      key: 'linesCount',
      label: 'Movimentos',
      align: 'end',
      hideOnMobile: true,
      value: (s) => String(s.linesCount),
    },
    { key: 'status', label: 'Estado', value: (s) => STATEMENT_STATUS[s.status] },
  ];
  protected readonly list = new ListState<BankStatement>(this.api, {
    url: 'finance/statements',
    filterKeys: ['status'],
    sortFields: [],
    limit: 25,
  });
}
