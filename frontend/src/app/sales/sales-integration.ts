import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { FilterBar, type FilterDef } from '../ui/filter-bar';
import { ListState } from '../ui/list-state';
import { Action } from '../ui/load';
import { EntityListPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  EVENT_DOC,
  EVENT_STATUS,
  eventTone,
  type SalesEvent,
  sourceLink,
} from './integration-model';

/**
 * Integração contabilística de Vendas: um evento por facto (emissão, recebimento, adiantamento, nota, reembolso) enviado
 * ao motor de contabilização; os falhados repetem-se sem duplicar.
 */
@Component({
  selector: 'app-sales-integration',
  imports: [RouterLink, EntityListPage, FilterBar, DataTable, CellDef, ErrorAlert],
  template: `
    <app-entity-list-page
      title="Integração contabilística de vendas"
      subtitle="Receita, impostos, a receber e liquidações no razão, pelas regras de contabilização da empresa. O custo das vendas vem do Inventário."
      feature="sales"
    >
      @if (canManage()) {
        <button
          actions
          type="button"
          class="btn-secondary"
          data-testid="si-retry-all"
          [disabled]="act.busy()"
          (click)="retryAll()"
        >
          Repetir falhados
        </button>
      }
      @if (act.error(); as err) {
        <app-error-alert class="mb-3 block" [error]="err" [showDetails]="false" />
      }
      <app-filter-bar
        id="si"
        label="eventos"
        placeholder="Documento"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Eventos contabilísticos de vendas"
        tableId="sales-integration"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há eventos."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="ref" let-row>
          @if (link(row); as l) {
            <a class="link" [routerLink]="l">{{ row.sourceRef }}</a>
          } @else {
            {{ row.sourceRef }}
          }
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status)" data-testid="si-status">{{
            status(row.status)
          }}</span>
          @if (row.error) {
            <span class="block text-xs text-danger-text">{{ row.error }}</span>
          }
        </ng-template>
        <ng-template appCell="entry" let-row>
          @if (row.entry) {
            <a class="link" [routerLink]="['/contabilidade/lancamentos', row.entry.id]">{{
              row.entry.number ?? 'ver'
            }}</a>
          } @else if (row.canRetry) {
            <button type="button" class="link" data-testid="si-retry" (click)="retry(row)">
              Repetir
            </button>
          } @else {
            —
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>
  `,
})
export class SalesIntegration {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  private readonly toasts = inject(ToastService);
  protected readonly act = new Action();
  protected readonly canManage = computed(() => this.workspace.canAny('sales.integration.manage'));
  protected readonly tone = eventTone;
  protected readonly status = (s: string) => EVENT_STATUS[s] ?? s;
  protected readonly link = sourceLink;
  protected readonly filters: FilterDef[] = [
    {
      key: 'status',
      label: 'Estado',
      options: Object.entries(EVENT_STATUS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'documentType',
      label: 'Facto',
      options: Object.entries(EVENT_DOC).map(([value, label]) => ({ value, label })),
    },
  ];
  protected readonly columns: Column<SalesEvent>[] = [
    { key: 'ref', label: 'Documento', required: true, value: (e) => e.sourceRef },
    { key: 'type', label: 'Facto', value: (e) => EVENT_DOC[e.documentType] ?? e.documentType },
    { key: 'occurredOn', label: 'Data', hideOnMobile: true },
    {
      key: 'total',
      label: 'Valor',
      align: 'end',
      hideOnMobile: true,
      value: (e) => (e.total ? money(e.total) : '—'),
    },
    {
      key: 'attempts',
      label: 'Tentativas',
      align: 'end',
      hiddenByDefault: true,
      value: (e) => String(e.attempts),
    },
    { key: 'status', label: 'Estado', value: (e) => EVENT_STATUS[e.status] },
    { key: 'entry', label: 'Lançamento', value: (e) => e.entry?.number ?? '' },
  ];
  protected readonly list = new ListState<SalesEvent>(this.api, {
    url: 'sales/integration/events',
    filterKeys: ['status', 'documentType'],
    sortFields: [],
    limit: 25,
  });

  protected async retry(e: SalesEvent) {
    const r = await this.act.run(() =>
      this.api.post<SalesEvent>(`sales/integration/events/${e.id}/retry`, {
        expectedVersion: e.version,
      }),
    );
    if (!r) return;
    this.toasts.show(
      r.status === 'POSTED' ? 'Evento lançado.' : `Continua: ${EVENT_STATUS[r.status]}.`,
    );
    this.list.reload();
  }
  protected async retryAll() {
    const r = await this.act.run(() =>
      this.api.post<{ attempted: number; results: Record<string, number> }>(
        'sales/integration/events/retry-failed',
        {},
      ),
    );
    if (!r) return;
    this.toasts.show(
      `${r.attempted} evento(s) repetido(s): ${r.results['POSTED'] ?? 0} lançado(s).`,
    );
    this.list.reload();
  }
}
