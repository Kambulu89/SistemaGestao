import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { Modal } from '../ui/modal';
import { PageHeader } from '../ui/page-header';
import { ErrorState } from '../ui/states';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  type Budget,
  BUDGET_CONTROL,
  type BudgetControl,
  type BudgetMovements,
  COMMITMENT_SOURCE,
  usedPercent,
} from './finance-model';

/**
 * Verba de compras do 9.10 por centro de custo e ano, só para consulta desde o 11.9c (o orçamento é das Finanças; a
 * verba vale nos exercícios sem orçamento das Finanças activo nem fechado): comprometido (requisições aprovadas por encomendar e ordens emitidas
 * por facturar — a mesma verba nunca conta duas vezes), realizado (facturas − notas de crédito) e disponível. Com
 * bloqueio, a aprovação da requisição ou a emissão da ordem que passe a verba é recusada.
 */
@Component({
  selector: 'app-budgets',
  imports: [FormsModule, RouterLink, PageHeader, DataTable, CellDef, Modal, ErrorState],
  template: `
    <app-page-header
      title="Orçamento de compras"
      subtitle="Verba por centro de custo e ano: comprometido em aberto, realizado e disponível, em moeda funcional (líquido de imposto)."
    />
    <div class="card mb-3 border-warning text-sm" role="note" data-testid="bg-moved">
      <p>
        As verbas passaram para o <strong>orçamento das Finanças</strong> e aqui ficam só para
        consulta. Continuam a valer nos exercícios sem orçamento das Finanças activo nem fechado.
      </p>
      <a class="link" routerLink="/financas/orcamentos" data-testid="bg-finance-link"
        >Abrir os orçamentos das Finanças</a
      >
    </div>
    <div class="mb-3 flex flex-wrap items-end justify-between gap-3">
      <label class="block w-36">
        <span class="label">Ano</span>
        <select
          class="input"
          name="year"
          data-testid="bg-year"
          [ngModel]="year()"
          (ngModelChange)="year.set(+$event); load()"
        >
          @for (y of years; track y) {
            <option [value]="y">{{ y }}</option>
          }
        </select>
      </label>
    </div>
    @if (loadError()) {
      <app-error-state [error]="loadError()" (retry)="load()" />
    } @else {
      <app-data-table
        label="Verbas de compras"
        tableId="proc-budgets"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [limit]="1000"
        [loading]="loading()"
        emptyText="Sem verbas neste ano. Sem verba, o compromisso é registado mas nada é bloqueado."
      >
        <ng-template appCell="available" let-row>
          <span
            class="tabular-nums"
            [class.text-danger-text]="row.over"
            [attr.data-testid]="'bg-available-' + row.costCenter.code"
            >{{ m(row.available) }}</span
          >
          <div
            class="mt-1 h-1.5 w-24 rounded-full bg-surface-2"
            role="progressbar"
            [attr.aria-label]="'Usado da verba de ' + row.costCenter.code"
            [attr.aria-valuenow]="pct(row)"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <div
              class="h-1.5 rounded-full"
              [class.bg-primary]="!row.over"
              [class.bg-danger]="row.over"
              [style.width.%]="pct(row)"
            ></div>
          </div>
        </ng-template>
        <ng-template appCell="actions" let-row>
          <span class="flex gap-3">
            <button
              type="button"
              class="link"
              [attr.aria-label]="'Documentos de ' + row.costCenter.code"
              (click)="details(row)"
            >
              Documentos
            </button>
          </span>
        </ng-template>
      </app-data-table>
    }

    <app-modal
      [title]="'Documentos de ' + (movements()?.budget?.costCenter?.code ?? '')"
      [open]="movements() !== null"
      (closed)="movements.set(null)"
    >
      @if (movements(); as mv) {
        <ul class="space-y-1 text-sm" data-testid="bg-documents">
          @for (d of mv.documents; track d.sourceId + d.kind) {
            <li class="flex justify-between gap-3">
              <span
                >{{ d.kind === 'ACTUAL' ? 'Realizado' : 'Comprometido' }} ·
                {{ source(d.sourceType) }} {{ d.sourceRef ?? '' }}</span
              >
              <span class="tabular-nums">{{ m(d.amount) }}</span>
            </li>
          } @empty {
            <li class="text-muted">Sem documentos.</li>
          }
        </ul>
      }
    </app-modal>
  `,
})
export class Budgets {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  protected readonly rows = signal<Budget[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly movements = signal<BudgetMovements | null>(null);
  private readonly thisYear = new Date().getFullYear();
  protected readonly years = [
    this.thisYear + 1,
    this.thisYear,
    this.thisYear - 1,
    this.thisYear - 2,
  ];
  protected readonly year = signal(this.thisYear);
  protected readonly m = (v: string) => money(v, null);
  protected readonly pct = usedPercent;
  protected readonly source = (k: BudgetMovements['documents'][number]['sourceType']) =>
    COMMITMENT_SOURCE[k];
  protected readonly columns: Column<Budget>[] = [
    {
      key: 'costCenter',
      label: 'Centro de custo',
      required: true,
      value: (b) => `${b.costCenter.code} — ${b.costCenter.name}`,
    },
    { key: 'legalEntity', label: 'Entidade', hideOnMobile: true, value: (b) => b.legalEntity.code },
    { key: 'amount', label: 'Verba', align: 'end', value: (b) => this.m(b.amount) },
    {
      key: 'committedRequisitions',
      label: 'Requisições',
      align: 'end',
      hideOnMobile: true,
      value: (b) => this.m(b.committedRequisitions),
    },
    {
      key: 'committedOrders',
      label: 'Ordens',
      align: 'end',
      hideOnMobile: true,
      value: (b) => this.m(b.committedOrders),
    },
    {
      key: 'actual',
      label: 'Realizado',
      align: 'end',
      hideOnMobile: true,
      value: (b) => this.m(b.actual),
    },
    { key: 'available', label: 'Disponível', align: 'end', value: (b) => this.m(b.available) },
    {
      key: 'control',
      label: 'Excesso',
      hiddenByDefault: true,
      value: (b) => BUDGET_CONTROL[b.control as BudgetControl] ?? b.control,
    },
    { key: 'actions', label: 'Acções', required: true },
  ];

  constructor() {
    void this.load();
  }

  protected async load() {
    this.loadError.set(null);
    this.loading.set(true);
    try {
      this.rows.set(
        await this.api.get<Budget[]>('procurement/budgets', { fiscalYear: this.year() }),
      );
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async details(b: Budget) {
    try {
      this.movements.set(await this.api.get<BudgetMovements>(`procurement/budgets/${b.id}`));
    } catch (e) {
      this.toasts.show(ApiError.from(e).message, 'error');
    }
  }
}
