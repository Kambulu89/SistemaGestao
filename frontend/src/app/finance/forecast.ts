import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { saveFile } from '../ui/save-file';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { PageHeader } from '../ui/page-header';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  CATEGORY_LABEL,
  type Forecast,
  type ForecastEntity,
  type ForecastItem,
  type ForecastSettings,
  isNegative,
  LEVEL_LABEL,
  splitRows,
} from './forecast-model';

/**
 * Previsão de tesouraria — base (11.10a): parte do saldo real de hoje e soma as entradas e saídas previstas por
 * semana (13) e por mês até ao fim do exercício seguinte, sem dupla contagem; só leitura. Cada célula abre o detalhe
 * até ao documento (moeda e valor originais, taxa e data da taxa).
 */
@Component({
  selector: 'app-finance-forecast',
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
      title="Previsão de tesouraria"
      subtitle="Saldo real de hoje mais as entradas e saídas previstas (decididas, títulos, documentos por facturar, recorrência e orçamento). Não mexe em nada."
    />
    <section class="card mb-3 flex flex-wrap items-end gap-3" aria-label="Entidade">
      <label class="flex flex-col gap-1 text-sm" for="fc-le">
        Entidade
        <select
          id="fc-le"
          class="input w-auto"
          data-testid="fc-le"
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
      @if (f()) {
        <button
          type="button"
          class="btn-secondary"
          data-testid="fc-export"
          [disabled]="exporting()"
          (click)="exportCsv()"
        >
          Exportar CSV
        </button>
      }
      <a routerLink="/financas/previsao/cenarios" class="btn-secondary" data-testid="fc-scenarios">
        Cenários e versões
      </a>
      @if (f()?.canManage) {
        <button
          type="button"
          class="btn-secondary"
          data-testid="fc-settings"
          (click)="openSettings()"
        >
          Saldo mínimo e contas
        </button>
      }
    </section>

    @if (loading()) {
      <app-skeleton />
    } @else if (error()) {
      <app-error-state [error]="error()" (retry)="load()" />
    } @else if (!le()) {
      <app-empty-state
        title="Escolha a entidade"
        description="A previsão é calculada por entidade, na sua moeda funcional."
      />
    } @else if (f(); as x) {
      <section class="card mb-3" aria-label="Resumo" data-testid="fc-summary">
        <dl class="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt class="text-muted">Saldo real em {{ x.asOf }}</dt>
            <dd class="font-semibold tabular-nums" data-testid="fc-opening">
              {{ money(x.opening.total, x.legalEntity.currency) }}
            </dd>
          </div>
          <div>
            <dt class="text-muted">Saldo previsto mais baixo</dt>
            <dd
              class="font-semibold tabular-nums"
              [class.text-danger-text]="neg(x.lowest?.closing)"
              data-testid="fc-lowest"
            >
              {{ x.lowest ? money(x.lowest.closing) + ' · ' + periodLabel(x.lowest.key) : '—' }}
            </dd>
          </div>
          <div>
            <dt class="text-muted">Vencido a receber (em S1 ou na promessa)</dt>
            <dd class="tabular-nums" data-testid="fc-overdue-in">{{ money(x.overdue.inflow) }}</dd>
          </div>
          <div>
            <dt class="text-muted">Vencido a pagar (em S1)</dt>
            <dd class="tabular-nums">{{ money(x.overdue.outflow) }}</dd>
          </div>
        </dl>
        <p class="mt-2 text-xs text-muted">
          Horizonte até {{ x.horizonEnd }}. Documentos com imposto; recorrência e orçamento líquidos
          (o imposto só se conhece na emissão). Moeda estrangeira à taxa mais recente até hoje.
          @if (x.excludedAccounts) {
            {{ x.excludedAccounts }} conta(s) do orçamento marcada(s) sem efeito em caixa.
          }
        </p>
      </section>

      <section
        class="card mb-3 space-y-2"
        aria-labelledby="fc-alerts-title"
        data-testid="fc-alerts"
      >
        <h2 id="fc-alerts-title" class="font-semibold">Alertas de saldo</h2>
        <p class="text-sm text-muted">
          @if (x.minimumBalance !== null) {
            Saldo mínimo da entidade: {{ money(x.minimumBalance) }}.
          } @else {
            Sem saldo mínimo definido: só os saldos negativos alertam.
          }
        </p>
        @if (x.alerts.length) {
          <ul class="space-y-1 text-sm" data-testid="fc-alert-list">
            @for (a of x.alerts; track a.key) {
              <li class="flex flex-wrap gap-2" [attr.data-testid]="'fc-alert-' + a.key">
                <span
                  class="badge"
                  [class.bg-danger-soft]="a.negative"
                  [class.text-danger-text]="a.negative"
                  [class.bg-warning-soft]="!a.negative"
                  [class.text-warning-text]="!a.negative"
                >
                  {{ a.negative ? 'Negativo' : 'Abaixo do mínimo' }}
                </span>
                <span
                  >{{ a.label }}: saldo previsto {{ money(a.closing) }}, faltam
                  {{ money(a.shortfall) }}</span
                >
              </li>
            }
          </ul>
        } @else {
          <p class="text-sm">Nenhum período fica abaixo do mínimo nem negativo.</p>
        }
      </section>

      <section class="card mb-3 space-y-2" aria-labelledby="fc-grid-title">
        <h2 id="fc-grid-title" class="font-semibold">Entradas, saídas e saldo por período</h2>
        <div class="overflow-x-auto" data-testid="fc-grid">
          <table class="min-w-full text-sm">
            <caption class="sr-only">
              Previsão por categoria e período; cada valor abre o detalhe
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
              @for (group of groups(); track group.title) {
                <tr class="border-t border-border">
                  <th
                    scope="rowgroup"
                    class="p-1 text-left text-muted"
                    [attr.colspan]="x.periods.length + 2"
                  >
                    {{ group.title }}
                  </th>
                </tr>
                @for (r of group.rows; track r.category) {
                  <tr>
                    <th scope="row" class="p-1 text-left font-normal">
                      {{ label(r.category) }}
                      <span class="block text-xs text-muted">{{ level(r.level) }}</span>
                    </th>
                    @for (a of r.amounts; track $index; let i = $index) {
                      <td class="p-1 text-right whitespace-nowrap tabular-nums">
                        @if (a !== '0.00') {
                          <button
                            type="button"
                            class="link"
                            [attr.data-testid]="'fc-cell-' + r.category + '-' + x.periods[i].key"
                            [attr.aria-label]="
                              label(r.category) + ', ' + x.periods[i].label + ': ' + money(a)
                            "
                            (click)="openItems(r.category, x.periods[i].key)"
                          >
                            {{ money(a) }}
                          </button>
                        }
                      </td>
                    }
                    <td class="p-1 text-right font-medium whitespace-nowrap tabular-nums">
                      <button
                        type="button"
                        class="link"
                        [attr.data-testid]="'fc-total-' + r.category"
                        (click)="openItems(r.category, null)"
                      >
                        {{ money(r.total) }}
                      </button>
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td class="p-1 text-sm text-muted" [attr.colspan]="x.periods.length + 2">
                      Sem {{ group.title.toLowerCase() }} previstas.
                    </td>
                  </tr>
                }
              }
              <tr class="border-t border-border font-semibold">
                <th scope="row" class="p-1 text-left">Saldo final previsto</th>
                @for (s of x.summary; track s.key) {
                  <td
                    class="p-1 text-right whitespace-nowrap tabular-nums"
                    [class.text-danger-text]="neg(s.closing)"
                    [attr.data-testid]="'fc-closing-' + s.key"
                  >
                    {{ money(s.closing) }}
                  </td>
                }
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section
        class="card mb-3 space-y-2"
        aria-labelledby="fc-excluded-title"
        data-testid="fc-excluded"
      >
        <h2 id="fc-excluded-title" class="font-semibold">Fora da previsão</h2>
        @if (
          !x.excluded.missingRate.length &&
          !x.excluded.unpriced.length &&
          !x.excluded.beyondHorizon.count
        ) {
          <p class="text-sm text-muted">Nada ficou de fora.</p>
        }
        @if (x.excluded.missingRate.length) {
          <p class="text-sm font-medium text-warning-text">
            Sem taxa de câmbio até hoje (não entram nos totais):
          </p>
          <ul class="list-disc pl-5 text-sm" data-testid="fc-missing-rate">
            @for (m of x.excluded.missingRate; track $index) {
              <li>
                {{ m.kind === 'OPENING' ? 'Saldo de ' + m.ref : label(m.kind) + ' · ' + m.ref }}:
                {{ money(m.amount, m.currency) }}{{ m.date ? ' em ' + m.date : '' }}
              </li>
            }
          </ul>
        }
        @if (x.excluded.unpriced.length) {
          <p class="text-sm font-medium">Facturação recorrente sem preço fixo:</p>
          <ul class="list-disc pl-5 text-sm">
            @for (u of x.excluded.unpriced; track u.sourceId) {
              <li>{{ u.ref }} ({{ u.party }}): {{ u.reason }}</li>
            }
          </ul>
        }
        @if (x.excluded.beyondHorizon.count) {
          <p class="text-sm text-muted">
            {{ x.excluded.beyondHorizon.count }} movimento(s) depois de {{ x.horizonEnd }}: entradas
            {{ money(x.excluded.beyondHorizon.inflow) }}, saídas
            {{ money(x.excluded.beyondHorizon.outflow) }}.
          </p>
        }
      </section>
    }

    <app-modal [title]="itemsTitle()" [open]="itemsOpen()" (closed)="itemsOpen.set(false)">
      <app-data-table
        label="Detalhe da previsão"
        tableId="finance-forecast-items"
        [columns]="itemColumns"
        [rows]="items()"
        [total]="items().length"
        [loading]="itemsLoading()"
        [error]="itemsError()"
        [limit]="500"
        emptyText="Sem movimentos."
        (retry)="reloadItems()"
      >
        <ng-template appCell="doc" let-row>
          <span class="text-sm">{{ row.ref }}</span>
          <span class="block text-xs text-muted">{{ row.party ?? '' }}</span>
        </ng-template>
        <ng-template appCell="original" let-row>
          <span class="text-sm tabular-nums">{{ money(row.amount, row.currency) }}</span>
          @if (row.rate !== '1') {
            <span class="block text-xs text-muted">taxa {{ row.rate }} de {{ row.rateDate }}</span>
          }
        </ng-template>
        <ng-template appCell="flags" let-row>
          <div class="flex flex-wrap gap-1" [attr.data-testid]="'fc-item-flags-' + row.ref">
            @if (row.overdue) {
              <span class="badge bg-warning-soft text-warning-text">Vencido</span>
            }
            @if (row.promised) {
              <span class="badge bg-surface-2 text-muted">Promessa</span>
            }
            @if (row.netOfTax) {
              <span class="badge bg-surface-2 text-muted">Sem imposto</span>
            }
          </div>
        </ng-template>
      </app-data-table>
    </app-modal>

    <app-modal
      title="Saldo mínimo e contas sem efeito em caixa"
      [open]="settingsOpen()"
      (closed)="settingsOpen.set(false)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <p class="mb-2 text-sm text-muted">
        O orçamento destas contas (amortizações, provisões…) não entra na previsão. Só afecta o
        nível "orçamento residual".
      </p>
      @if (settings(); as st) {
        <div class="mb-3 flex flex-wrap items-end gap-2 border-b border-border pb-3">
          <app-field
            label="Saldo mínimo (vazio = sem mínimo)"
            [error]="act.field('minimumBalance')"
          >
            <input
              appControl
              inputmode="decimal"
              class="input w-48"
              name="minimum"
              data-testid="fc-min"
              [(ngModel)]="minimum"
            />
          </app-field>
          <button
            type="button"
            class="btn-secondary"
            data-testid="fc-min-save"
            [disabled]="act.busy()"
            (click)="saveMinimum()"
          >
            Guardar mínimo
          </button>
        </div>
        <fieldset class="max-h-80 space-y-1 overflow-y-auto" data-testid="fc-settings-accounts">
          <legend class="sr-only">Contas do orçamento</legend>
          @for (a of st.accounts; track a.id) {
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" [(ngModel)]="marked[a.id]" [name]="'acc-' + a.id" />
              {{ a.code }} — {{ a.name }}
              <span class="text-xs text-muted">{{
                a.nature === 'EXPENSE' ? 'gasto' : 'rendimento'
              }}</span>
            </label>
          } @empty {
            <p class="text-sm text-muted">
              Sem contas de gastos ou rendimentos no plano da entidade.
            </p>
          }
        </fieldset>
      }
      <div footer class="flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="settingsOpen.set(false)">
          Cancelar
        </button>
        <button
          type="button"
          class="btn-primary"
          data-testid="fc-settings-save"
          [disabled]="act.busy()"
          (click)="saveSettings()"
        >
          Guardar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceForecast {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  protected readonly entities = signal<ForecastEntity[]>([]);
  protected readonly le = signal('');
  protected readonly f = signal<Forecast | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly items = signal<ForecastItem[]>([]);
  protected readonly itemsOpen = signal(false);
  protected readonly itemsLoading = signal(false);
  protected readonly itemsError = signal<ApiError | null>(null);
  protected readonly itemsTitle = signal('Detalhe');
  protected readonly settingsOpen = signal(false);
  protected readonly settings = signal<ForecastSettings | null>(null);
  protected readonly act = new Action();
  protected marked: Record<string, boolean> = {};
  protected minimum = '';
  protected readonly exporting = signal(false);
  private itemsQuery: { category: string; period: string | null } | null = null;
  protected readonly money = money;
  protected readonly neg = isNegative;
  protected readonly label = (c: string) => CATEGORY_LABEL[c] ?? c;
  protected readonly level = (l: number) => LEVEL_LABEL[l] ?? '';
  protected readonly groups = computed(() => {
    const x = this.f();
    if (!x) return [];
    const r = splitRows(x.rows);
    return [
      { title: 'Entradas', rows: r.inflows },
      { title: 'Saídas', rows: r.outflows },
    ];
  });
  protected readonly itemColumns: Column<ForecastItem>[] = [
    { key: 'date', label: 'Data', value: (i) => i.date },
    { key: 'doc', label: 'Documento', required: true, value: (i) => i.ref },
    { key: 'original', label: 'Valor original', value: (i) => i.amount },
    { key: 'functional', label: 'Na moeda da entidade', value: (i) => money(i.functional) },
    { key: 'flags', label: 'Notas', value: (i) => (i.overdue ? 'Vencido' : '') },
  ];

  constructor() {
    void this.init();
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

  protected periodLabel(key: string) {
    return this.f()?.periods.find((p) => p.key === key)?.label ?? key;
  }

  protected async pick(id: string) {
    this.le.set(id);
    await this.load();
  }

  protected async load() {
    this.error.set(null);
    this.f.set(null);
    if (!this.le()) return;
    this.loading.set(true);
    try {
      this.f.set(await this.api.get<Forecast>('finance/forecast', { legalEntityId: this.le() }));
    } catch (e) {
      this.error.set(ApiError.from(e));
    } finally {
      this.loading.set(false);
    }
  }

  protected async openItems(category: string, period: string | null) {
    this.itemsQuery = { category, period };
    this.itemsTitle.set(
      `${this.label(category)}${period ? ' · ' + this.periodLabel(period) : ' · todo o horizonte'}`,
    );
    this.itemsOpen.set(true);
    await this.reloadItems();
  }

  protected async reloadItems() {
    const q = this.itemsQuery;
    if (!q) return;
    this.itemsLoading.set(true);
    this.itemsError.set(null);
    try {
      this.items.set(
        await this.api.get<ForecastItem[]>('finance/forecast/items', {
          legalEntityId: this.le(),
          category: q.category,
          period: q.period,
        }),
      );
    } catch (e) {
      this.itemsError.set(ApiError.from(e));
    } finally {
      this.itemsLoading.set(false);
    }
  }

  protected async openSettings() {
    this.act.error.set(null);
    const s = await this.act.run(() =>
      this.api.get<ForecastSettings>('finance/forecast/settings', { legalEntityId: this.le() }),
    );
    if (!s) return;
    this.settings.set(s);
    this.marked = Object.fromEntries(s.accounts.map((a) => [a.id, a.excluded]));
    this.minimum = s.minimumBalance ? s.minimumBalance.replace('.', ',') : '';
    this.settingsOpen.set(true);
  }

  protected async saveSettings() {
    const r = await this.act.run(() =>
      this.api.put<ForecastSettings>('finance/forecast/settings', {
        legalEntityId: this.le(),
        excludedAccountIds: Object.entries(this.marked)
          .filter(([, v]) => v)
          .map(([k]) => k),
      }),
    );
    if (!r) return;
    this.settingsOpen.set(false);
    this.toasts.show('Contas guardadas.');
    await this.load();
  }

  protected async saveMinimum() {
    const r = await this.act.run(() =>
      this.api.put<ForecastSettings>('finance/forecast/minimum-balance', {
        legalEntityId: this.le(),
        minimumBalance: this.minimum.trim() === '' ? null : this.minimum.trim(),
      }),
    );
    if (!r) return;
    this.settings.set(r);
    this.toasts.show(
      r.minimumBalance === null ? 'Saldo mínimo retirado.' : 'Saldo mínimo guardado.',
    );
    await this.load();
  }

  protected async exportCsv() {
    this.exporting.set(true);
    try {
      const { blob, fileName } = await this.api.download(
        `finance/forecast/export?legalEntityId=${this.le()}&source=BASE`,
      );
      saveFile(blob, fileName ?? 'previsao.csv');
    } catch (e) {
      this.toasts.show(ApiError.from(e).message, 'error');
    } finally {
      this.exporting.set(false);
    }
  }
}
