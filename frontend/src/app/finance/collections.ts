import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityListPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import type { PaymentOptions } from './payments-model';
import {
  ACTION_LABEL,
  ACTION_STATUS,
  type CollectionActionRow,
  type CollectionItem,
} from './collections-model';

/**
 * Cobrança (11.8): títulos a receber em aberto com atraso, juros de mora e desconto de pronto pagamento calculados
 * pela política em vigor (só mostrados, nada é cobrado) e a fila de acções gerada pelos níveis atingidos.
 */
@Component({
  selector: 'app-finance-collections',
  imports: [
    FormsModule,
    EntityListPage,
    DataTable,
    CellDef,
    Modal,
    FormField,
    FieldControl,
    ErrorAlert,
  ],
  template: `
    <app-entity-list-page
      title="Cobrança"
      subtitle="Juros e descontos calculados pela política em vigor — só mostrados; cobrar ou conceder faz-se nas Vendas."
      feature="finance"
    >
      <div class="flex flex-wrap items-end gap-3">
        <div>
          <label class="label" for="co-le">Entidade</label>
          <select
            id="co-le"
            class="input w-64"
            data-testid="co-le"
            [(ngModel)]="le"
            (ngModelChange)="load()"
          >
            @for (e of entities(); track e.id) {
              <option [value]="e.id">{{ e.code }} — {{ e.name }}</option>
            }
          </select>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            class="size-4"
            [(ngModel)]="onlyOverdue"
            (ngModelChange)="load()"
          />
          Só vencidos
        </label>
        @if (canManage() && le) {
          <button
            type="button"
            class="btn-primary"
            data-testid="co-generate"
            [disabled]="act.busy()"
            (click)="generate()"
          >
            Gerar acções
          </button>
        }
      </div>
      @if (act.error() && !closing()) {
        <app-error-alert [error]="act.error()" [showDetails]="true" />
      }
      <app-data-table
        label="Títulos a receber em cobrança"
        tableId="finance-collections"
        [columns]="columns"
        [rows]="items()"
        [total]="items().length"
        [loading]="loading()"
        [error]="error()"
        [limit]="500"
        emptyText="Nada em aberto."
        (retry)="load()"
      >
        <ng-template appCell="title" let-row>
          {{ row.title.originRef }}
          <span class="block text-xs text-muted">{{ row.title.party }}</span>
        </ng-template>
        <ng-template appCell="open" let-row>
          <span class="tabular-nums">{{ money(row.title.open, row.title.currency) }}</span>
        </ng-template>
        <ng-template appCell="interest" let-row>
          @if (row.interest === null) {
            <span class="text-xs text-muted">Sem política</span>
          } @else {
            <span class="tabular-nums" [attr.data-testid]="'co-interest-' + row.title.originRef">{{
              money(row.interest, row.title.currency)
            }}</span>
          }
        </ng-template>
        <ng-template appCell="discount" let-row>
          @if (row.discount; as d) {
            <span class="tabular-nums">{{ money(d.amount, row.title.currency) }}</span>
            <span class="block text-xs text-muted">até {{ d.until }}</span>
          } @else {
            —
          }
        </ng-template>
        <ng-template appCell="level" let-row>
          @if (row.level; as l) {
            <span class="badge bg-warning-soft text-warning-text"
              >{{ l.no }} · {{ label(l.action) }}</span
            >
          } @else {
            —
          }
        </ng-template>
      </app-data-table>

      <h2 class="pt-4 font-semibold">Acções de cobrança</h2>
      <app-data-table
        label="Acções de cobrança"
        tableId="finance-collection-actions"
        [columns]="actionColumns"
        [rows]="actions()"
        [total]="actions().length"
        [limit]="200"
        emptyText="Sem acções. Gere-as pelos níveis da política."
      >
        <ng-template appCell="title" let-row>
          {{ row.title.originRef }}
          <span class="block text-xs text-muted"
            >{{ row.title.party }}{{ row.title.settled ? ' · liquidado' : '' }}</span
          >
        </ng-template>
        <ng-template appCell="action" let-row>
          {{ row.levelNo }} · {{ label(row.action) }}
          @if (row.instructions) {
            <span class="block text-xs text-muted">{{ row.instructions }}</span>
          }
        </ng-template>
        <ng-template appCell="status" let-row>
          <span
            class="badge"
            [class]="
              row.status === 'OPEN'
                ? 'bg-warning-soft text-warning-text'
                : 'bg-surface-2 text-muted'
            "
            >{{ actionStatus(row.status) }}</span
          >
          @if (row.result) {
            <span class="block text-xs text-muted">{{ row.result }}</span>
          }
          @if (row.can.close) {
            <div class="mt-1 flex gap-1">
              <button
                type="button"
                class="btn-secondary text-xs"
                [attr.data-testid]="'co-done-' + row.levelNo"
                (click)="openClose(row, 'done')"
              >
                Feita
              </button>
              <button
                type="button"
                class="btn-secondary text-xs"
                (click)="openClose(row, 'cancel')"
              >
                Cancelar
              </button>
            </div>
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>

    <app-modal
      [title]="closing()?.mode === 'done' ? 'Registar a acção' : 'Cancelar a acção'"
      [open]="closing() !== null"
      (closed)="closing.set(null)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <app-field
        [label]="closing()?.mode === 'done' ? 'Resultado' : 'Motivo'"
        [required]="true"
        [error]="act.field('result')"
      >
        <textarea
          appControl
          class="input min-h-16"
          name="result"
          data-testid="co-result"
          [(ngModel)]="result"
        ></textarea>
      </app-field>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="closing.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="co-ok"
          [disabled]="act.busy()"
          (click)="close()"
        >
          Guardar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceCollections {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly label = (a: string) => ACTION_LABEL[a] ?? a;
  protected readonly actionStatus = (s: string) => ACTION_STATUS[s] ?? s;
  protected readonly canManage = computed(() =>
    this.workspace.canAny('finance.collections.manage'),
  );
  protected readonly entities = signal<PaymentOptions['legalEntities']>([]);
  protected readonly items = signal<CollectionItem[]>([]);
  protected readonly actions = signal<CollectionActionRow[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly closing = signal<{ row: CollectionActionRow; mode: 'done' | 'cancel' } | null>(
    null,
  );
  protected readonly act = new Action();
  protected le = '';
  protected onlyOverdue = false;
  protected result = '';
  protected readonly columns: Column<CollectionItem>[] = [
    { key: 'title', label: 'Título', required: true, value: (r) => r.title.originRef },
    {
      key: 'due',
      label: 'Vencimento',
      hideOnMobile: true,
      value: (r) => r.title.nextDue ?? r.title.dueDate,
    },
    {
      key: 'days',
      label: 'Dias de atraso',
      align: 'end',
      value: (r) => String(r.title.daysOverdue),
    },
    { key: 'open', label: 'Em aberto', align: 'end', value: (r) => r.title.open },
    { key: 'interest', label: 'Juros calculados', align: 'end', value: (r) => r.interest ?? '' },
    {
      key: 'discount',
      label: 'Desconto possível',
      align: 'end',
      hideOnMobile: true,
      value: (r) => r.discount?.amount ?? '',
    },
    { key: 'level', label: 'Nível', value: (r) => (r.level ? String(r.level.no) : '') },
  ];
  protected readonly actionColumns: Column<CollectionActionRow>[] = [
    { key: 'dueOn', label: 'Data', value: (a) => a.dueOn },
    { key: 'title', label: 'Título', required: true, value: (a) => a.title.originRef },
    { key: 'action', label: 'Acção', value: (a) => ACTION_LABEL[a.action] },
    { key: 'status', label: 'Estado', value: (a) => ACTION_STATUS[a.status] },
  ];

  constructor() {
    void this.init();
  }
  private async init() {
    const o = await this.api.get<PaymentOptions>('finance/payments/options').catch(() => null);
    this.entities.set(o?.legalEntities ?? []);
    this.le = this.entities()[0]?.id ?? '';
    await this.load();
  }

  protected async load() {
    if (!this.le) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    try {
      const [p, a] = await Promise.all([
        this.api.get<{ items: CollectionItem[] }>('finance/collections', {
          legalEntityId: this.le,
          ...(this.onlyOverdue ? { overdue: 'true' } : {}),
        }),
        this.api.get<CollectionActionRow[]>('finance/collection-actions', {
          legalEntityId: this.le,
        }),
      ]);
      this.items.set(p.items);
      this.actions.set(a);
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async generate() {
    const r = await this.act.run(() =>
      this.api.post<{ created: number; cancelled: number }>('finance/collections/generate', {
        legalEntityId: this.le,
      }),
    );
    if (!r) return;
    this.toasts.show(
      `${r.created} acções novas${r.cancelled ? `, ${r.cancelled} canceladas (títulos liquidados)` : ''}.`,
    );
    await this.load();
  }

  protected openClose(row: CollectionActionRow, mode: 'done' | 'cancel') {
    this.act.error.set(null);
    this.result = '';
    this.closing.set({ row, mode });
  }
  protected async close() {
    const c = this.closing()!;
    const r = await this.act.run(() =>
      this.api.post(`finance/collection-actions/${c.row.id}/${c.mode}`, {
        expectedVersion: c.row.version,
        result: this.result,
      }),
    );
    if (!r) return;
    this.closing.set(null);
    this.toasts.show(c.mode === 'done' ? 'Acção registada.' : 'Acção cancelada.');
    await this.load();
  }
}
