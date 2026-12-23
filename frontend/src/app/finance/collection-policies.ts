import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';
import { Workspace } from '../core/workspace';
import { ConfirmService } from '../ui/confirm';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityListPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import type { PaymentOptions } from './payments-model';
import {
  ACTION_LABEL,
  type CollectionActionKind,
  levelIssues,
  POLICY_STATUS,
  policyTone,
  type PolicyVersion,
} from './collections-model';

interface LevelForm {
  days: string;
  action: CollectionActionKind;
  instructions: string;
}
const ACTIONS = Object.keys(ACTION_LABEL) as CollectionActionKind[];

/**
 * Políticas de cobrança (11.8): versões datadas por entidade com juro de mora, tolerância, desconto de pronto
 * pagamento e níveis de cobrança, com a fonte; preparadas e submetidas por uma pessoa e aprovadas por outra.
 */
@Component({
  selector: 'app-finance-collection-policies',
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
      title="Políticas de cobrança"
      subtitle="Juros e descontos só se calculam e mostram; cobrar juros ou conceder descontos faz-se nas Vendas, por nota."
      feature="finance"
    >
      @if (canManage()) {
        <button actions type="button" class="btn-primary" data-testid="cp-new" (click)="openNew()">
          Nova versão
        </button>
      }
      @if (act.error() && dialog() === null) {
        <app-error-alert [error]="act.error()" [showDetails]="true" />
      }
      <app-data-table
        label="Versões da política de cobrança"
        tableId="finance-collection-policies"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [loading]="loading()"
        [error]="error()"
        [limit]="200"
        emptyText="Ainda não há políticas de cobrança."
        (retry)="load()"
      >
        <ng-template appCell="terms" let-row>
          <span class="text-sm"
            >Juro {{ row.interestRate }}%/ano (base {{ row.dayCount }}, tolerância
            {{ row.graceDays }} d){{
              row.discountDays
                ? ' · desconto ' + row.discountRate + '% até ' + row.discountDays + ' d'
                : ''
            }}</span
          >
          <span class="block text-xs text-muted">{{ levelsText(row) }} · {{ row.source }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row.status, row.inForce)" data-testid="cp-status">{{
            status(row.status) + (row.inForce ? ' · em vigor' : '')
          }}</span>
          @if (row.decisionReason) {
            <span class="block text-xs text-muted">{{ row.decisionReason }}</span>
          }
        </ng-template>
        <ng-template appCell="actions" let-row>
          <div class="flex flex-wrap gap-1">
            @if (row.can.edit) {
              <button type="button" class="btn-secondary text-xs" (click)="openEdit(row)">
                Alterar
              </button>
            }
            @if (row.can.submit) {
              <button
                type="button"
                class="btn-secondary text-xs"
                data-testid="cp-submit"
                (click)="submit(row)"
              >
                Submeter
              </button>
            }
            @if (row.can.decide) {
              <button
                type="button"
                class="btn-primary text-xs"
                data-testid="cp-approve"
                (click)="approve(row)"
              >
                Aprovar
              </button>
              <button type="button" class="btn-secondary text-xs" (click)="openReject(row)">
                Recusar
              </button>
            }
          </div>
        </ng-template>
      </app-data-table>
    </app-entity-list-page>

    <app-modal
      [title]="
        dialog() === 'reject'
          ? 'Recusar a versão'
          : editing
            ? 'Alterar a versão'
            : 'Nova versão da política'
      "
      [open]="dialog() !== null"
      (closed)="dialog.set(null)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      @if (dialog() === 'reject') {
        <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
          <textarea appControl class="input min-h-16" name="reason" [(ngModel)]="reason"></textarea>
        </app-field>
      } @else {
        <div class="space-y-3">
          <app-field label="Entidade" [required]="true" [error]="act.field('legalEntityId')">
            <select
              appControl
              class="input"
              name="le"
              data-testid="cp-le"
              [(ngModel)]="f.legalEntityId"
              [disabled]="!!editing"
            >
              <option value="">—</option>
              @for (e of entities(); track e.id) {
                <option [value]="e.id">{{ e.code }} — {{ e.name }}</option>
              }
            </select>
          </app-field>
          <app-field
            label="Em vigor a partir de"
            [required]="true"
            [error]="act.field('validFrom')"
          >
            <input
              appControl
              type="date"
              class="input w-48"
              name="vf"
              data-testid="cp-from"
              [(ngModel)]="f.validFrom"
            />
          </app-field>
          <div class="grid gap-3 sm:grid-cols-3">
            <app-field
              label="Juro de mora (% ao ano)"
              [required]="true"
              [error]="act.field('interestRate')"
            >
              <input
                appControl
                class="input"
                inputmode="decimal"
                name="ir"
                data-testid="cp-interest"
                [(ngModel)]="f.interestRate"
              />
            </app-field>
            <app-field label="Base de dias" [required]="true" [error]="act.field('dayCount')">
              <select appControl class="input" name="dc" [(ngModel)]="f.dayCount">
                <option [ngValue]="365">365</option>
                <option [ngValue]="360">360</option>
              </select>
            </app-field>
            <app-field label="Tolerância (dias)" [required]="true" [error]="act.field('graceDays')">
              <input
                appControl
                type="number"
                min="0"
                class="input"
                name="gd"
                [(ngModel)]="f.graceDays"
              />
            </app-field>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <app-field label="Desconto de pronto pagamento (%)" [error]="act.field('discountRate')">
              <input
                appControl
                class="input"
                inputmode="decimal"
                name="dr"
                [(ngModel)]="f.discountRate"
              />
            </app-field>
            <app-field label="… se pago até (dias da emissão)" [error]="act.field('discountDays')">
              <input
                appControl
                type="number"
                min="0"
                class="input"
                name="dd"
                [(ngModel)]="f.discountDays"
              />
            </app-field>
          </div>
          <app-field
            label="Fonte (contrato, condições gerais…)"
            [required]="true"
            [error]="act.field('source')"
          >
            <input
              appControl
              class="input"
              name="src"
              data-testid="cp-source"
              [(ngModel)]="f.source"
            />
          </app-field>
          <fieldset class="space-y-2">
            <legend class="label">Níveis de cobrança (dias de atraso)</legend>
            @for (l of f.levels; track $index; let i = $index) {
              <div class="flex flex-wrap items-center gap-2">
                <label class="sr-only" [attr.for]="'cp-days-' + i">Dias do nível {{ i + 1 }}</label>
                <input
                  class="input w-24"
                  type="number"
                  min="1"
                  [id]="'cp-days-' + i"
                  [attr.data-testid]="'cp-days-' + i"
                  [(ngModel)]="l.days"
                />
                <label class="sr-only" [attr.for]="'cp-action-' + i"
                  >Acção do nível {{ i + 1 }}</label
                >
                <select
                  class="input w-48"
                  [id]="'cp-action-' + i"
                  [attr.data-testid]="'cp-action-' + i"
                  [(ngModel)]="l.action"
                >
                  @for (a of actions; track a) {
                    <option [value]="a">{{ label(a) }}</option>
                  }
                </select>
                <label class="sr-only" [attr.for]="'cp-instr-' + i"
                  >Instruções do nível {{ i + 1 }}</label
                >
                <input
                  class="input min-w-40 grow"
                  [id]="'cp-instr-' + i"
                  placeholder="Instruções (opcional)"
                  [(ngModel)]="l.instructions"
                />
                <button type="button" class="btn-secondary text-xs" (click)="removeLevel(i)">
                  Retirar
                </button>
              </div>
            }
            <button
              type="button"
              class="btn-secondary text-xs"
              data-testid="cp-add-level"
              (click)="addLevel()"
            >
              Acrescentar nível
            </button>
            @for (p of levelProblems(); track p) {
              <p class="text-xs text-danger-text">{{ p }}</p>
            }
          </fieldset>
        </div>
      }
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="cp-ok"
          [disabled]="act.busy()"
          (click)="save()"
        >
          {{ dialog() === 'reject' ? 'Recusar' : 'Guardar rascunho' }}
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceCollectionPolicies {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly workspace = inject(Workspace);
  protected readonly rows = signal<PolicyVersion[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly entities = signal<PaymentOptions['legalEntities']>([]);
  protected readonly dialog = signal<'edit' | 'reject' | null>(null);
  protected readonly act = new Action();
  protected readonly actions = ACTIONS;
  protected readonly label = (a: string) => ACTION_LABEL[a] ?? a;
  protected readonly status = (s: string) => POLICY_STATUS[s] ?? s;
  protected readonly tone = policyTone;
  protected readonly canManage = computed(() =>
    this.workspace.canAny('finance.collections.manage'),
  );
  protected editing: PolicyVersion | null = null;
  private target: PolicyVersion | null = null;
  protected reason = '';
  protected f = this.empty();
  protected readonly columns: Column<PolicyVersion>[] = [
    { key: 'entity', label: 'Entidade', value: (v) => v.legalEntity.code },
    { key: 'validFrom', label: 'Em vigor a partir de', value: (v) => v.validFrom },
    { key: 'terms', label: 'Condições', required: true, value: (v) => v.source },
    { key: 'status', label: 'Estado', value: (v) => POLICY_STATUS[v.status] },
    { key: 'actions', label: 'Acções', value: () => '' },
  ];

  constructor() {
    void this.load();
  }

  private empty() {
    return {
      legalEntityId: '',
      validFrom: new Date().toISOString().slice(0, 10),
      interestRate: '',
      dayCount: 365 as 360 | 365,
      graceDays: 0,
      discountRate: '0',
      discountDays: 0,
      source: '',
      levels: [] as LevelForm[],
    };
  }
  protected levelsText(v: PolicyVersion) {
    return v.levels.length
      ? v.levels.map((l) => `${l.days} d: ${this.label(l.action)}`).join(' · ')
      : 'Sem níveis';
  }
  protected levelProblems() {
    return levelIssues(this.f.levels);
  }
  protected addLevel() {
    const last = this.f.levels[this.f.levels.length - 1];
    this.f.levels = [
      ...this.f.levels,
      { days: String(last ? Number(last.days) + 30 : 1), action: 'REMINDER', instructions: '' },
    ];
  }
  protected removeLevel(i: number) {
    this.f.levels = this.f.levels.filter((_, j) => j !== i);
  }

  protected async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.rows.set(await this.api.get<PolicyVersion[]>('finance/collection-policies'));
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }
  private async loadEntities() {
    const o = await this.api.get<PaymentOptions>('finance/payments/options').catch(() => null);
    this.entities.set(o?.legalEntities ?? []);
  }
  protected async openNew() {
    this.act.error.set(null);
    this.editing = null;
    this.f = this.empty();
    await this.loadEntities();
    this.dialog.set('edit');
  }
  protected async openEdit(v: PolicyVersion) {
    this.act.error.set(null);
    this.editing = v;
    this.f = {
      legalEntityId: v.legalEntity.id,
      validFrom: v.validFrom,
      interestRate: v.interestRate,
      dayCount: v.dayCount,
      graceDays: v.graceDays,
      discountRate: v.discountRate,
      discountDays: v.discountDays,
      source: v.source,
      levels: v.levels.map((l) => ({
        days: String(l.days),
        action: l.action,
        instructions: l.instructions ?? '',
      })),
    };
    await this.loadEntities();
    this.dialog.set('edit');
  }
  protected openReject(v: PolicyVersion) {
    this.act.error.set(null);
    this.target = v;
    this.reason = '';
    this.dialog.set('reject');
  }

  protected async save() {
    if (this.dialog() === 'reject') {
      const t = this.target!;
      const r = await this.act.run(() =>
        this.api.post(`finance/collection-policies/${t.id}/reject`, {
          expectedVersion: t.version,
          reason: this.reason,
        }),
      );
      if (!r) return;
      this.dialog.set(null);
      this.toasts.show('Versão recusada.');
      return this.load();
    }
    const body = {
      ...this.f,
      graceDays: Number(this.f.graceDays),
      discountDays: Number(this.f.discountDays),
      levels: this.f.levels.map((l) => ({
        days: Number(l.days),
        action: l.action,
        ...(l.instructions.trim() ? { instructions: l.instructions.trim() } : {}),
      })),
    };
    const editing = this.editing;
    const r = await this.act.run(() =>
      editing
        ? this.api.patch(`finance/collection-policies/${editing.id}`, {
            ...body,
            expectedVersion: editing.version,
          })
        : this.api.post('finance/collection-policies', body),
    );
    if (!r) return;
    this.dialog.set(null);
    this.toasts.show('Rascunho guardado: falta submeter.');
    await this.load();
  }

  protected async submit(v: PolicyVersion) {
    const ok = await this.confirm.ask({
      title: 'Submeter a versão',
      message: `A versão de ${v.legalEntity.code} a partir de ${v.validFrom} fica fixa e outra pessoa aprova-a ou recusa-a.`,
      confirmLabel: 'Submeter',
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post(`finance/collection-policies/${v.id}/submit`, { expectedVersion: v.version }),
    );
    if (r) {
      this.toasts.show('Submetida para aprovação.');
      await this.load();
    }
  }
  protected async approve(v: PolicyVersion) {
    const ok = await this.confirm.ask({
      title: 'Aprovar a versão',
      message: `Juro de ${v.interestRate}%/ano e ${v.levels.length} níveis passam a valer para ${v.legalEntity.code} a partir de ${v.validFrom}. Não se altera depois.`,
      confirmLabel: 'Aprovar',
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post(`finance/collection-policies/${v.id}/approve`, { expectedVersion: v.version }),
    );
    if (r) {
      this.toasts.show('Versão aprovada.');
      await this.load();
    }
  }
}
