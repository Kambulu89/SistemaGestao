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
  BATCH_METHOD,
  BATCH_STATUS,
  type BatchStatus,
  batchTone,
  type PaymentBatch,
} from './batches-model';

/**
 * Lotes de pagamento (11.4): preparados, submetidos, aprovados e executados por pessoas diferentes; a execução cria um
 * pagamento por contraparte.
 */
@Component({
  selector: 'app-finance-batches',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef],
  template: `
    <app-entity-list-page
      title="Lotes de pagamento"
      subtitle="Aprovar não é executar: quem prepara não aprova nem executa, e só a execução paga."
      feature="finance"
    >
      @if (canCreate()) {
        <a actions class="btn-primary" routerLink="/financas/lotes/novo" data-testid="fb-new"
          >Novo lote</a
        >
      }
      <app-filter-bar
        id="fb"
        label="lotes"
        placeholder="Referência"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Lotes de pagamento"
        tableId="finance-batches"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há lotes de pagamento."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="reference" let-row>
          <a class="link" [routerLink]="['/financas/lotes', row.id]" data-testid="fb-link">{{
            row.reference
          }}</a>
        </ng-template>
        <ng-template appCell="total" let-row>
          <span class="tabular-nums">{{ money(row.total, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status)" data-testid="fb-status">{{
            status(row.status)
          }}</span>
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceBatches {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly tone = batchTone;
  protected readonly status = (s: BatchStatus) => BATCH_STATUS[s] ?? s;
  protected readonly canCreate = computed(() => this.workspace.canAny('finance.batches.manage'));
  protected readonly filters: FilterDef[] = [
    {
      key: 'status',
      label: 'Estado',
      options: Object.entries(BATCH_STATUS).map(([value, label]) => ({ value, label })),
    },
  ];
  protected readonly columns: Column<PaymentBatch>[] = [
    { key: 'valueDate', label: 'Data' },
    { key: 'reference', label: 'Referência', required: true, value: (b) => b.reference },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (b) => b.legalEntity.code },
    { key: 'account', label: 'Conta', hideOnMobile: true, value: (b) => b.account.code },
    {
      key: 'method',
      label: 'Meio',
      hiddenByDefault: true,
      value: (b) => BATCH_METHOD[b.method] ?? b.method,
    },
    { key: 'linesCount', label: 'Títulos', align: 'end', value: (b) => String(b.linesCount) },
    { key: 'total', label: 'Total', align: 'end', value: (b) => b.total },
    { key: 'status', label: 'Estado', value: (b) => BATCH_STATUS[b.status] },
  ];
  protected readonly list = new ListState<PaymentBatch>(this.api, {
    url: 'finance/batches',
    filterKeys: ['status'],
    sortFields: [],
    limit: 25,
  });
}
