import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { ConfirmService } from '../ui/confirm';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  BUDGET_STATUS,
  type BudgetDetail,
  type BudgetOptions,
  type BudgetVersion,
  type BudgetVersionDetail,
  CONTROL_LABEL,
  fromGrid,
  type GridRow,
  type Overrun,
  rowTotal,
  toGrid,
  VERSION_STATUS,
  versionTone,
} from './budgets-model';

type ReasonMode = 'revise' | 'reject' | 'close';

/**
 * Orçamento: versões e a grelha conta × centro de custo × mês da versão escolhida. Um rascunho altera-se e submete-se
 * por quem prepara; outra pessoa aprova (com aviso do que fica abaixo do consumido) e activa — a activação volta a
 * calcular o consumo e exige confirmação explícita se a versão fica abaixo dele.
 */
@Component({
  selector: 'app-finance-budget-detail',
  imports: [
    FormsModule,
    RouterLink,
    EntityFormPage,
    DataTable,
    CellDef,
    Modal,
    FormField,
    FieldControl,
    ErrorAlert,
    AuditHistory,
  ],
  template: `
    <app-entity-form-page
      [title]="b() ? 'Orçamento ' + b()!.code : 'Orçamento'"
      [subtitle]="
        b()
          ? b()!.legalEntity.code + ' · exercício ' + b()!.fiscalYear.code + ' · ' + b()!.name
          : ''
      "
      formId="finance-budget"
      [loading]="!b()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (b(); as x) {
        <section class="card space-y-3" aria-label="Estado do orçamento" data-testid="bd-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" data-testid="bd-status">{{ budgetStatus(x.status) }}</span>
            @if (x.closeReason) {
              <span class="text-sm text-muted"
                >Fechado por {{ x.closedBy }} em {{ when(x.closedAt) }}: {{ x.closeReason }}</span
              >
            }
            <span class="flex-1"></span>
            <a
              class="btn-secondary"
              data-testid="bd-execution"
              [routerLink]="['/financas/orcamentos', x.id, 'execucao']"
              >Execução e reconciliação</a
            >
            @if (x.can.revise) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="bd-revise"
                (click)="openReason('revise')"
              >
                Abrir revisão
              </button>
            }
            @if (x.can.close) {
              <button type="button" class="btn-secondary" (click)="openReason('close')">
                Fechar orçamento
              </button>
            }
          </div>
          @if (act.error() && mode() === null; as err) {
            <app-error-alert [error]="act.error()" [showDetails]="true" />
          }
        </section>

        <app-data-table
          label="Versões do orçamento"
          tableId="finance-budget-versions"
          [columns]="columns"
          [rows]="x.versions"
          [total]="x.versions.length"
          [loading]="false"
          [error]="null"
          [limit]="200"
          emptyText="Sem versões."
        >
          <ng-template appCell="number" let-row>
            <button
              type="button"
              class="link"
              [attr.aria-pressed]="row.id === selectedId()"
              (click)="select(row.id)"
            >
              Versão {{ row.number }}
            </button>
            @if (row.reason) {
              <span class="block text-xs text-muted">{{ row.reason }}</span>
            }
          </ng-template>
          <ng-template appCell="status" let-row>
            <span class="badge" [class]="tone(row.status)">{{ versionStatus(row.status) }}</span>
          </ng-template>
          <ng-template appCell="totals" let-row>
            <span class="text-sm tabular-nums">{{ money(row.expenseTotal, row.currency) }}</span>
            <span class="block text-xs text-muted tabular-nums"
              >rendimentos {{ money(row.revenueTotal, row.currency) }}</span
            >
          </ng-template>
        </app-data-table>

        @if (v(); as ver) {
          <section
            class="card space-y-3"
            aria-labelledby="bd-version-title"
            data-testid="bd-version"
          >
            <div class="flex flex-wrap items-center gap-2">
              <h2 id="bd-version-title" class="font-semibold">Versão {{ ver.number }}</h2>
              <span class="badge" [class]="tone(ver.status)" data-testid="bd-version-status">{{
                versionStatus(ver.status)
              }}</span>
              <span class="text-sm text-muted">{{ control(ver.control) }}</span>
            </div>
            <dl class="grid gap-2 text-sm sm:grid-cols-4">
              <div>
                <dt class="text-muted">Gastos</dt>
                <dd class="tabular-nums" data-testid="bd-expense">
                  {{ money(ver.expenseTotal, ver.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Rendimentos</dt>
                <dd class="tabular-nums">{{ money(ver.revenueTotal, ver.currency) }}</dd>
              </div>
              <div>
                <dt class="text-muted">Preparada</dt>
                <dd>
                  {{ ver.createdBy ?? '—'
                  }}{{ ver.basedOnNumber ? ' · a partir da v' + ver.basedOnNumber : '' }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Decisão</dt>
                <dd>
                  {{ ver.decidedBy ? ver.decidedBy + ' · ' + when(ver.decidedAt) : '—' }}
                  @if (ver.decisionReason) {
                    <span class="block text-xs text-muted">{{ ver.decisionReason }}</span>
                  }
                </dd>
              </div>
            </dl>
            @if (ver.activationOverruns?.length) {
              <div class="rounded border border-warning p-2 text-sm" data-testid="bd-overruns">
                <p class="font-medium">
                  Activada por {{ ver.activatedBy }} com confirmação: ficou abaixo do consumido em
                </p>
                <ul class="list-disc pl-5">
                  @for (o of ver.activationOverruns; track o.id) {
                    <li>{{ overrunText(o, ver.currency) }}</li>
                  }
                </ul>
              </div>
            }
            @if (warnings().length) {
              <div class="rounded border border-warning p-2 text-sm" data-testid="bd-warnings">
                <p class="font-medium">Fica abaixo do já comprometido e realizado (nesta hora):</p>
                <ul class="list-disc pl-5">
                  @for (o of warnings(); track o.id) {
                    <li>{{ overrunText(o, ver.currency) }}</li>
                  }
                </ul>
              </div>
            }
            <div class="flex flex-wrap gap-2">
              @if (ver.can.edit) {
                <label class="flex items-center gap-2 text-sm" for="bd-control">
                  Controlo
                  <select
                    id="bd-control"
                    class="input w-auto"
                    name="control"
                    [(ngModel)]="controlValue"
                  >
                    <option value="BLOCK">{{ control('BLOCK') }}</option>
                    <option value="WARN">{{ control('WARN') }}</option>
                  </select>
                </label>
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="bd-save"
                  [disabled]="act.busy()"
                  (click)="save(ver)"
                >
                  Guardar linhas
                </button>
              }
              @if (ver.can.submit) {
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="bd-submit"
                  (click)="submit(ver)"
                >
                  Submeter
                </button>
              }
              @if (ver.can.discard) {
                <button type="button" class="btn-secondary" (click)="discard(ver)">
                  Descartar
                </button>
              }
              @if (ver.can.decide) {
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="bd-approve"
                  (click)="approve(ver)"
                >
                  Aprovar
                </button>
                <button type="button" class="btn-secondary" (click)="openReason('reject')">
                  Recusar
                </button>
              }
              @if (ver.can.activate) {
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="bd-activate"
                  (click)="activate(ver)"
                >
                  Activar
                </button>
              }
            </div>
            @if (gridIssues().length) {
              <ul class="text-sm text-danger-text" role="alert">
                @for (i of gridIssues(); track i) {
                  <li>{{ i }}</li>
                }
              </ul>
            }

            <div class="overflow-x-auto" data-testid="bd-grid">
              <table class="min-w-full text-sm">
                <caption class="sr-only">
                  Linhas da versão
                  {{
                    ver.number
                  }}: conta, centro de custo e valor por período
                </caption>
                <thead>
                  <tr class="text-left text-muted">
                    <th scope="col" class="min-w-48 p-1">Conta</th>
                    <th scope="col" class="min-w-36 p-1">Centro de custo</th>
                    @for (p of periods(); track p.id) {
                      <th scope="col" class="min-w-24 p-1 text-right">{{ p.name }}</th>
                    }
                    <th scope="col" class="min-w-28 p-1 text-right">Total</th>
                    @if (ver.can.edit) {
                      <th scope="col" class="p-1"><span class="sr-only">Remover</span></th>
                    }
                  </tr>
                </thead>
                <tbody>
                  @for (r of grid(); track $index; let ri = $index) {
                    <tr class="border-t border-border">
                      <td class="p-1">
                        @if (ver.can.edit) {
                          <select
                            class="input"
                            [attr.aria-label]="'Conta da linha ' + (ri + 1)"
                            [attr.data-testid]="'bd-acc-' + ri"
                            [(ngModel)]="r.accountId"
                            [name]="'acc' + ri"
                          >
                            <option value="">—</option>
                            @for (a of accounts(); track a.id) {
                              <option [value]="a.id">
                                {{ a.code }} — {{ a.name
                                }}{{ a.nature === 'REVENUE' ? ' (rendimento)' : '' }}
                              </option>
                            }
                          </select>
                        } @else {
                          {{ accountLabel(r.accountId) }}
                        }
                      </td>
                      <td class="p-1">
                        @if (ver.can.edit) {
                          <select
                            class="input"
                            [attr.aria-label]="'Centro de custo da linha ' + (ri + 1)"
                            [attr.data-testid]="'bd-cc-' + ri"
                            [(ngModel)]="r.costCenterId"
                            [name]="'cc' + ri"
                          >
                            <option [ngValue]="null">Sem centro de custo</option>
                            @for (c of costCenters(); track c.id) {
                              <option [ngValue]="c.id">{{ c.code }} — {{ c.name }}</option>
                            }
                          </select>
                        } @else {
                          {{ costCenterLabel(r.costCenterId) }}
                        }
                      </td>
                      @for (p of periods(); track p.id; let pi = $index) {
                        <td class="p-1 text-right tabular-nums">
                          @if (ver.can.edit) {
                            <input
                              class="input text-right"
                              inputmode="decimal"
                              [attr.aria-label]="p.name + ', linha ' + (ri + 1)"
                              [attr.data-testid]="'bd-amt-' + ri + '-' + pi"
                              [(ngModel)]="r.amounts[pi]"
                              [name]="'a' + ri + '-' + pi"
                            />
                          } @else {
                            {{ r.amounts[pi] ? money(r.amounts[pi]) : '' }}
                          }
                        </td>
                      }
                      <td class="p-1 text-right font-medium tabular-nums">{{ money(total(r)) }}</td>
                      @if (ver.can.edit) {
                        <td class="p-1">
                          <button
                            type="button"
                            class="btn-secondary text-xs"
                            [attr.aria-label]="'Remover a linha ' + (ri + 1)"
                            (click)="removeRow(ri)"
                          >
                            Remover
                          </button>
                        </td>
                      }
                    </tr>
                  } @empty {
                    <tr>
                      <td class="p-2 text-muted" [attr.colspan]="periods().length + 3">
                        Ainda sem linhas.
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            @if (ver.can.edit) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="bd-add-row"
                (click)="addRow()"
              >
                Adicionar linha
              </button>
            }
          </section>
          <app-audit-history
            entityType="finance_budget_version"
            [entityId]="ver.id"
            [refreshKey]="ver.version"
          />
        }
        <app-audit-history entityType="finance_budget" [entityId]="x.id" [refreshKey]="x.version" />
      }
    </app-entity-form-page>

    <app-modal [title]="reasonTitle()" [open]="mode() !== null" (closed)="mode.set(null)">
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
        <textarea
          appControl
          class="input min-h-16"
          name="reason"
          data-testid="bd-reason"
          [(ngModel)]="reason"
        ></textarea>
      </app-field>
      <div footer class="flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="mode.set(null)">Cancelar</button>
        <button
          type="button"
          [class]="mode() === 'revise' ? 'btn-primary' : 'btn-danger'"
          data-testid="bd-reason-ok"
          [disabled]="act.busy()"
          (click)="confirmReason()"
        >
          {{ mode() === 'revise' ? 'Abrir revisão' : mode() === 'reject' ? 'Recusar' : 'Fechar' }}
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceBudgetDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly b = signal<BudgetDetail | null>(null);
  protected readonly v = signal<BudgetVersionDetail | null>(null);
  protected readonly options = signal<BudgetOptions | null>(null);
  protected readonly grid = signal<GridRow[]>([]);
  protected readonly gridIssues = signal<string[]>([]);
  protected readonly warnings = signal<Overrun[]>([]);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly mode = signal<ReasonMode | null>(null);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = versionTone;
  protected readonly budgetStatus = (s: string) => BUDGET_STATUS[s] ?? s;
  protected readonly versionStatus = (s: string) => VERSION_STATUS[s] ?? s;
  protected readonly control = (s: string) => CONTROL_LABEL[s] ?? s;
  protected readonly total = rowTotal;
  protected reason = '';
  protected controlValue = 'BLOCK';
  protected readonly periods = computed(() => {
    const b = this.b();
    return this.options()?.fiscalYears.find((y) => y.id === b?.fiscalYear.id)?.periods ?? [];
  });
  protected readonly accounts = computed(() => this.options()?.accounts ?? []);
  protected readonly costCenters = computed(() => this.options()?.costCenters ?? []);
  protected readonly reasonTitle = computed(() =>
    this.mode() === 'revise'
      ? 'Abrir revisão'
      : this.mode() === 'reject'
        ? 'Recusar a versão'
        : 'Fechar o orçamento',
  );
  protected readonly columns: Column<BudgetVersion>[] = [
    { key: 'number', label: 'Versão', required: true, value: (x) => String(x.number) },
    { key: 'status', label: 'Estado', value: (x) => VERSION_STATUS[x.status] },
    { key: 'totals', label: 'Gastos', value: (x) => x.expenseTotal },
    { key: 'who', label: 'Preparada por', value: (x) => x.createdBy ?? '' },
    {
      key: 'activated',
      label: 'Activada',
      value: (x) => (x.activatedAt ? formatDateTime(x.activatedAt) : ''),
    },
  ];

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load(keep?: string) {
    this.loadError.set(null);
    try {
      const x = await this.api.get<BudgetDetail>(`finance/budgets/${this.id()}`);
      this.b.set(x);
      this.breadcrumbs.setCurrent(`Orçamento ${x.code}`);
      if (!this.options() || this.options()!.legalEntity.id !== x.legalEntity.id) {
        const [o] = await this.api.get<BudgetOptions[]>('finance/budgets/options', {
          legalEntityId: x.legalEntity.id,
        });
        this.options.set(o ?? null);
      }
      const current =
        x.versions.find((ver) => ver.id === keep) ??
        x.versions.find((ver) => ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(ver.status)) ??
        x.versions.find((ver) => ver.id === x.activeVersionId) ??
        x.versions[0];
      if (current) await this.select(current.id);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async select(id: string) {
    this.selectedId.set(id);
    this.warnings.set([]);
    this.gridIssues.set([]);
    const ver = await this.api.get<BudgetVersionDetail>(`finance/budget-versions/${id}`);
    this.setVersion(ver);
    if (ver.status === 'SUBMITTED' || ver.status === 'APPROVED') {
      const c = await this.api
        .get<{ overruns: Overrun[] }>(`finance/budget-versions/${id}/check`)
        .catch(() => ({ overruns: [] }));
      this.warnings.set(c.overruns);
    }
  }
  private setVersion(ver: BudgetVersionDetail) {
    this.v.set(ver);
    this.controlValue = ver.control;
    this.grid.set(toGrid(ver.lines, this.periods()));
  }

  protected accountLabel(id: string) {
    const a = this.accounts().find((x) => x.id === id);
    return a ? `${a.code} — ${a.name}` : '—';
  }
  protected costCenterLabel(id: string | null) {
    if (!id) return 'Sem centro de custo';
    const c = this.costCenters().find((x) => x.id === id);
    return c ? `${c.code} — ${c.name}` : '—';
  }
  protected overrunText(o: Overrun, currency: string) {
    return `${o.label}: orçado ${money(o.budgeted, currency)}, consumido ${money(o.consumed, currency)} (falta ${money(o.shortfall, currency)})`;
  }
  protected addRow() {
    this.grid.update((g) => [
      ...g,
      { accountId: '', costCenterId: null, amounts: this.periods().map(() => '') },
    ]);
  }
  protected removeRow(i: number) {
    this.grid.update((g) => g.filter((_, j) => j !== i));
  }

  protected async save(ver: BudgetVersionDetail) {
    const g = fromGrid(this.grid(), this.periods());
    this.gridIssues.set(g.issues);
    if (g.issues.length) return;
    const r = await this.act.run(() =>
      this.api.put<BudgetVersionDetail>(`finance/budget-versions/${ver.id}/lines`, {
        expectedVersion: ver.version,
        control: this.controlValue,
        lines: g.lines,
      }),
    );
    if (!r) return;
    this.setVersion(r);
    this.toasts.show('Linhas guardadas.');
    await this.refreshBudget(r.id);
  }
  private async refreshBudget(keep: string) {
    const x = await this.api.get<BudgetDetail>(`finance/budgets/${this.id()}`);
    this.b.set(x);
    this.selectedId.set(keep);
  }

  protected async submit(ver: BudgetVersionDetail) {
    const ok = await this.confirm.ask({
      title: 'Submeter a versão',
      message: `A versão ${ver.number} (${ver.lineCount} linhas, gastos ${money(ver.expenseTotal, ver.currency)}) fica fixa; outra pessoa aprova-a ou recusa-a.`,
      confirmLabel: 'Submeter',
    });
    if (!ok) return;
    await this.step(ver, 'submit', 'Submetida para aprovação.');
  }
  protected async approve(ver: BudgetVersionDetail) {
    const w = this.warnings();
    const ok = await this.confirm.ask({
      title: 'Aprovar a versão',
      message: w.length
        ? `Atenção: nesta hora a versão fica abaixo do consumido em ${w.length} ${w.length === 1 ? 'caso' : 'casos'} (lista acima). A activação volta a verificar e pede confirmação. Aprovar?`
        : `Aprova a versão ${ver.number}? Depois de aprovada, activa-se para passar a valer.`,
      confirmLabel: 'Aprovar',
    });
    if (!ok) return;
    await this.step(ver, 'approve', 'Versão aprovada: falta activar.');
  }
  protected async discard(ver: BudgetVersionDetail) {
    const ok = await this.confirm.ask({
      title: 'Descartar o rascunho',
      message: `A revisão ${ver.number} e as suas linhas apagam-se. A versão activa não muda.`,
      confirmLabel: 'Descartar',
      danger: true,
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post<BudgetDetail>(`finance/budget-versions/${ver.id}/discard`, {
        expectedVersion: ver.version,
      }),
    );
    if (!r) return;
    this.toasts.show('Rascunho descartado.');
    await this.load();
  }

  /** Activar: se a API responder que fica abaixo do consumido, mostra a lista e pede confirmação explícita. */
  protected async activate(ver: BudgetVersionDetail) {
    const ok = await this.confirm.ask({
      title: 'Activar a versão',
      message: `A versão ${ver.number} passa a ser a referência do orçamento; a activa anterior fica substituída.`,
      confirmLabel: 'Activar',
    });
    if (!ok) return;
    let r = await this.act.run(() =>
      this.api.post<BudgetVersionDetail>(`finance/budget-versions/${ver.id}/activate`, {
        expectedVersion: ver.version,
      }),
    );
    const err = this.act.error();
    if (!r && err?.code === 'BUDGET_BELOW_CONSUMPTION') {
      const sure = await this.confirm.ask({
        title: 'Fica abaixo do consumido',
        message: `${err.details.map((d) => d.message).join('; ')}. Com controlo de bloqueio, as compras seguintes nesses casos são recusadas. Activar mesmo assim (fica registado)?`,
        confirmLabel: 'Activar com confirmação',
        danger: true,
      });
      if (!sure) return;
      r = await this.act.run(() =>
        this.api.post<BudgetVersionDetail>(`finance/budget-versions/${ver.id}/activate`, {
          expectedVersion: ver.version,
          acknowledgeOverrun: true,
        }),
      );
    }
    if (!r) return;
    this.toasts.show('Versão activa.');
    await this.load(r.id);
  }

  private async step(ver: BudgetVersionDetail, action: string, message: string) {
    const r = await this.act.run(() =>
      this.api.post<BudgetVersionDetail>(`finance/budget-versions/${ver.id}/${action}`, {
        expectedVersion: ver.version,
      }),
    );
    if (!r) return;
    this.toasts.show(message);
    await this.load(r.id);
  }

  protected openReason(m: ReasonMode) {
    this.act.error.set(null);
    this.reason = '';
    this.mode.set(m);
  }
  protected async confirmReason() {
    const m = this.mode();
    const x = this.b()!;
    const ver = this.v();
    const r = await this.act.run<{ id: string }>(() =>
      m === 'revise'
        ? this.api.post<{ id: string }>(`finance/budgets/${x.id}/revisions`, {
            expectedVersion: x.version,
            reason: this.reason,
          })
        : m === 'reject'
          ? this.api.post<{ id: string }>(`finance/budget-versions/${ver!.id}/reject`, {
              expectedVersion: ver!.version,
              reason: this.reason,
            })
          : this.api.post<{ id: string }>(`finance/budgets/${x.id}/close`, {
              expectedVersion: x.version,
              reason: this.reason,
            }),
    );
    if (!r) return;
    this.mode.set(null);
    this.toasts.show(
      m === 'revise'
        ? 'Revisão aberta em rascunho.'
        : m === 'reject'
          ? 'Versão recusada.'
          : 'Orçamento fechado.',
    );
    await this.load(m === 'revise' ? r.id : ver?.id);
  }

  protected back() {
    void this.router.navigate(['/financas/orcamentos']);
  }
}
