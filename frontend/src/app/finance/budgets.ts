import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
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
import {
  BUDGET_STATUS,
  type BudgetDetail,
  type BudgetListRow,
  type BudgetOptions,
  type BudgetSettings,
  CONTROL_LABEL,
  MISSING_POLICY,
  VERSION_STATUS,
  versionTone,
} from './budgets-model';

/**
 * Orçamentos (11.9a): um por entidade e exercício contabilístico, com versões (rascunho → submetida → aprovada por
 * outra pessoa → activa) e revisões com motivo; o detalhe tem a grelha conta × centro de custo × mês.
 */
@Component({
  selector: 'app-finance-budgets',
  imports: [
    FormsModule,
    RouterLink,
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
      title="Orçamentos"
      subtitle="Orçamento por entidade e exercício, em versões aprovadas por outra pessoa; o realizado vem do razão."
      feature="finance"
    >
      <button
        actions
        type="button"
        class="btn-secondary"
        data-testid="bg-policy"
        (click)="openPolicy()"
      >
        Compras sem orçamento
      </button>
      @if (canManage()) {
        <button actions type="button" class="btn-primary" data-testid="bg-new" (click)="openNew()">
          Novo orçamento
        </button>
      }
      <app-data-table
        label="Orçamentos"
        tableId="finance-budgets"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [loading]="loading()"
        [error]="error()"
        [limit]="200"
        emptyText="Ainda não há orçamentos."
        (retry)="load()"
      >
        <ng-template appCell="budget" let-row>
          <a class="link" [routerLink]="['/financas/orcamentos', row.id]" data-testid="bg-open">{{
            row.code
          }}</a>
          <span class="block text-xs text-muted">{{ row.name }}</span>
        </ng-template>
        <ng-template appCell="active" let-row>
          @if (row.active; as a) {
            <span class="text-sm tabular-nums"
              >v{{ a.number }} · gastos {{ money(a.expenseTotal, a.currency) }}</span
            >
            <span class="block text-xs text-muted"
              >rendimentos {{ money(a.revenueTotal, a.currency) }} · {{ control(a.control) }}</span
            >
          } @else {
            <span class="text-sm text-muted">Sem versão activa</span>
          }
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="row.status === 'OPEN' ? '' : 'bg-surface-2 text-muted'">{{
            budgetStatus(row.status)
          }}</span>
          @if (row.inProgress; as p) {
            <span class="badge ml-1" [class]="tone(p.status)" data-testid="bg-progress"
              >v{{ p.number }} {{ versionStatus(p.status) }}</span
            >
          }
        </ng-template>
      </app-data-table>
    </app-entity-list-page>

    <app-modal title="Novo orçamento" [open]="dialog()" (closed)="dialog.set(false)">
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <div class="space-y-3">
        <app-field label="Entidade" [required]="true" [error]="act.field('legalEntityId')">
          <select
            appControl
            class="input"
            name="le"
            data-testid="bg-le"
            [(ngModel)]="f.legalEntityId"
            (ngModelChange)="pickEntity($event)"
          >
            <option value="">—</option>
            @for (e of entities(); track e.legalEntity.id) {
              <option [value]="e.legalEntity.id">
                {{ e.legalEntity.code }} — {{ e.legalEntity.name }}
              </option>
            }
          </select>
        </app-field>
        <app-field label="Exercício" [required]="true" [error]="act.field('fiscalYearId')">
          <select
            appControl
            class="input"
            name="fy"
            data-testid="bg-fy"
            [(ngModel)]="f.fiscalYearId"
            [disabled]="!years().length"
          >
            <option value="">—</option>
            @for (y of years(); track y.id) {
              <option [value]="y.id" [disabled]="y.status !== 'OPEN'">
                {{ y.code }} ({{ y.startDate }} a {{ y.endDate }}){{
                  y.status !== 'OPEN' ? ' · fechado' : ''
                }}
              </option>
            }
          </select>
        </app-field>
        <div class="grid gap-3 sm:grid-cols-2">
          <app-field label="Código" [required]="true" [error]="act.field('code')">
            <input
              appControl
              class="input"
              name="code"
              data-testid="bg-code"
              [(ngModel)]="f.code"
            />
          </app-field>
          <app-field label="Nome" [required]="true" [error]="act.field('name')">
            <input
              appControl
              class="input"
              name="name"
              data-testid="bg-name"
              [(ngModel)]="f.name"
            />
          </app-field>
        </div>
        <app-field
          label="Controlo das compras"
          hint="Fica na versão; muda-se numa revisão aprovada."
          [error]="act.field('control')"
        >
          <select appControl class="input" name="control" [(ngModel)]="f.control">
            <option value="BLOCK">{{ control('BLOCK') }}</option>
            <option value="WARN">{{ control('WARN') }}</option>
          </select>
        </app-field>
      </div>
      <div footer class="flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(false)">Cancelar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="bg-create"
          [disabled]="act.busy()"
          (click)="create()"
        >
          Criar
        </button>
      </div>
    </app-modal>

    <app-modal title="Compras sem orçamento" [open]="policyOpen()" (closed)="policyOpen.set(false)">
      <app-error-alert [error]="policyAct.error()" [showDetails]="true" />
      <p class="mb-3 text-sm text-muted">
        Vale quando o exercício não tem orçamento das Finanças activo nem fechado e o centro de
        custo não tem verba antiga das Compras.
      </p>
      <div class="space-y-3">
        <app-field label="Entidade" [required]="true">
          <select
            appControl
            class="input"
            name="ple"
            data-testid="bp-le"
            [ngModel]="policyLe"
            (ngModelChange)="pickPolicyEntity($event)"
          >
            <option value="">—</option>
            @for (e of policyEntities(); track e.legalEntity.id) {
              <option [value]="e.legalEntity.id">
                {{ e.legalEntity.code }} — {{ e.legalEntity.name }}
              </option>
            }
          </select>
        </app-field>
        @if (policy(); as p) {
          <app-field
            label="Ao comprometer sem orçamento"
            [error]="policyAct.field('missingBudgetPolicy')"
            [hint]="p.canManage ? null : 'Só quem aprova orçamentos desta entidade altera.'"
          >
            <select
              appControl
              class="input"
              name="policy"
              data-testid="bp-policy"
              [(ngModel)]="policyValue"
              [disabled]="!p.canManage"
            >
              <option value="ALLOW">{{ missing('ALLOW') }}</option>
              <option value="WARN">{{ missing('WARN') }}</option>
              <option value="BLOCK">{{ missing('BLOCK') }}</option>
            </select>
          </app-field>
        }
      </div>
      <div footer class="flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="policyOpen.set(false)">Fechar</button>
        @if (policy()?.canManage) {
          <button
            type="button"
            class="btn-primary"
            data-testid="bp-save"
            [disabled]="policyAct.busy()"
            (click)="savePolicy()"
          >
            Guardar
          </button>
        }
      </div>
    </app-modal>
  `,
})
export class FinanceBudgets {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly workspace = inject(Workspace);
  protected readonly rows = signal<BudgetListRow[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly entities = signal<BudgetOptions[]>([]);
  protected readonly years = signal<BudgetOptions['fiscalYears']>([]);
  protected readonly dialog = signal(false);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly tone = versionTone;
  protected readonly budgetStatus = (s: string) => BUDGET_STATUS[s] ?? s;
  protected readonly versionStatus = (s: string) => VERSION_STATUS[s] ?? s;
  protected readonly control = (s: string) => CONTROL_LABEL[s] ?? s;
  protected readonly canManage = computed(() => this.workspace.canAny('finance.budgets.manage'));
  protected f = { legalEntityId: '', fiscalYearId: '', code: '', name: '', control: 'BLOCK' };
  protected readonly policyOpen = signal(false);
  protected readonly policyEntities = signal<BudgetOptions[]>([]);
  protected readonly policy = signal<BudgetSettings | null>(null);
  protected readonly policyAct = new Action();
  protected readonly missing = (p: string) => MISSING_POLICY[p] ?? p;
  protected policyLe = '';
  protected policyValue = 'ALLOW';
  protected readonly columns: Column<BudgetListRow>[] = [
    { key: 'entity', label: 'Entidade', value: (b) => b.legalEntity.code },
    { key: 'year', label: 'Exercício', value: (b) => b.fiscalYear.code },
    { key: 'budget', label: 'Orçamento', required: true, value: (b) => b.code },
    { key: 'active', label: 'Versão activa', value: (b) => b.active?.expenseTotal ?? '' },
    { key: 'status', label: 'Estado', value: (b) => BUDGET_STATUS[b.status] },
  ];

  constructor() {
    void this.load();
  }

  protected async load() {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.rows.set(await this.api.get<BudgetListRow[]>('finance/budgets'));
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async openPolicy() {
    this.policyAct.error.set(null);
    this.policy.set(null);
    this.policyLe = '';
    this.policyEntities.set(
      await this.api.get<BudgetOptions[]>('finance/budgets/options').catch(() => []),
    );
    this.policyOpen.set(true);
  }
  protected async pickPolicyEntity(le: string) {
    this.policyLe = le;
    this.policy.set(null);
    if (!le) return;
    const p = await this.policyAct.run(() =>
      this.api.get<BudgetSettings>('finance/budget-settings', { legalEntityId: le }),
    );
    if (!p) return;
    this.policy.set(p);
    this.policyValue = p.missingBudgetPolicy;
  }
  protected async savePolicy() {
    const p = this.policy()!;
    const r = await this.policyAct.run(() =>
      this.api.put<BudgetSettings>('finance/budget-settings', {
        legalEntityId: p.legalEntity.id,
        missingBudgetPolicy: this.policyValue,
        expectedVersion: p.version,
      }),
    );
    if (!r) return;
    this.policy.set(r);
    this.toasts.show('Política guardada.');
  }

  protected async openNew() {
    this.act.error.set(null);
    this.f = { legalEntityId: '', fiscalYearId: '', code: '', name: '', control: 'BLOCK' };
    this.years.set([]);
    const all = await this.api.get<BudgetOptions[]>('finance/budgets/options').catch(() => []);
    this.entities.set(all.filter((e) => e.canManage));
    this.dialog.set(true);
  }
  protected async pickEntity(le: string) {
    this.f.fiscalYearId = '';
    this.years.set([]);
    if (!le) return;
    const [o] = await this.api
      .get<BudgetOptions[]>('finance/budgets/options', { legalEntityId: le })
      .catch(() => []);
    this.years.set(o?.fiscalYears ?? []);
  }
  protected async create() {
    const r = await this.act.run(() => this.api.post<BudgetDetail>('finance/budgets', this.f));
    if (!r) return;
    this.dialog.set(false);
    this.toasts.show('Orçamento criado: prepare as linhas da versão 1.');
    await this.router.navigate(['/financas/orcamentos', r.id]);
  }
}
