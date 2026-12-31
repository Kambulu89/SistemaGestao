import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { money } from '../inventory/valuation-model';
import {
  type AccountStatement,
  balanceMeaning,
  documentLink,
  type Party,
  type StatementParams,
  statementUrl,
} from './account-statement-model';
import { formatDate } from './dates';
import { ErrorAlert } from './error-alert';
import { Action } from './load';
import { saveFile } from './save-file';
import { ReportPage } from './templates/report-page';
import { ToastService } from './toasts';

/**
 * Conta corrente de um cliente ou fornecedor: saldo anterior, movimentos com saldo corrido e saldo final, por entidade
 * e moeda. O cálculo, o âmbito e a exportação (auditada) são do servidor.
 */
@Component({
  selector: 'app-account-statement',
  imports: [FormsModule, RouterLink, ReportPage, ErrorAlert],
  template: `
    @if (exportError(); as err) {
      <app-error-alert class="mb-3 block" [error]="err" [showDetails]="true" />
    }
    <app-report-page
      [title]="title()"
      subtitle="Por entidade e moeda, sem conversões. Saldo anterior, movimentos e saldo final."
      [busy]="action.busy()"
      [error]="action.error()"
      [hasResult]="!!statement()"
      [exportable]="false"
      [summary]="summary()"
      [generatedAt]="generatedAt()"
      (run)="run()"
    >
      <div params class="flex flex-wrap items-end gap-3">
        <div>
          <label class="label" for="as-from">De</label>
          <input
            id="as-from"
            name="from"
            type="date"
            class="input w-40"
            data-testid="as-from"
            [(ngModel)]="params.from"
          />
        </div>
        <div>
          <label class="label" for="as-to">Até</label>
          <input
            id="as-to"
            name="to"
            type="date"
            class="input w-40"
            data-testid="as-to"
            [(ngModel)]="params.to"
          />
        </div>
        <div>
          <label class="label" for="as-le">Entidade</label>
          <select
            id="as-le"
            name="legalEntityId"
            class="input w-56"
            data-testid="as-le"
            [(ngModel)]="params.legalEntityId"
          >
            <option value="">Todas as que consulto</option>
            @for (l of statement()?.entities ?? []; track l.id) {
              <option [value]="l.id">{{ l.code }}</option>
            }
          </select>
        </div>
      </div>
      @if (statement(); as s) {
        <div class="no-print mb-3 flex flex-wrap gap-2">
          <a class="btn-secondary" [routerLink]="back()">Voltar à ficha</a>
          <button
            type="button"
            class="btn-secondary"
            data-testid="as-csv"
            [disabled]="exporting()"
            (click)="export('csv')"
          >
            Exportar CSV
          </button>
          <button
            type="button"
            class="btn-secondary"
            data-testid="as-xlsx"
            [disabled]="exporting()"
            (click)="export('xlsx')"
          >
            Exportar Excel
          </button>
        </div>
        @for (g of s.groups; track g.legalEntity.id + g.currency) {
          <section class="card mb-4" [attr.data-testid]="'as-group-' + g.currency">
            <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 class="font-semibold">{{ g.legalEntity.code }} · {{ g.currency }}</h2>
              <p class="text-sm" data-testid="as-closing">
                {{ meaning(g.closing) }}: <strong>{{ money(g.closing, g.currency) }}</strong>
              </p>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <caption class="sr-only">
                  Movimentos de
                  {{
                    g.legalEntity.code
                  }}
                  em
                  {{
                    g.currency
                  }}
                </caption>
                <thead>
                  <tr class="text-left text-muted">
                    <th scope="col" class="px-2 py-1">Data</th>
                    <th scope="col" class="px-2 py-1">Movimento</th>
                    <th scope="col" class="px-2 py-1">Documento</th>
                    <th scope="col" class="px-2 py-1 text-right">Débito</th>
                    <th scope="col" class="px-2 py-1 text-right">Crédito</th>
                    <th scope="col" class="px-2 py-1 text-right">Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  <tr class="border-t border-border">
                    <td class="px-2 py-1" colspan="5">Saldo anterior</td>
                    <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                      {{ money(g.opening) }}
                    </td>
                  </tr>
                  @for (m of g.movements; track $index) {
                    <tr class="border-t border-border" data-testid="as-line">
                      <td class="whitespace-nowrap px-2 py-1">{{ date(m.date) }}</td>
                      <td class="px-2 py-1">{{ m.label }}</td>
                      <td class="px-2 py-1">
                        @if (link(m.kind, m.documentId); as to) {
                          <a class="link" [routerLink]="to">{{ m.reference }}</a>
                        } @else {
                          {{ m.reference }}
                        }
                      </td>
                      <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                        {{ m.debit === '0.00' ? '' : money(m.debit) }}
                      </td>
                      <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                        {{ m.credit === '0.00' ? '' : money(m.credit) }}
                      </td>
                      <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                        {{ money(m.balance) }}
                      </td>
                    </tr>
                  }
                  <tr class="border-t border-border font-semibold">
                    <td class="px-2 py-1" colspan="3">Saldo final</td>
                    <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                      {{ money(g.totalDebit) }}
                    </td>
                    <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                      {{ money(g.totalCredit) }}
                    </td>
                    <td class="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                      {{ money(g.closing) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        } @empty {
          <p class="card text-sm text-muted" data-testid="as-empty">Sem movimentos no período.</p>
        }
      }
    </app-report-page>
  `,
})
export class AccountStatementPage {
  readonly id = input.required<string>();
  readonly party = input.required<Party>();
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly action = new Action();
  protected readonly statement = signal<AccountStatement | null>(null);
  protected readonly generatedAt = signal('');
  protected readonly exporting = signal(false);
  protected readonly exportError = signal<ApiError | null>(null);
  protected params: StatementParams = { from: '', to: '', legalEntityId: '' };
  /** Os filtros do extracto mostrado: a exportação usa estes, não os que se estejam a editar. */
  private shown: StatementParams = { ...this.params };
  protected readonly money = money;
  protected readonly date = formatDate;

  protected readonly title = computed(() => {
    const p = this.statement()?.party;
    return p ? `Conta corrente · ${p.code} — ${p.name}` : 'Conta corrente';
  });
  protected readonly back = computed(() =>
    this.party() === 'customer'
      ? ['/vendas/clientes', this.id()]
      : ['/compras/fornecedores', this.id()],
  );

  constructor() {
    effect(() => {
      this.id();
      this.party();
      untracked(() => {
        this.statement.set(null);
        this.params = { from: '', to: '', legalEntityId: '' };
        void this.run();
      });
    });
  }

  protected summary() {
    const s = this.statement();
    if (!s) return null;
    const from = s.from ? `De ${formatDate(s.from)}` : 'Desde o início';
    return `${from} até ${s.to ? formatDate(s.to) : 'hoje'}`;
  }

  protected meaning(closing: string) {
    return balanceMeaning(this.party(), closing);
  }

  protected link(kind: string, documentId: string) {
    return documentLink(this.party(), kind, documentId);
  }

  protected async run() {
    const params = { ...this.params };
    this.exportError.set(null);
    await this.action.run(async () => {
      const s = await this.api.get<AccountStatement>(statementUrl(this.party(), this.id(), params));
      this.shown = params;
      this.statement.set(s);
      this.generatedAt.set(new Date().toISOString());
      this.breadcrumbs.setCurrent(`Conta corrente ${s.party.code}`);
    });
  }

  protected async export(format: 'csv' | 'xlsx') {
    this.exporting.set(true);
    this.exportError.set(null);
    try {
      const { blob, fileName } = await this.api.download(
        statementUrl(this.party(), this.id(), this.shown, format),
      );
      saveFile(blob, fileName ?? `conta-corrente.${format}`);
    } catch (e) {
      this.exportError.set(ApiError.from(e));
    } finally {
      this.exporting.set(false);
    }
  }
}
