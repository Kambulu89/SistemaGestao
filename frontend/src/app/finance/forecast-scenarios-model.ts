/** Cenários e versões publicadas da previsão de tesouraria (Prompt 11, bloco 11.10b). */
import type {
  BalanceAlert,
  ForecastItem,
  ForecastPeriod,
  ForecastRow,
  ForecastSummary,
} from './forecast-model';

export const SOURCES: { key: string; label: string }[] = [
  { key: 'PAYMENTS', label: 'Pagamentos e lotes decididos' },
  { key: 'TITLES', label: 'Títulos a receber e a pagar' },
  { key: 'SALES_ORDERS', label: 'Encomendas de venda por facturar' },
  { key: 'PURCHASE_ORDERS', label: 'Ordens de compra por facturar' },
  { key: 'RECURRING', label: 'Facturação recorrente' },
  { key: 'BUDGET', label: 'Orçamento residual' },
];
export const sourceLabel = (k: string) => SOURCES.find((s) => s.key === k)?.label ?? k;

export interface ScenarioLine {
  id?: string;
  date: string;
  direction: 'IN' | 'OUT';
  currency: string;
  amount: string;
  description: string;
}

export interface Scenario {
  id: string;
  version: number;
  legalEntityId: string;
  code: string;
  name: string;
  receivableDelayDays: number;
  collectionRate: string;
  excludedSources: string[];
  notes: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  lines?: ScenarioLine[];
  can: { manage: boolean; publish: boolean };
}

export interface ScenarioForecast {
  legalEntity: { id: string; code: string; name: string; currency: string };
  scenario: { id: string; code: string; name: string } | null;
  asOf: string;
  horizonEnd: string;
  periods: ForecastPeriod[];
  opening: { total: string };
  rows: ForecastRow[];
  summary: ForecastSummary[];
  lowest: { key: string; closing: string } | null;
  minimumBalance: string | null;
  alerts: BalanceAlert[];
  assumptions: { receivableDelayDays: number; collectionRate: string; excludedSources: string[] };
  adjustments: {
    uncollected: string;
    excludedBySource: { count: number; inflow: string; outflow: string };
    beyondHorizon: { count: number; inflow: string; outflow: string };
  };
  excluded: {
    missingRate: {
      kind: string;
      ref: string;
      currency: string;
      amount: string;
      date: string | null;
    }[];
  };
  items: ForecastItem[];
  canPublish: boolean;
}

export interface CashForecastVersion {
  id: string;
  legalEntityId: string;
  scenarioId: string | null;
  scenarioCode: string | null;
  number: number;
  label: string;
  asOf: string;
  horizonEnd: string;
  currency: string;
  opening: string;
  lowestClosing: string | null;
  publishedBy: string | null;
  publishedAt: string;
}

export interface CompareColumn {
  kind: 'BASE' | 'SCENARIO' | 'VERSION';
  id: string | null;
  label: string;
  asOf: string;
  opening: string;
  lowest: { key: string; closing: string } | null;
  closing: (string | null)[];
  inflow: string;
  outflow: string;
}
export interface Comparison {
  legalEntity: { id: string; code: string; name: string; currency: string };
  periods: ForecastPeriod[];
  columns: CompareColumn[];
}

/** Resumo dos pressupostos num texto curto. */
export function assumptionsText(s: {
  receivableDelayDays: number;
  collectionRate: string;
  excludedSources: string[];
}) {
  const parts: string[] = [];
  if (s.receivableDelayDays) parts.push(`recebimentos +${s.receivableDelayDays} dias`);
  if (Number(s.collectionRate) !== 100)
    parts.push(`cobrança ${s.collectionRate.replace(/\.?0+$/, '').replace('.', ',')} %`);
  if (s.excludedSources.length)
    parts.push(`sem ${s.excludedSources.map(sourceLabel).join(', ').toLowerCase()}`);
  return parts.join(' · ') || 'Igual à base';
}

/** Linha vazia do formulário. */
export const blankLine = (currency: string, date: string): ScenarioLine => ({
  date,
  direction: 'OUT',
  currency,
  amount: '',
  description: '',
});
