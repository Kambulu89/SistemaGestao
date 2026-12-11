import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';
import { ErrorAlert } from '../ui/error-alert';
import { Action } from '../ui/load';
import { saveFile } from '../ui/save-file';
import { ReportPage } from '../ui/templates/report-page';
import { ToastService } from '../ui/toasts';
import { SIMULATION_NOTICE } from './fiscal-model';
import {
  cellText,
  defaultPeriod,
  REPORT_HELP,
  type ReportFormat,
  reportUrl,
  type SalesReport,
  type SalesReportKind,
  type SalesReportOptions,
  totalsText,
} from './reports-model';

/**
 * Relatórios de vendas (10.13): vendas, dívidas, impostos, notas, recebimentos e comunicação fiscal, calculados no
 * servidor a partir dos documentos finalizados das entidades que pode consultar; exportação CSV ou Excel no servidor
 * (auditada).
 */
@Component({
  selector: 'app-sales-reports',
  imports: [FormsModule, ReportPage, ErrorAlert],
  template: `
    @if (load.error(); as err) {
      <app-error-alert class="mb-3 block" [error]="err" [showDetails]="false" />
    }
    <div
      class="mb-4 rounded-card border border-warning bg-warning-soft p-3 text-sm text-warning-text"
    >
      {{ notice }}
    </div>
    <app-report-page
      [title]="current()?.title ?? 'Relatórios de vendas'"
      [subtitle]="help()"
      [busy]="action.busy()"
      [error]="action.error()"
      [hasResult]="!!report()"
      [canRun]="!!options()"
      [exportable]="false"
      [summary]="summary()"
      [generatedAt]="report()?.generatedAt ?? ''"
      (run)="run()"
    >
      <div params class="flex flex-wrap items-end gap-3">
        <div>
          <label class="label" for="sr-kind">Relatório</label>
          <select
            id="sr-kind"
            name="kind"
            class="input w-64"
            data-testid="sr-kind"
            [ngModel]="kind()"
            (ngModelChange)="setKind($event)"
          >
            @for (k of options()?.kinds ?? []; track k.kind) {
              <option [value]="k.kind">{{ k.title }}</option>
            }
          </select>
        </div>
        <div>
          <label class="label" for="sr-from">De</label>
          <input
            id="sr-from"
            name="from"
            type="date"
            class="input w-40"
            data-testid="sr-from"
            [(ngModel)]="from"
          />
        </div>
        <div>
          <label class="label" for="sr-to">Até</label>
          <input
            id="sr-to"
            name="to"
            type="date"
            class="input w-40"
            data-testid="sr-to"
            [(ngModel)]="to"
          />
        </div>
        <div>
          <label class="label" for="sr-le">Entidade</label>
          <select
            id="sr-le"
            name="legalEntityId"
            class="input w-56"
            data-testid="sr-le"
            [(ngModel)]="legalEntityId"
          >
            <option value="">Todas as que consulto</option>
            @for (l of options()?.legalEntities ?? []; track l.id) {
              <option [value]="l.id">{{ l.code }} · {{ l.name }}</option>
            }
          </select>
        </div>
      </div>
      @if (report(); as r) {
        <div class="no-print mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            class="btn-secondary"
            data-testid="sr-csv"
            [disabled]="exporting()"
            (click)="export('csv')"
          >
            Exportar CSV
          </button>
          <button
            type="button"
            class="btn-secondary"
            data-testid="sr-xlsx"
            [disabled]="exporting()"
            (click)="export('xlsx')"
          >
            Exportar Excel
          </button>
        </div>
        @if (r.truncated) {
          <p
            class="mb-3 rounded-card border border-warning bg-warning-soft p-3 text-sm text-warning-text"
            data-testid="sr-truncated"
          >
            Mostram-se as primeiras {{ r.rows.length }} linhas: escolha um período mais curto.
          </p>
        }
        <div class="card overflow-x-auto">
          <table class="w-full text-sm" data-testid="sr-table">
            <caption class="sr-only">
              {{
                r.title
              }}
            </caption>
            <thead>
              <tr class="text-left text-muted">
                @for (c of r.columns; track c.key) {
                  <th
                    scope="col"
                    class="whitespace-nowrap px-2 py-1"
                    [class.text-right]="c.type === 'number'"
                  >
                    {{ c.label }}
                  </th>
                }
              </tr>
            </thead>
            <tbody>
              @for (row of r.rows; track $index) {
                <tr class="border-t border-border">
                  @for (c of r.columns; track c.key) {
                    <td
                      class="px-2 py-1"
                      [class.text-right]="c.type === 'number'"
                      [class.tabular-nums]="c.type === 'number'"
                      [class.whitespace-nowrap]="c.type === 'number'"
                    >
                      {{ cell(c, row[c.key]) }}
                    </td>
                  }
                </tr>
              } @empty {
                <tr>
                  <td [attr.colspan]="r.columns.length" class="px-2 py-3 text-muted">
                    Sem documentos no período.
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @for (t of totals(); track t) {
          <p class="mt-2 text-sm font-medium" data-testid="sr-total">{{ t }}</p>
        }
      }
    </app-report-page>
  `,
})
export class SalesReports {
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  protected readonly notice = SIMULATION_NOTICE;
  protected readonly load = new Action();
  protected readonly action = new Action();
  protected readonly options = signal<SalesReportOptions | null>(null);
  protected readonly kind = signal<SalesReportKind>('sales');
  protected readonly report = signal<SalesReport | null>(null);
  protected readonly exporting = signal(false);
  protected from = defaultPeriod(new Date().toISOString().slice(0, 10)).from;
  protected to = defaultPeriod(new Date().toISOString().slice(0, 10)).to;
  protected legalEntityId = '';
  protected readonly cell = cellText;
  protected readonly current = computed(() =>
    this.options()?.kinds.find((k) => k.kind === this.kind()),
  );
  protected readonly help = computed(() => REPORT_HELP[this.kind()]);
  protected readonly totals = computed(() => {
    const r = this.report();
    return r ? totalsText(r) : [];
  });
  protected readonly summary = computed(() => {
    const r = this.report();
    if (!r) return null;
    const le = this.options()?.legalEntities.find((l) => l.id === r.legalEntityId);
    return `${r.from} a ${r.to} · ${le ? le.code : 'todas as entidades'} · ${r.rows.length} linha(s)`;
  });

  constructor() {
    void this.load.run(async () => {
      this.options.set(await this.api.get<SalesReportOptions>('sales/reports/options'));
    });
  }

  protected setKind(k: SalesReportKind) {
    this.kind.set(k);
    this.report.set(null);
  }

  private params() {
    return { from: this.from, to: this.to, legalEntityId: this.legalEntityId };
  }

  protected async run() {
    await this.action.run(async () => {
      this.report.set(await this.api.get<SalesReport>(reportUrl(this.kind(), this.params())));
    });
  }

  protected async export(format: ReportFormat) {
    this.exporting.set(true);
    try {
      const { blob, fileName } = await this.api.download(
        reportUrl(this.kind(), this.params(), format),
      );
      saveFile(blob, fileName ?? `vendas-${this.kind()}.${format}`);
    } catch (e) {
      this.toasts.show(ApiError.from(e).message, 'error');
    } finally {
      this.exporting.set(false);
    }
  }
}
