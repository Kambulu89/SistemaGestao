import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { FilterBar, type FilterDef } from '../ui/filter-bar';
import { ListState } from '../ui/list-state';
import { EntityListPage } from '../ui/templates';
import { money } from '../inventory/valuation-model';
import { type FinanceTitle, ORIGIN, TITLE_KIND, TITLE_STATUS, titleTone } from './titles-model';

/**
 * Carteira de títulos (11.2): um título por documento de origem validado (factura de venda, factura de compra,
 * obrigação salarial), com o em aberto, o próximo vencimento e o atraso pelas prestações.
 */
@Component({
  selector: 'app-finance-titles',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef],
  template: `
    <app-entity-list-page
      title="Carteira de títulos"
      subtitle="A receber e a pagar, copiados uma vez de cada documento validado das vendas, compras e salários. Os pagamentos ainda se registam nas origens."
      feature="finance"
    >
      <app-filter-bar
        id="tt"
        label="títulos"
        placeholder="Documento ou contraparte"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Carteira de títulos"
        tableId="finance-titles"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Sem títulos."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="originRef" let-row>
          <a class="link" [routerLink]="['/financas/titulos', row.id]" data-testid="tt-link">{{
            row.originRef
          }}</a>
          <span class="block text-xs text-muted">{{ origin(row.originType) }}</span>
        </ng-template>
        <ng-template appCell="open" let-row>
          <span class="tabular-nums" data-testid="tt-open">{{
            money(row.open, row.currency)
          }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status)" data-testid="tt-status">{{
            status(row.status)
          }}</span>
          @if (row.daysOverdue > 0) {
            <span class="block text-xs text-danger-text">{{ row.daysOverdue }} dia(s)</span>
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class FinanceTitles {
  private readonly api = inject(Api);
  protected readonly money = money;
  protected readonly tone = titleTone;
  protected readonly status = (s: string) => TITLE_STATUS[s] ?? s;
  protected readonly origin = (s: string) => ORIGIN[s] ?? s;
  protected readonly filters: FilterDef[] = [
    {
      key: 'kind',
      label: 'Tipo',
      options: Object.entries(TITLE_KIND).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'status',
      label: 'Estado',
      options: Object.entries(TITLE_STATUS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'originType',
      label: 'Origem',
      options: Object.entries(ORIGIN).map(([value, label]) => ({ value, label })),
    },
  ];
  protected readonly columns: Column<FinanceTitle>[] = [
    { key: 'originRef', label: 'Documento', required: true, value: (t) => t.originRef },
    { key: 'kind', label: 'Tipo', value: (t) => TITLE_KIND[t.kind] },
    { key: 'party', label: 'Contraparte', value: (t) => t.party },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (t) => t.legalEntity.code },
    { key: 'issueDate', label: 'Emissão', hideOnMobile: true },
    { key: 'nextDue', label: 'Próximo vencimento', value: (t) => t.nextDue ?? '—' },
    {
      key: 'total',
      label: 'Total',
      align: 'end',
      hideOnMobile: true,
      value: (t) => money(t.total, t.currency),
    },
    {
      key: 'settled',
      label: 'Liquidado',
      align: 'end',
      hiddenByDefault: true,
      value: (t) => money(t.settled, t.currency),
    },
    { key: 'open', label: 'Em aberto', align: 'end', value: (t) => t.open },
    { key: 'status', label: 'Estado', value: (t) => TITLE_STATUS[t.status] },
  ];
  protected readonly list = new ListState<FinanceTitle>(this.api, {
    url: 'finance/titles',
    filterKeys: ['kind', 'status', 'originType'],
    sortFields: [],
    limit: 25,
  });
}
