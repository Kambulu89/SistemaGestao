import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { saveFile } from '../ui/save-file';
import { Tabs, type TabItem } from '../ui/tabs';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  ACCOUNTING_STATUS,
  type BudgetDetail,
  type BudgetReconciliation,
  DOC_TYPE,
  type ExecutionReport,
  FLAG_LABEL,
  flagTone,
  isNegative,
  type ReconciliationDocument,
  VERSION_STATUS,
} from './budgets-model';

type CcRow = ExecutionReport['costCenters'][number];
type NoCcRow = ExecutionReport['withoutCostCenter'][number];
type StockRow = BudgetReconciliation['stock'][number];

/**
 * Execução do orçamento (11.9b): orçado / comprometido / trânsito / realizado / disponível / desvio por centro de
 * custo (controlo anual), por conta × centro de custo × mês e por conta sem centro de custo; reconciliação Compras ↔
 * razão (regras de gastos sem centro de custo, documentos e bens em stock); exportação CSV.
 */
@Component({
  selector: 'app-finance-budget-execution',
  imports: [
    FormsModule,
    EntityFormPage,
    DataTable,
    CellDef,
    Tabs,
    Skeleton,
    ErrorState,
    EmptyState,
  ],
  template: `
    <app-entity-form-page
      [title]="b() ? 'Execução · ' + b()!.code : 'Execução do orçamento'"
      [subtitle]="
        b()
          ? b()!.legalEntity.code + ' · exercício ' + b()!.fiscalYear.code + ' · ' + b()!.name
          : ''
      "
      formId="finance-budget-execution"
      [loading]="!b()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="init()"
    >
      @if (b(); as x) {
        <section class="card flex flex-wrap items-end gap-3" aria-label="Versão e exportação">
          <label class="flex flex-col gap-1 text-sm" for="be-version">
            Versão
            <select
              id="be-version"
              class="input w-auto"
              data-testid="be-version"
              [ngModel]="versionId()"
              (ngModelChange)="pickVersion($event)"
            >
              @for (v of x.versions; track v.id) {
                <option [value]="v.id">v{{ v.number }} · {{ versionStatus(v.status) }}</option>
              }
            </select>
          </label>
          <span class="flex-1"></span>
          <button
            type="button"
            class="btn-secondary"
            data-testid="be-export"
            [disabled]="exporting() || !report()"
            (click)="exportCsv()"
          >
            Exportar CSV
          </button>
        </section>

        <app-tabs label="Execução do orçamento" [tabs]="tabs" [(active)]="tab" />

        @if (tab() === 'execucao') {
          <div role="tabpanel" id="panel-execucao" aria-labelledby="tab-execucao" class="space-y-4">
            @if (reportLoading()) {
              <app-skeleton />
            } @else if (reportError()) {
              <app-error-state [error]="reportError()" (retry)="loadReport()" />
            } @else if (report(); as r) {
              @if (!r.accounts.length && !r.costCenters.length) {
                <app-empty-state
                  title="Sem valores neste exercício"
                  description="A versão não tem linhas e ainda não há compromissos nem realizado."
                />
              } @else {
                <section class="card" aria-label="Resumo" data-testid="be-summary">
                  <dl class="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                    <div>
                      <dt class="text-muted">Gastos orçados</dt>
                      <dd class="tabular-nums">
                        {{ money(r.totals.expenseBudget, r.version.currency) }}
                      </dd>
                    </div>
                    <div>
                      <dt class="text-muted">Comprometido</dt>
                      <dd class="tabular-nums">{{ money(r.totals.committed) }}</dd>
                    </div>
                    <div>
                      <dt class="text-muted">Em trânsito</dt>
                      <dd class="tabular-nums">{{ money(r.totals.inTransit) }}</dd>
                    </div>
                    <div>
                      <dt class="text-muted">Realizado</dt>
                      <dd class="tabular-nums">{{ money(r.totals.expenseActual) }}</dd>
                    </div>
                    <div>
                      <dt class="text-muted">Disponível</dt>
                      <dd
                        class="font-semibold tabular-nums"
                        [class.text-danger-text]="neg(r.totals.expenseAvailable)"
                        data-testid="be-available"
                      >
                        {{ money(r.totals.expenseAvailable) }}
                      </dd>
                    </div>
                    <div>
                      <dt class="text-muted">Rendimentos (real − orçado)</dt>
                      <dd class="tabular-nums">{{ money(r.totals.revenueVariance) }}</dd>
                    </div>
                  </dl>
                  <p class="mt-2 text-xs text-muted">
                    Disponível = orçado − comprometido − em trânsito − realizado (anual por centro
                    de custo). Em trânsito: facturas validadas cujo lançamento ainda não está no
                    razão.
                  </p>
                </section>

                <app-data-table
                  label="Centros de custo (controlo anual)"
                  tableId="finance-budget-cost-centers"
                  [columns]="ccColumns"
                  [rows]="r.costCenters"
                  [total]="r.costCenters.length"
                  [loading]="false"
                  [error]="null"
                  [limit]="200"
                  emptyText="Sem centros de custo com valores."
                >
                  <ng-template appCell="available" let-row>
                    <span
                      class="tabular-nums"
                      [class.text-danger-text]="neg(row.totals.available)"
                      [attr.data-testid]="'be-cc-available-' + row.costCenter.code"
                      >{{ money(row.totals.available) }}</span
                    >
                  </ng-template>
                </app-data-table>

                <section class="card space-y-2" aria-labelledby="be-matrix-title">
                  <h2 id="be-matrix-title" class="font-semibold">
                    Por conta, centro de custo e mês
                  </h2>
                  <p class="text-xs text-muted">Em cada mês: realizado / orçado.</p>
                  <div class="overflow-x-auto" data-testid="be-matrix">
                    <table class="min-w-full text-sm">
                      <caption class="sr-only">
                        Realizado e orçado por conta, centro de custo e mês
                      </caption>
                      <thead>
                        <tr class="text-left text-muted">
                          <th scope="col" class="min-w-40 p-1">Conta</th>
                          <th scope="col" class="min-w-32 p-1">Centro de custo</th>
                          @for (p of r.periods; track p.id) {
                            <th scope="col" class="min-w-32 p-1 text-right">{{ p.name }}</th>
                          }
                          <th scope="col" class="min-w-28 p-1 text-right">Orçado</th>
                          <th scope="col" class="min-w-28 p-1 text-right">Realizado</th>
                          <th scope="col" class="min-w-28 p-1 text-right">Desvio</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (a of r.accounts; track a.account.id + (a.costCenter?.id ?? '')) {
                          <tr class="border-t border-border">
                            <th scope="row" class="p-1 text-left font-normal">
                              {{ a.account.code }} — {{ a.account.name }}
                              @if (a.nature === 'REVENUE') {
                                <span class="block text-xs text-muted">rendimento</span>
                              }
                            </th>
                            <td class="p-1">{{ a.costCenter ? a.costCenter.code : '—' }}</td>
                            @for (p of r.periods; track p.id; let i = $index) {
                              <td class="p-1 text-right whitespace-nowrap tabular-nums">
                                @if (a.actual[i] !== '0.00' || a.budget[i] !== '0.00') {
                                  {{ money(a.actual[i]) }} / {{ money(a.budget[i]) }}
                                }
                              </td>
                            }
                            <td class="p-1 text-right tabular-nums">
                              {{ money(a.totals.budget) }}
                            </td>
                            <td class="p-1 text-right tabular-nums">
                              {{ money(a.totals.actual) }}
                            </td>
                            <td
                              class="p-1 text-right tabular-nums"
                              [class.text-danger-text]="
                                a.nature === 'EXPENSE' && neg(a.totals.variance)
                              "
                            >
                              {{ money(a.totals.variance) }}
                            </td>
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>
                </section>

                @if (r.withoutCostCenter.length) {
                  <app-data-table
                    label="Gastos sem centro de custo"
                    tableId="finance-budget-no-cost-center"
                    [columns]="noCcColumns"
                    [rows]="r.withoutCostCenter"
                    [total]="r.withoutCostCenter.length"
                    [loading]="false"
                    [error]="null"
                    [limit]="200"
                    emptyText="Sem gastos sem centro de custo."
                  />
                }
              }
            }
          </div>
        }

        @if (tab() === 'reconciliacao') {
          <div
            role="tabpanel"
            id="panel-reconciliacao"
            aria-labelledby="tab-reconciliacao"
            class="space-y-4"
          >
            @if (recLoading()) {
              <app-skeleton />
            } @else if (recError()) {
              <app-error-state [error]="recError()" (retry)="loadReconciliation()" />
            } @else if (rec(); as c) {
              <section
                class="card space-y-2"
                aria-labelledby="be-rules-title"
                data-testid="be-rules"
              >
                <h2 id="be-rules-title" class="font-semibold">
                  Regras de gastos sem centro de custo
                </h2>
                @if (c.rulesWithoutCostCenter.length) {
                  <p class="text-sm text-warning-text">
                    O que estas regras lançam fica no razão sem centro de custo e não conta no
                    consumo dos centros (aparece em "Gastos sem centro de custo"). Active "usar o
                    centro de custo do evento" nas linhas indicadas.
                  </p>
                  <ul class="list-disc space-y-1 pl-5 text-sm">
                    @for (rule of c.rulesWithoutCostCenter; track rule.ruleId) {
                      <li>
                        <span class="font-medium">{{ rule.code }}</span> ({{ rule.source }} ·
                        {{ rule.event }}):
                        @for (l of rule.lines; track l.lineNo; let last = $last) {
                          linha {{ l.lineNo }} {{ l.accountCode }} — {{ l.accountName }} ({{
                            l.amountKey
                          }}){{ last ? '' : ';' }}
                        }
                      </li>
                    }
                  </ul>
                } @else {
                  <p class="text-sm text-muted">
                    Todas as regras activas levam o centro de custo nas linhas de gastos.
                  </p>
                }
              </section>

              <app-data-table
                label="Documentos das Compras e o razão"
                tableId="finance-budget-reconciliation"
                [columns]="docColumns"
                [rows]="c.documents"
                [total]="c.documents.length"
                [loading]="false"
                [error]="null"
                [limit]="200"
                emptyText="Ainda não há facturas nem notas de crédito validadas com centro de custo neste exercício."
              >
                <ng-template appCell="doc" let-row>
                  <span class="text-sm">{{ docType(row.type) }} {{ row.ref ?? '' }}</span>
                  <span class="block text-xs text-muted"
                    >{{ row.date }} · {{ row.costCenter.code }}</span
                  >
                </ng-template>
                <ng-template appCell="status" let-row>
                  <span class="text-sm">{{ accountingStatus(row.accountingStatus) }}</span>
                </ng-template>
                <ng-template appCell="ledger" let-row>
                  <span class="text-sm tabular-nums">{{ money(row.ledger.withCostCenter) }}</span>
                  @if (row.ledger.withoutCostCenter !== '0.00') {
                    <span class="block text-xs text-muted tabular-nums"
                      >sem centro {{ money(row.ledger.withoutCostCenter) }}</span
                    >
                  }
                </ng-template>
                <ng-template appCell="flags" let-row>
                  <div class="flex flex-wrap gap-1" [attr.data-testid]="'be-flags-' + row.ref">
                    @for (f of row.flags; track f) {
                      <span class="badge" [class]="tone(f)">{{ flag(f) }}</span>
                    }
                  </div>
                </ng-template>
              </app-data-table>

              <app-data-table
                label="Bens em stock por centro de custo"
                tableId="finance-budget-stock"
                [columns]="stockColumns"
                [rows]="c.stock"
                [total]="c.stock.length"
                [loading]="false"
                [error]="null"
                [limit]="200"
                emptyText="Sem compras de bens em stock nem saídas para centros de custo."
              />
              <p class="text-xs text-muted">
                As compras de bens em stock entram no inventário; contam no orçamento quando saem do
                armazém para o centro de custo.
              </p>
            }
          </div>
        }
      }
    </app-entity-form-page>
  `,
})
export class FinanceBudgetExecution {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly b = signal<BudgetDetail | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly versionId = signal<string | null>(null);
  protected readonly report = signal<ExecutionReport | null>(null);
  protected readonly reportLoading = signal(false);
  protected readonly reportError = signal<ApiError | null>(null);
  protected readonly rec = signal<BudgetReconciliation | null>(null);
  protected readonly recLoading = signal(false);
  protected readonly recError = signal<ApiError | null>(null);
  protected readonly exporting = signal(false);
  protected readonly tab = signal('execucao');
  protected readonly money = money;
  protected readonly neg = isNegative;
  protected readonly tone = flagTone;
  protected readonly flag = (f: string) => FLAG_LABEL[f] ?? f;
  protected readonly docType = (t: string) => DOC_TYPE[t] ?? t;
  protected readonly accountingStatus = (s: string) => ACCOUNTING_STATUS[s] ?? s;
  protected readonly versionStatus = (s: string) => VERSION_STATUS[s] ?? s;
  protected readonly tabs: TabItem[] = [
    { id: 'execucao', label: 'Execução' },
    { id: 'reconciliacao', label: 'Reconciliação' },
  ];
  protected readonly ccColumns: Column<CcRow>[] = [
    {
      key: 'cc',
      label: 'Centro de custo',
      required: true,
      value: (r) => `${r.costCenter.code} — ${r.costCenter.name}`,
    },
    { key: 'budget', label: 'Orçado', value: (r) => money(r.totals.budget) },
    { key: 'committed', label: 'Comprometido', value: (r) => money(r.totals.committed) },
    { key: 'inTransit', label: 'Em trânsito', value: (r) => money(r.totals.inTransit) },
    { key: 'actual', label: 'Realizado', value: (r) => money(r.totals.actual) },
    { key: 'available', label: 'Disponível', value: (r) => money(r.totals.available) },
    {
      key: 'variance',
      label: 'Desvio (orçado − realizado)',
      value: (r) => money(r.totals.variance),
    },
  ];
  protected readonly noCcColumns: Column<NoCcRow>[] = [
    {
      key: 'account',
      label: 'Conta',
      required: true,
      value: (r) => `${r.account.code} — ${r.account.name}`,
    },
    { key: 'budget', label: 'Orçado', value: (r) => money(r.totals.budget) },
    { key: 'actual', label: 'Realizado', value: (r) => money(r.totals.actual) },
    { key: 'available', label: 'Disponível', value: (r) => money(r.totals.available) },
  ];
  protected readonly docColumns: Column<ReconciliationDocument>[] = [
    { key: 'doc', label: 'Documento', required: true, value: (d) => d.ref ?? '' },
    { key: 'expense', label: 'Gastos', value: (d) => money(d.expensePart) },
    { key: 'stock', label: 'Stock', value: (d) => money(d.stockPart) },
    { key: 'status', label: 'Contabilização', value: (d) => d.accountingStatus },
    { key: 'ledger', label: 'No razão com o centro', value: (d) => d.ledger.withCostCenter },
    { key: 'flags', label: 'Alertas', value: (d) => d.flags.join(' ') },
  ];
  protected readonly stockColumns: Column<StockRow>[] = [
    {
      key: 'cc',
      label: 'Centro de custo',
      required: true,
      value: (r) => `${r.costCenter.code} — ${r.costCenter.name}`,
    },
    { key: 'purchased', label: 'Comprado para stock', value: (r) => money(r.purchased) },
    {
      key: 'issued',
      label: 'Saído para o centro de custo',
      value: (r) => money(r.issuedToCostCenter),
    },
  ];
  private readonly recNeeded = computed(() => this.tab() === 'reconciliacao' && !!this.b());

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.init());
    });
    effect(() => {
      if (this.recNeeded()) untracked(() => (this.rec() ? null : void this.loadReconciliation()));
    });
  }

  protected async init() {
    this.loadError.set(null);
    try {
      const x = await this.api.get<BudgetDetail>(`finance/budgets/${this.id()}`);
      this.b.set(x);
      this.breadcrumbs.setCurrent(`Execução ${x.code}`);
      this.versionId.set(x.activeVersionId ?? x.versions[0]?.id ?? null);
      this.rec.set(null);
      await this.loadReport();
      if (this.tab() === 'reconciliacao') await this.loadReconciliation();
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async pickVersion(id: string) {
    this.versionId.set(id);
    await this.loadReport();
  }

  protected async loadReport() {
    this.reportLoading.set(true);
    this.reportError.set(null);
    try {
      this.report.set(
        await this.api.get<ExecutionReport>(`finance/budgets/${this.id()}/report`, {
          versionId: this.versionId(),
        }),
      );
    } catch (e) {
      this.reportError.set(ApiError.from(e));
    } finally {
      this.reportLoading.set(false);
    }
  }

  protected async loadReconciliation() {
    this.recLoading.set(true);
    this.recError.set(null);
    try {
      this.rec.set(
        await this.api.get<BudgetReconciliation>(`finance/budgets/${this.id()}/reconciliation`),
      );
    } catch (e) {
      this.recError.set(ApiError.from(e));
    } finally {
      this.recLoading.set(false);
    }
  }

  protected async exportCsv() {
    this.exporting.set(true);
    try {
      const v = this.versionId();
      const { blob, fileName } = await this.api.download(
        `finance/budgets/${this.id()}/report/export${v ? `?versionId=${v}` : ''}`,
      );
      saveFile(blob, fileName ?? `orcamento-${this.b()?.code ?? ''}.csv`);
    } catch (e) {
      this.toasts.show(ApiError.from(e).message, 'error');
    } finally {
      this.exporting.set(false);
    }
  }

  protected back() {
    void this.router.navigate(['/financas/orcamentos', this.id()]);
  }
}
