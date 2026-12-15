import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../core/api';
import { type Column, DataTable } from '../ui/data-table';
import { Action } from '../ui/load';
import { ReportPage } from '../ui/templates/report-page';
import { money } from '../inventory/valuation-model';
import { type AgingReport, BUCKETS, TITLE_KIND } from './titles-model';

type Group = AgingReport['groups'][number];
type Partner = AgingReport['partners'][number];

/**
 * Antiguidade da carteira (11.2): em aberto por entidade, tipo e moeda, pelos vencimentos das prestações, com o valor
 * funcional; e a posição líquida por contraparte (o mesmo terceiro pode ser cliente e fornecedor).
 */
@Component({
  selector: 'app-finance-aging',
  imports: [FormsModule, ReportPage, DataTable],
  template: `
    <app-report-page
      title="Antiguidade da carteira"
      subtitle="Em aberto pelos vencimentos das prestações, à data escolhida."
      [busy]="action.busy()"
      [error]="action.error()"
      [hasResult]="!!report()"
      [exportable]="false"
      [summary]="report() ? 'à data de ' + report()!.asOf : null"
      [generatedAt]="generatedAt()"
      (run)="run()"
    >
      <div params class="flex flex-wrap items-end gap-3">
        <div>
          <label class="label" for="ag-kind">Tipo</label>
          <select
            id="ag-kind"
            name="kind"
            class="input w-40"
            data-testid="ag-kind"
            [(ngModel)]="kind"
          >
            <option value="">A receber e a pagar</option>
            <option value="RECEIVABLE">A receber</option>
            <option value="PAYABLE">A pagar</option>
          </select>
        </div>
        <div>
          <label class="label" for="ag-asof">À data de</label>
          <input id="ag-asof" name="asOf" type="date" class="input w-40" [(ngModel)]="asOf" />
        </div>
      </div>
      @if (report(); as r) {
        <div class="space-y-4">
          <app-data-table
            label="Antiguidade por entidade, tipo e moeda"
            tableId="finance-aging"
            [columns]="groupColumns"
            [rows]="r.groups"
            [total]="r.groups.length"
            [limit]="200"
            emptyText="Nada em aberto."
          />
          @if (r.partners.length) {
            <h2 class="font-semibold">Posição por contraparte</h2>
            <app-data-table
              label="Posição por contraparte"
              tableId="finance-aging-partners"
              [columns]="partnerColumns"
              [rows]="r.partners"
              [total]="r.partners.length"
              [limit]="200"
            />
          }
        </div>
      }
    </app-report-page>
  `,
})
export class FinanceAging {
  private readonly api = inject(Api);
  protected readonly action = new Action();
  protected readonly report = signal<AgingReport | null>(null);
  protected readonly generatedAt = signal(new Date().toISOString());
  protected kind = '';
  protected asOf = new Date().toISOString().slice(0, 10);
  protected readonly groupColumns: Column<Group>[] = [
    { key: 'entity', label: 'Entidade', value: (g) => g.legalEntity.code },
    { key: 'kind', label: 'Tipo', value: (g) => TITLE_KIND[g.kind] },
    { key: 'currency', label: 'Moeda', value: (g) => g.currency },
    { key: 'titles', label: 'Títulos', align: 'end', value: (g) => String(g.titles) },
    ...BUCKETS.map(([b, label]): Column<Group> => ({
      key: b,
      label,
      align: 'end',
      hideOnMobile: b !== 'CURRENT',
      value: (g) => money(g.buckets[b]),
    })),
    { key: 'open', label: 'Em aberto', align: 'end', value: (g) => money(g.open) },
    {
      key: 'functional',
      label: 'Moeda funcional',
      align: 'end',
      hideOnMobile: true,
      value: (g) =>
        g.withoutRate
          ? `${money(g.functionalOpen)} (${g.withoutRate} sem câmbio)`
          : money(g.functionalOpen),
    },
  ];
  protected readonly partnerColumns: Column<Partner>[] = [
    { key: 'party', label: 'Contraparte', value: (p) => p.party },
    { key: 'currency', label: 'Moeda', value: (p) => p.currency },
    { key: 'receivable', label: 'A receber', align: 'end', value: (p) => money(p.receivable) },
    { key: 'payable', label: 'A pagar', align: 'end', value: (p) => money(p.payable) },
    { key: 'net', label: 'Líquido', align: 'end', value: (p) => money(p.net) },
  ];

  protected async run() {
    await this.action.run(async () => {
      this.report.set(
        await this.api.get<AgingReport>('finance/titles/aging', {
          ...(this.kind ? { kind: this.kind } : {}),
          asOf: this.asOf,
        }),
      );
      this.generatedAt.set(new Date().toISOString());
    });
  }
}
