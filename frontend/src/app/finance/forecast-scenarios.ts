import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ConfirmService } from '../ui/confirm';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { PageHeader } from '../ui/page-header';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import { saveFile } from '../ui/save-file';
import {
  type Actuals,
  CATEGORY_LABEL,
  type ForecastEntity,
  isNegative,
  pctText,
  splitRows,
  STATUS_LABEL,
} from './forecast-model';
import {
  assumptionsText,
  blankLine,
  type CashForecastVersion,
  type Comparison,
  type Scenario,
  type ScenarioForecast,
  type ScenarioLine,
  SOURCES,
} from './forecast-scenarios-model';

interface Draft {
  code: string;
  name: string;
  receivableDelayDays: number;
  collectionRate: string;
  excluded: Record<string, boolean>;
  notes: string;
  lines: ScenarioLine[];
}

/**
 * Cenários da previsão de tesouraria e versões publicadas (11.10b). Um cenário aplica pressupostos (atraso e
 * percentagem de cobrança dos recebimentos de clientes, fontes excluídas) e linhas manuais por cima da previsão base,
 * sem mexer em nada real. Publicar grava uma versão fixa (sem aprovação de outra pessoa, P5a). A comparação mostra o
 * saldo real de cada coluna à parte dos saldos previstos.
 */
@Component({
  selector: 'app-finance-forecast-scenarios',
  imports: [
    FormsModule,
    RouterLink,
    PageHeader,
    DataTable,
    CellDef,
    Modal,
    ErrorAlert,
    FormField,
    FieldControl,
    Skeleton,
    ErrorState,
    EmptyState,
  ],
  template: `
    <app-page-header
      title="Cenários e versões da previsão"
      subtitle="Pressupostos e linhas manuais por cima da previsão base, versões publicadas fixas e comparação. Não mexe em nada real."
    >
      <a routerLink="/financas/previsao" class="btn-secondary">Previsão base</a>
    </app-page-header>
    <section class="card mb-3 flex flex-wrap items-end gap-3" aria-label="Entidade">
      <label class="flex flex-col gap-1 text-sm" for="fs-le">
        Entidade
        <select
          id="fs-le"
          class="input w-auto"
          data-testid="fs-le"
          [ngModel]="le()"
          (ngModelChange)="pick($event)"
        >
          <option value="">—</option>
          @for (e of entities(); track e.id) {
            <option [value]="e.id">{{ e.code }} — {{ e.name }}</option>
          }
        </select>
      </label>
      <span class="flex-1"></span>
      @if (entity()?.canManage) {
        <button type="button" class="btn-secondary" data-testid="fs-new" (click)="openNew()">
          Novo cenário
        </button>
      }
      @if (entity()?.canPublish) {
        <button
          type="button"
          class="btn-primary"
          data-testid="fs-publish-base"
          [disabled]="act.busy()"
          (click)="publish(null)"
        >
          Publicar a base
        </button>
      }
    </section>
    <app-error-alert [error]="act.error()" [showDetails]="true" />

    @if (loading()) {
      <app-skeleton />
    } @else if (error()) {
      <app-error-state [error]="error()" (retry)="load()" />
    } @else if (!le()) {
      <app-empty-state
        title="Escolha a entidade"
        description="Os cenários e as versões são de uma entidade, na sua moeda funcional."
      />
    } @else {
      <section class="card mb-3 space-y-2" aria-labelledby="fs-sc-title">
        <h2 id="fs-sc-title" class="font-semibold">Cenários</h2>
        <app-data-table
          label="Cenários"
          tableId="finance-forecast-scenarios"
          [columns]="scenarioColumns"
          [rows]="scenarios()"
          [total]="scenarios().length"
          [limit]="100"
          emptyText="Sem cenários. A previsão base continua disponível."
        >
          <ng-template appCell="name" let-row>
            <span class="font-medium">{{ row.code }}</span> — {{ row.name }}
            @if (row.status === 'ARCHIVED') {
              <span class="badge bg-surface-2 text-muted">Arquivado</span>
            }
          </ng-template>
          <ng-template appCell="actions" let-row>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="link"
                [attr.data-testid]="'fs-eval-' + row.code"
                (click)="evaluate(row)"
              >
                Ver previsão
              </button>
              @if (row.can.manage) {
                <button
                  type="button"
                  class="link"
                  [attr.data-testid]="'fs-edit-' + row.code"
                  (click)="openEdit(row)"
                >
                  Editar
                </button>
                <button type="button" class="link" (click)="archive(row)">Arquivar</button>
              }
              @if (row.can.publish && row.status === 'ACTIVE') {
                <button
                  type="button"
                  class="link"
                  [attr.data-testid]="'fs-publish-' + row.code"
                  (click)="publish(row)"
                >
                  Publicar
                </button>
              }
            </div>
          </ng-template>
        </app-data-table>
      </section>

      @if (evalLoading()) {
        <app-skeleton />
      } @else if (evalError()) {
        <app-error-state [error]="evalError()" (retry)="reevaluate()" />
      } @else if (ev(); as x) {
        <section class="card mb-3 space-y-3" aria-labelledby="fs-ev-title" data-testid="fs-eval">
          <h2 id="fs-ev-title" class="font-semibold">
            Previsão do cenário {{ x.scenario?.code }} (calculada agora)
          </h2>
          <div class="flex flex-wrap items-center gap-2">
            <p class="flex-1 text-sm text-muted">{{ assumptions(x.assumptions) }}</p>
            <button
              type="button"
              class="btn-secondary"
              data-testid="fs-export-scenario"
              [disabled]="exporting()"
              (click)="download('SCENARIO', x.scenario!.id)"
            >
              Exportar CSV
            </button>
          </div>
          <div data-testid="fs-ev-alerts">
            @if (x.alerts.length) {
              <ul class="space-y-1 text-sm">
                @for (a of x.alerts; track a.key) {
                  <li [attr.data-testid]="'fs-ev-alert-' + a.key">
                    <span
                      class="badge"
                      [class.bg-danger-soft]="a.negative"
                      [class.text-danger-text]="a.negative"
                      [class.bg-warning-soft]="!a.negative"
                      [class.text-warning-text]="!a.negative"
                    >
                      {{ a.negative ? 'Negativo' : 'Abaixo do mínimo' }}
                    </span>
                    {{ a.label }}: saldo previsto {{ money(a.closing) }}, faltam
                    {{ money(a.shortfall) }}
                  </li>
                }
              </ul>
            } @else {
              <p class="text-sm">
                Nenhum período abaixo do mínimo{{
                  x.minimumBalance !== null ? ' (' + money(x.minimumBalance) + ')' : ''
                }}
                nem negativo.
              </p>
            }
          </div>
          <dl class="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt class="text-muted">Saldo real em {{ x.asOf }}</dt>
              <dd class="font-semibold tabular-nums" data-testid="fs-ev-opening">
                {{ money(x.opening.total, x.legalEntity.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Saldo previsto mais baixo</dt>
              <dd
                class="font-semibold tabular-nums"
                [class.text-danger-text]="neg(x.lowest?.closing)"
                data-testid="fs-ev-lowest"
              >
                {{
                  x.lowest ? money(x.lowest.closing) + ' · ' + periodLabel(x, x.lowest.key) : '—'
                }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Não cobrado (percentagem de cobrança)</dt>
              <dd class="tabular-nums" data-testid="fs-ev-uncollected">
                {{ money(x.adjustments.uncollected) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Depois do horizonte ({{ x.horizonEnd }})</dt>
              <dd class="tabular-nums" data-testid="fs-ev-beyond">
                {{ x.adjustments.beyondHorizon.count }} · entradas
                {{ money(x.adjustments.beyondHorizon.inflow) }} · saídas
                {{ money(x.adjustments.beyondHorizon.outflow) }}
              </dd>
            </div>
          </dl>
          @if (x.adjustments.excludedBySource.count) {
            <p class="text-sm text-muted">
              Fontes excluídas: {{ x.adjustments.excludedBySource.count }} movimento(s), entradas
              {{ money(x.adjustments.excludedBySource.inflow) }}, saídas
              {{ money(x.adjustments.excludedBySource.outflow) }}.
            </p>
          }
          <div class="overflow-x-auto">
            <table class="min-w-full text-sm">
              <caption class="sr-only">
                Previsão do cenário por categoria e período
              </caption>
              <thead>
                <tr class="text-left text-muted">
                  <th scope="col" class="min-w-56 p-1">Categoria</th>
                  @for (p of x.periods; track p.key) {
                    <th scope="col" class="min-w-28 p-1 text-right whitespace-nowrap">
                      {{ p.label }}
                    </th>
                  }
                  <th scope="col" class="min-w-28 p-1 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                <tr class="border-t border-border font-medium">
                  <th scope="row" class="p-1 text-left">Saldo inicial</th>
                  @for (s of x.summary; track s.key) {
                    <td class="p-1 text-right whitespace-nowrap tabular-nums">
                      {{ money(s.opening) }}
                    </td>
                  }
                  <td></td>
                </tr>
                @for (r of evRows(); track r.category) {
                  <tr>
                    <th scope="row" class="p-1 text-left font-normal">
                      {{ r.direction === 'IN' ? '+' : '−' }} {{ label(r.category) }}
                    </th>
                    @for (a of r.amounts; track $index) {
                      <td class="p-1 text-right whitespace-nowrap tabular-nums">
                        {{ a === '0.00' ? '' : money(a) }}
                      </td>
                    }
                    <td
                      class="p-1 text-right font-medium whitespace-nowrap tabular-nums"
                      [attr.data-testid]="'fs-ev-total-' + r.category"
                    >
                      {{ money(r.total) }}
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td class="p-1 text-muted" [attr.colspan]="x.periods.length + 2">
                      Sem entradas nem saídas previstas.
                    </td>
                  </tr>
                }
                <tr class="border-t border-border font-semibold">
                  <th scope="row" class="p-1 text-left">Saldo final previsto</th>
                  @for (s of x.summary; track s.key) {
                    <td
                      class="p-1 text-right whitespace-nowrap tabular-nums"
                      [class.text-danger-text]="neg(s.closing)"
                    >
                      {{ money(s.closing) }}
                    </td>
                  }
                  <td></td>
                </tr>
              </tbody>
            </table>
          </div>
          @if (x.excluded.missingRate.length) {
            <p class="text-sm font-medium text-warning-text">
              Sem taxa de câmbio até hoje (não entram nos totais):
            </p>
            <ul class="list-disc pl-5 text-sm" data-testid="fs-ev-missing-rate">
              @for (m of x.excluded.missingRate; track $index) {
                <li>
                  {{ m.kind === 'OPENING' ? 'Saldo de ' + m.ref : label(m.kind) + ' · ' + m.ref }}:
                  {{ money(m.amount, m.currency) }}{{ m.date ? ' em ' + m.date : '' }}
                </li>
              }
            </ul>
          }
        </section>
      }

      <section class="card mb-3 space-y-2" aria-labelledby="fs-v-title">
        <h2 id="fs-v-title" class="font-semibold">Versões publicadas (fixas)</h2>
        <app-data-table
          label="Versões publicadas"
          tableId="finance-cash-forecasts"
          [columns]="versionColumns"
          [rows]="versions()"
          [total]="versions().length"
          [limit]="200"
          emptyText="Ainda não há versões publicadas."
        >
          <ng-template appCell="vactions" let-row>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="link"
                [attr.data-testid]="'fs-actuals-' + row.number + '-' + (row.scenarioCode ?? 'BASE')"
                (click)="openActuals(row)"
              >
                Previsto vs real
              </button>
              <button
                type="button"
                class="link"
                [attr.data-testid]="
                  'fs-export-v-' + row.number + '-' + (row.scenarioCode ?? 'BASE')
                "
                (click)="download('VERSION', row.id)"
              >
                CSV
              </button>
            </div>
          </ng-template>
          <ng-template appCell="pick" let-row>
            <label class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                [attr.data-testid]="'fs-cmp-v-' + row.number + '-' + (row.scenarioCode ?? 'BASE')"
                [(ngModel)]="pickedVersions[row.id]"
                [name]="'v-' + row.id"
              />
              <span class="sr-only">Comparar {{ row.label }}</span>
            </label>
          </ng-template>
        </app-data-table>
      </section>

      @if (actLoading()) {
        <app-skeleton />
      } @else if (actError()) {
        <app-error-state [error]="actError()" (retry)="reloadActuals()" />
      } @else if (act2(); as a) {
        <section
          class="card mb-3 space-y-3"
          aria-labelledby="fs-act-title"
          data-testid="fs-actuals"
        >
          <div class="flex flex-wrap items-center gap-2">
            <h2 id="fs-act-title" class="flex-1 font-semibold">
              Previsto vs real · {{ a.version.label }}
            </h2>
            <button
              type="button"
              class="btn-secondary"
              data-testid="fs-export-actuals"
              [disabled]="exporting()"
              (click)="download('ACTUALS', a.version.id)"
            >
              Exportar CSV
            </button>
          </div>
          <p class="text-sm text-muted">
            Real: movimentos confirmados na tesouraria depois da publicação ({{
              a.version.publishedAt.slice(0, 10)
            }}), pela data-valor. Saldo real na publicação: {{ money(a.version.opening) }}.
            Transferências entre contas da entidade não são entradas nem saídas.
          </p>
          <div class="overflow-x-auto">
            <table class="min-w-full text-sm">
              <caption class="sr-only">
                Previsto, real e desvio por período
              </caption>
              <thead>
                <tr class="text-left text-muted">
                  <th scope="col" class="p-1">Período</th>
                  <th scope="col" class="p-1">Estado</th>
                  <th scope="col" class="p-1">Medida</th>
                  <th scope="col" class="p-1 text-right">Previsto</th>
                  <th scope="col" class="p-1 text-right">Real</th>
                  <th scope="col" class="p-1 text-right">Desvio</th>
                  <th scope="col" class="p-1 text-right">Desvio %</th>
                  <th scope="col" class="p-1 text-right">Dos quais câmbio</th>
                </tr>
              </thead>
              <tbody>
                @for (r of a.rows; track r.key) {
                  @for (m of measures; track m.key; let first = $first) {
                    <tr [class.border-t]="first" class="border-border">
                      <th scope="row" class="p-1 text-left font-normal whitespace-nowrap">
                        {{ first ? r.label : '' }}
                      </th>
                      <td class="p-1">
                        @if (first) {
                          <span
                            class="badge bg-surface-2 text-muted"
                            [attr.data-testid]="'fs-act-status-' + r.key"
                            >{{ statusLabel[r.status] }}</span
                          >
                        }
                      </td>
                      <td class="p-1">{{ m.label }}</td>
                      <td class="p-1 text-right tabular-nums">
                        {{ money(val(r.forecast, m.key)) }}
                      </td>
                      <td
                        class="p-1 text-right tabular-nums"
                        [attr.data-testid]="'fs-act-real-' + r.key + '-' + m.key"
                      >
                        {{ r.actual ? money(val(r.actual, m.key)) : '—' }}
                      </td>
                      <td
                        class="p-1 text-right tabular-nums"
                        [class.text-danger-text]="neg(r.deviation ? val(r.deviation, m.key) : null)"
                      >
                        {{ r.deviation ? money(val(r.deviation, m.key)) : '—' }}
                      </td>
                      <td
                        class="p-1 text-right tabular-nums"
                        [attr.data-testid]="'fs-act-pct-' + r.key + '-' + m.key"
                      >
                        {{ r.deviation ? pct(val(r.deviation, m.key + 'Pct')) : '—' }}
                      </td>
                      <td class="p-1 text-right tabular-nums">
                        @if (m.key === 'net' && r.deviation) {
                          {{ r.deviation.exchange === null ? 'n/d' : money(r.deviation.exchange) }}
                        }
                      </td>
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>
          <p class="text-sm" data-testid="fs-act-transfers">
            Transferências internas: {{ a.transfers.count }} (efeito líquido
            {{ money(a.transfers.netEffect) }}).
            @if (a.openings.count) {
              Saldos de abertura de contas novas: {{ money(a.openings.amount) }} (à parte).
            }
            @if (a.backdated) {
              {{ a.backdated }} movimento(s) com data-valor anterior à publicação, contados no 1.º
              período.
            }
          </p>
          @if (a.missingRate.length) {
            <p class="text-sm font-medium text-warning-text">
              Sem taxa até à data-valor (fora do real):
            </p>
            <ul class="list-disc pl-5 text-sm">
              @for (m of a.missingRate; track $index) {
                <li>{{ m.account }}: {{ money(m.amount, m.currency) }} em {{ m.date }}</li>
              }
            </ul>
          }
        </section>
      }

      <section class="card mb-3 space-y-3" aria-labelledby="fs-cmp-title">
        <h2 id="fs-cmp-title" class="font-semibold">Comparar</h2>
        <p class="text-sm text-muted">
          A base e os cenários são calculados agora; as versões mostram o que foi publicado. O saldo
          real de cada coluna é o da sua data; os saldos por período são previstos.
        </p>
        <fieldset class="flex flex-wrap gap-3 text-sm">
          <legend class="sr-only">Cenários a comparar</legend>
          @for (s of activeScenarios(); track s.id) {
            <label class="flex items-center gap-1">
              <input
                type="checkbox"
                [attr.data-testid]="'fs-cmp-s-' + s.code"
                [(ngModel)]="pickedScenarios[s.id]"
                [name]="'s-' + s.id"
              />
              {{ s.code }}
            </label>
          }
        </fieldset>
        <button
          type="button"
          class="btn-secondary"
          data-testid="fs-compare"
          [disabled]="cmpLoading()"
          (click)="compare()"
        >
          Comparar com a base
        </button>
        @if (cmpLoading()) {
          <app-skeleton />
        } @else if (cmpError()) {
          <app-error-state [error]="cmpError()" (retry)="compare()" />
        } @else if (cmp(); as c) {
          <div class="overflow-x-auto" data-testid="fs-cmp">
            <table class="min-w-full text-sm">
              <caption class="sr-only">
                Comparação de previsões
              </caption>
              <thead>
                <tr class="text-left text-muted">
                  <th scope="col" class="min-w-40 p-1">Período</th>
                  @for (col of c.columns; track $index) {
                    <th scope="col" class="min-w-36 p-1 text-right">{{ col.label }}</th>
                  }
                </tr>
              </thead>
              <tbody>
                <tr class="border-t border-border font-medium">
                  <th scope="row" class="p-1 text-left">Saldo real (data)</th>
                  @for (col of c.columns; track $index) {
                    <td class="p-1 text-right whitespace-nowrap tabular-nums">
                      <span [attr.data-testid]="'fs-cmp-opening-' + $index">{{
                        money(col.opening)
                      }}</span>
                      <span class="block text-xs text-muted">{{ col.asOf }}</span>
                    </td>
                  }
                </tr>
                <tr>
                  <th scope="row" class="p-1 text-left font-normal">Entradas previstas</th>
                  @for (col of c.columns; track $index) {
                    <td
                      class="p-1 text-right tabular-nums"
                      [attr.data-testid]="'fs-cmp-inflow-' + $index"
                    >
                      {{ money(col.inflow) }}
                    </td>
                  }
                </tr>
                <tr>
                  <th scope="row" class="p-1 text-left font-normal">Saídas previstas</th>
                  @for (col of c.columns; track $index) {
                    <td class="p-1 text-right tabular-nums">{{ money(col.outflow) }}</td>
                  }
                </tr>
                <tr class="border-b border-border">
                  <th scope="row" class="p-1 text-left font-normal">Saldo previsto mais baixo</th>
                  @for (col of c.columns; track $index) {
                    <td
                      class="p-1 text-right tabular-nums"
                      [class.text-danger-text]="neg(col.lowest?.closing)"
                    >
                      {{ col.lowest ? money(col.lowest.closing) : '—' }}
                    </td>
                  }
                </tr>
                @for (p of c.periods; track p.key; let i = $index) {
                  <tr>
                    <th scope="row" class="p-1 text-left font-normal whitespace-nowrap">
                      Saldo final previsto · {{ p.label }}
                    </th>
                    @for (col of c.columns; track $index) {
                      <td
                        class="p-1 text-right whitespace-nowrap tabular-nums"
                        [class.text-danger-text]="neg(col.closing[i])"
                      >
                        {{ col.closing[i] === null ? '—' : money(col.closing[i]!) }}
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
            <p class="mt-1 text-xs text-muted">
              "—": a versão foi publicada noutra data e não tem esse período.
            </p>
          </div>
        }
      </section>
    }

    <app-modal
      [title]="editing ? 'Editar cenário ' + editing.code : 'Novo cenário'"
      [open]="formOpen()"
      (closed)="formOpen.set(false)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <div class="space-y-3">
        <div class="grid gap-3 sm:grid-cols-3">
          <app-field label="Código" [required]="true" [error]="act.field('code')">
            <input
              appControl
              class="input"
              name="code"
              data-testid="fs-code"
              [(ngModel)]="d.code"
              [disabled]="!!editing"
            />
          </app-field>
          <div class="sm:col-span-2">
            <app-field label="Nome" [required]="true" [error]="act.field('name')">
              <input
                appControl
                class="input"
                name="name"
                data-testid="fs-name"
                [(ngModel)]="d.name"
              />
            </app-field>
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <app-field
            label="Atraso nos recebimentos de clientes (dias)"
            [error]="act.field('receivableDelayDays')"
          >
            <input
              appControl
              type="number"
              min="0"
              max="365"
              step="1"
              class="input"
              name="delay"
              data-testid="fs-delay"
              [(ngModel)]="d.receivableDelayDays"
            />
          </app-field>
          <app-field
            label="Cobrança esperada dos clientes (%)"
            [error]="act.field('collectionRate')"
          >
            <input
              appControl
              inputmode="decimal"
              class="input"
              name="rate"
              data-testid="fs-rate"
              [(ngModel)]="d.collectionRate"
            />
          </app-field>
        </div>
        <p class="text-xs text-muted">
          O atraso e a percentagem só se aplicam aos recebimentos de clientes (títulos, encomendas e
          recorrência), nunca aos pagamentos nem às linhas manuais. O que passar o horizonte fica
          contado à parte.
        </p>
        <fieldset class="space-y-1 text-sm">
          <legend class="font-medium">Fontes excluídas</legend>
          @for (s of sources; track s.key) {
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                [name]="'src-' + s.key"
                [attr.data-testid]="'fs-src-' + s.key"
                [(ngModel)]="d.excluded[s.key]"
              />
              {{ s.label }}
            </label>
          }
        </fieldset>
        <fieldset class="space-y-2">
          <legend class="text-sm font-medium">Linhas manuais</legend>
          @for (l of d.lines; track $index; let i = $index) {
            <div class="grid gap-2 rounded border border-border p-2 sm:grid-cols-6">
              <app-field label="Data" [error]="act.field('lines.' + i + '.date')">
                <input
                  appControl
                  type="date"
                  class="input"
                  [name]="'ld' + i"
                  [(ngModel)]="l.date"
                />
              </app-field>
              <app-field label="Sentido" [error]="act.field('lines.' + i + '.direction')">
                <select appControl class="input" [name]="'lr' + i" [(ngModel)]="l.direction">
                  <option value="IN">Entrada</option>
                  <option value="OUT">Saída</option>
                </select>
              </app-field>
              <app-field label="Moeda" [error]="act.field('lines.' + i + '.currency')">
                <input
                  appControl
                  class="input uppercase"
                  maxlength="3"
                  [name]="'lc' + i"
                  [attr.data-testid]="'fs-line-currency-' + i"
                  [(ngModel)]="l.currency"
                />
              </app-field>
              <app-field label="Valor" [error]="act.field('lines.' + i + '.amount')">
                <input
                  appControl
                  inputmode="decimal"
                  class="input"
                  [name]="'la' + i"
                  [attr.data-testid]="'fs-line-amount-' + i"
                  [(ngModel)]="l.amount"
                />
              </app-field>
              <div class="sm:col-span-2">
                <app-field label="Descrição" [error]="act.field('lines.' + i + '.description')">
                  <input
                    appControl
                    class="input"
                    [name]="'lx' + i"
                    [attr.data-testid]="'fs-line-desc-' + i"
                    [(ngModel)]="l.description"
                  />
                </app-field>
              </div>
              <button
                type="button"
                class="link text-sm sm:col-span-6 sm:justify-self-end"
                (click)="d.lines.splice(i, 1)"
              >
                Remover linha
              </button>
            </div>
          }
          <button type="button" class="btn-secondary" data-testid="fs-add-line" (click)="addLine()">
            Acrescentar linha
          </button>
        </fieldset>
        <app-field label="Notas" [error]="act.field('notes')">
          <textarea appControl class="input min-h-16" name="notes" [(ngModel)]="d.notes"></textarea>
        </app-field>
      </div>
      <div footer class="flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="formOpen.set(false)">Cancelar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="fs-save"
          [disabled]="act.busy()"
          (click)="save()"
        >
          Guardar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceForecastScenarios {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly entities = signal<ForecastEntity[]>([]);
  protected readonly le = signal('');
  protected readonly entity = computed(() => this.entities().find((e) => e.id === this.le()));
  protected readonly scenarios = signal<Scenario[]>([]);
  protected readonly activeScenarios = computed(() =>
    this.scenarios().filter((s) => s.status === 'ACTIVE'),
  );
  protected readonly versions = signal<CashForecastVersion[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly ev = signal<ScenarioForecast | null>(null);
  protected readonly evLoading = signal(false);
  protected readonly evalLoading = this.evLoading;
  protected readonly evalError = signal<ApiError | null>(null);
  protected readonly evRows = computed(() => {
    const x = this.ev();
    if (!x) return [];
    const r = splitRows(x.rows);
    return [...r.inflows, ...r.outflows];
  });
  protected readonly cmp = signal<Comparison | null>(null);
  protected readonly cmpLoading = signal(false);
  protected readonly cmpError = signal<ApiError | null>(null);
  protected readonly formOpen = signal(false);
  protected readonly act2 = signal<Actuals | null>(null);
  protected readonly actLoading = signal(false);
  protected readonly actError = signal<ApiError | null>(null);
  protected readonly exporting = signal(false);
  protected readonly statusLabel = STATUS_LABEL;
  protected readonly pct = pctText;
  protected readonly measures = [
    { key: 'inflow', label: 'Entradas' },
    { key: 'outflow', label: 'Saídas' },
    { key: 'net', label: 'Líquido' },
    { key: 'closing', label: 'Saldo final' },
  ];
  protected readonly val = (o: object, k: string) =>
    (o as Record<string, string | null>)[k] ?? null;
  private lastActuals: CashForecastVersion | null = null;
  protected readonly act = new Action();
  protected readonly sources = SOURCES;
  protected readonly money = money;
  protected readonly neg = isNegative;
  protected readonly assumptions = assumptionsText;
  protected readonly label = (c: string) => CATEGORY_LABEL[c] ?? c;
  protected editing: Scenario | null = null;
  protected d: Draft = this.blank();
  protected pickedScenarios: Record<string, boolean> = {};
  protected pickedVersions: Record<string, boolean> = {};
  private lastEval: Scenario | null = null;

  protected readonly scenarioColumns: Column<Scenario>[] = [
    { key: 'name', label: 'Cenário', required: true, value: (s) => `${s.code} ${s.name}` },
    { key: 'assumptions', label: 'Pressupostos', value: (s) => assumptionsText(s) },
    { key: 'actions', label: 'Acções', required: true, value: () => '' },
  ];
  protected readonly versionColumns: Column<CashForecastVersion>[] = [
    { key: 'pick', label: 'Comparar', value: () => '' },
    { key: 'vactions', label: 'Acções', required: true, value: () => '' },
    { key: 'label', label: 'Versão', required: true, value: (v) => v.label },
    { key: 'opening', label: 'Saldo real', value: (v) => money(v.opening, v.currency) },
    {
      key: 'lowest',
      label: 'Saldo previsto mais baixo',
      value: (v) => (v.lowestClosing === null ? '—' : money(v.lowestClosing)),
    },
    {
      key: 'published',
      label: 'Publicada',
      value: (v) => `${v.publishedBy ?? '—'} · ${new Date(v.publishedAt).toLocaleString('pt-PT')}`,
    },
  ];

  constructor() {
    void this.init();
  }

  private blank(): Draft {
    return {
      code: '',
      name: '',
      receivableDelayDays: 0,
      collectionRate: '100',
      excluded: {},
      notes: '',
      lines: [],
    };
  }

  private async init() {
    try {
      const list = await this.api.get<ForecastEntity[]>('finance/forecast/entities');
      this.entities.set(list);
      if (list.length === 1) await this.pick(list[0].id);
    } catch (e) {
      this.error.set(ApiError.from(e));
    }
  }

  protected periodLabel(x: ScenarioForecast, key: string) {
    return x.periods.find((p) => p.key === key)?.label ?? key;
  }

  protected async pick(id: string) {
    this.le.set(id);
    this.ev.set(null);
    this.cmp.set(null);
    this.act2.set(null);
    this.pickedScenarios = {};
    this.pickedVersions = {};
    await this.load();
  }

  protected async load() {
    this.error.set(null);
    if (!this.le()) return;
    this.loading.set(true);
    try {
      const [s, v] = await Promise.all([
        this.api.get<Scenario[]>('finance/forecast/scenarios', { legalEntityId: this.le() }),
        this.api.get<CashForecastVersion[]>('finance/forecast/versions', {
          legalEntityId: this.le(),
        }),
      ]);
      this.scenarios.set(s);
      this.versions.set(v);
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async evaluate(s: Scenario) {
    this.lastEval = s;
    this.evalError.set(null);
    this.ev.set(null);
    this.evLoading.set(true);
    try {
      this.ev.set(
        await this.api.get<ScenarioForecast>(`finance/forecast/scenarios/${s.id}/evaluate`),
      );
    } catch (e) {
      this.evalError.set(ApiError.from(e));
    } finally {
      this.evLoading.set(false);
    }
  }
  protected async reevaluate() {
    if (this.lastEval) await this.evaluate(this.lastEval);
  }

  protected openNew() {
    this.editing = null;
    this.d = this.blank();
    this.act.error.set(null);
    this.formOpen.set(true);
  }

  protected async openEdit(s: Scenario) {
    this.act.error.set(null);
    const full = await this.act.run(() =>
      this.api.get<Scenario>(`finance/forecast/scenarios/${s.id}`),
    );
    if (!full) return;
    this.editing = full;
    this.d = {
      code: full.code,
      name: full.name,
      receivableDelayDays: full.receivableDelayDays,
      collectionRate: full.collectionRate.replace(/\.?0+$/, ''),
      excluded: Object.fromEntries(full.excludedSources.map((k) => [k, true])),
      notes: full.notes ?? '',
      lines: (full.lines ?? []).map((l) => ({ ...l })),
    };
    this.formOpen.set(true);
  }

  protected addLine() {
    this.d.lines.push(
      blankLine(this.entity()?.currency ?? 'AOA', new Date().toISOString().slice(0, 10)),
    );
  }

  protected async save() {
    const body = {
      legalEntityId: this.le(),
      code: this.d.code,
      name: this.d.name,
      receivableDelayDays: Number(this.d.receivableDelayDays),
      collectionRate: String(this.d.collectionRate ?? ''),
      excludedSources: Object.entries(this.d.excluded)
        .filter(([, v]) => v)
        .map(([k]) => k),
      notes: this.d.notes,
      lines: this.d.lines.map((l) => ({
        date: l.date,
        direction: l.direction,
        currency: (l.currency ?? '').toUpperCase(),
        amount: l.amount,
        description: l.description,
      })),
    };
    const editing = this.editing;
    const r = await this.act.run(async () => {
      if (editing)
        return this.api.put<Scenario>(`finance/forecast/scenarios/${editing.id}`, {
          ...body,
          expectedVersion: editing.version,
        });
      const created = await this.api.post<Scenario>('finance/forecast/scenarios', body);
      if (!body.lines.length) return created;
      return this.api.put<Scenario>(`finance/forecast/scenarios/${created.id}`, {
        ...body,
        expectedVersion: created.version,
      });
    });
    if (!r) return;
    this.formOpen.set(false);
    this.toasts.show('Cenário guardado.');
    await this.load();
    if (this.lastEval?.id === r.id) await this.evaluate(r);
  }

  protected async archive(s: Scenario) {
    const ok = await this.confirm.ask({
      title: 'Arquivar o cenário',
      message: `O cenário ${s.code} deixa de se alterar e de se publicar. As versões já publicadas ficam.`,
      confirmLabel: 'Arquivar',
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post(`finance/forecast/scenarios/${s.id}/archive`, { expectedVersion: s.version }),
    );
    if (r) {
      this.toasts.show('Cenário arquivado.');
      await this.load();
    }
  }

  protected async publish(s: Scenario | null) {
    const ok = await this.confirm.ask({
      title: s ? `Publicar o cenário ${s.code}` : 'Publicar a previsão base',
      message:
        'Grava uma versão fixa com o saldo real de hoje, os fluxos por período, os pressupostos e as taxas. ' +
        'O que mudar depois não a altera.',
      confirmLabel: 'Publicar',
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post<CashForecastVersion>('finance/forecast/versions', {
        legalEntityId: this.le(),
        scenarioId: s?.id ?? null,
      }),
    );
    if (r) {
      this.toasts.show(`Versão ${r.label} publicada.`);
      await this.load();
    }
  }

  protected async compare() {
    this.cmpError.set(null);
    this.cmpLoading.set(true);
    try {
      const pick = (m: Record<string, boolean>) =>
        Object.entries(m)
          .filter(([, v]) => v)
          .map(([k]) => k)
          .slice(0, 5)
          .join(',');
      this.cmp.set(
        await this.api.get<Comparison>('finance/forecast/compare', {
          legalEntityId: this.le(),
          scenarioIds: pick(this.pickedScenarios),
          versionIds: pick(this.pickedVersions),
        }),
      );
    } catch (e) {
      this.cmpError.set(ApiError.from(e));
    } finally {
      this.cmpLoading.set(false);
    }
  }

  protected async openActuals(v: CashForecastVersion) {
    this.lastActuals = v;
    await this.reloadActuals();
  }
  protected async reloadActuals() {
    const v = this.lastActuals;
    if (!v) return;
    this.actError.set(null);
    this.act2.set(null);
    this.actLoading.set(true);
    try {
      this.act2.set(await this.api.get<Actuals>(`finance/forecast/versions/${v.id}/actuals`));
    } catch (e) {
      this.actError.set(ApiError.from(e));
    } finally {
      this.actLoading.set(false);
    }
  }

  protected async download(source: 'SCENARIO' | 'VERSION' | 'ACTUALS', id: string) {
    this.exporting.set(true);
    try {
      const { blob, fileName } = await this.api.download(
        `finance/forecast/export?legalEntityId=${this.le()}&source=${source}&id=${id}`,
      );
      saveFile(blob, fileName ?? 'previsao.csv');
    } catch (e) {
      this.toasts.show(ApiError.from(e).message, 'error');
    } finally {
      this.exporting.set(false);
    }
  }
}
