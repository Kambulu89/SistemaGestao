import { money } from '../inventory/valuation-model';

/** Relatórios de vendas (10.13): calculados no servidor; exportação CSV/Excel também no servidor. */
export type SalesReportKind = 'sales' | 'debts' | 'vat' | 'notes' | 'receipts' | 'fiscal';
export type ReportFormat = 'csv' | 'xlsx';

export interface ReportColumn {
  key: string;
  label: string;
  type?: 'text' | 'number';
}
export type ReportRow = Record<string, string | null>;

export interface SalesReportOptions {
  legalEntities: { id: string; code: string; name: string; functionalCurrency: string }[];
  kinds: { kind: SalesReportKind; title: string; columns: ReportColumn[] }[];
  rowLimit: number;
}

export interface SalesReport {
  kind: SalesReportKind;
  title: string;
  from: string;
  to: string;
  legalEntityId: string | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: Record<string, Record<string, string>> | null;
  truncated: boolean;
  generatedAt: string;
}

export const REPORT_HELP: Record<SalesReportKind, string> = {
  sales:
    'Facturas e facturas-recibo emitidas no período, com o total à moeda funcional pelo câmbio de cada documento.',
  debts:
    'Facturas emitidas até ao fim do período com valor em dívida hoje, por antiguidade à data de fim.',
  vat: 'Base e imposto por código e taxa: facturas mais notas de débito menos notas de crédito, à moeda funcional.',
  notes:
    'Notas de crédito e de débito emitidas no período, com a factura de origem e o uso do crédito.',
  receipts:
    'Recebimentos confirmados (recibos, facturas-recibo, adiantamentos) e reembolsos confirmados, a subtrair.',
  fiscal:
    'Envios à comunicação fiscal criados no período. Ambiente de simulação: nada foi comunicado à AGT.',
};

/** Valor de uma célula: montantes com separador de milhares e vírgula; o resto tal como vem. */
export function cellText(col: ReportColumn, v: string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  if (col.type !== 'number') return v;
  if (/^-?\d+\.\d{2}$/.test(v)) return money(v);
  if (/^-?\d+\.\d+$/.test(v)) return v.replace(/\.?0+$/, '').replace('.', ',');
  return v;
}

/** Totais legíveis: "AOA — Base 1 000,00 · Imposto 100,00". */
export function totalsText(r: Pick<SalesReport, 'columns' | 'totals'>): string[] {
  if (!r.totals) return [];
  const label = (k: string) => r.columns.find((c) => c.key === k)?.label ?? k;
  return Object.entries(r.totals).map(
    ([cur, sums]) =>
      `${cur === 'funcional' ? 'Total' : cur} — ${Object.entries(sums)
        .map(([k, v]) => `${label(k)} ${money(v)}`)
        .join(' · ')}`,
  );
}

/** Primeiro dia do mês da data e a própria data (período por omissão). */
export function defaultPeriod(today: string): { from: string; to: string } {
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

export function reportUrl(
  kind: SalesReportKind,
  p: { from: string; to: string; legalEntityId: string },
  format?: ReportFormat,
): string {
  const q = new URLSearchParams({ from: p.from, to: p.to });
  if (p.legalEntityId) q.set('legalEntityId', p.legalEntityId);
  if (format) q.set('format', format);
  return `sales/reports/${kind}?${q.toString()}`;
}
