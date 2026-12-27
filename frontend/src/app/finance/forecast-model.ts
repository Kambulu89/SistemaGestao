/** Previsão de tesouraria — base (Prompt 11, bloco 11.10a): só leitura, por entidade, semanas e meses. */

export interface ForecastPeriod {
  key: string;
  kind: 'WEEK' | 'MONTH';
  start: string;
  end: string;
  label: string;
}

export interface ForecastRow {
  category: string;
  direction: 'IN' | 'OUT';
  level: number;
  amounts: string[];
  total: string;
}

export interface ForecastSummary {
  key: string;
  opening: string;
  inflow: string;
  outflow: string;
  net: string;
  closing: string;
}

export interface Forecast {
  legalEntity: { id: string; code: string; name: string; currency: string };
  asOf: string;
  horizonEnd: string;
  periods: ForecastPeriod[];
  opening: {
    total: string;
    accounts: {
      id: string;
      code: string;
      name: string;
      kind: string;
      currency: string;
      balance: string;
      rate: string;
      rateDate: string;
      functional: string;
    }[];
  };
  rows: ForecastRow[];
  summary: ForecastSummary[];
  overdue: { inflow: string; outflow: string };
  lowest: { key: string; closing: string } | null;
  excluded: {
    missingRate: {
      kind: string;
      ref: string;
      party: string | null;
      currency: string;
      amount: string;
      date: string | null;
    }[];
    unpriced: { sourceId: string; ref: string; party: string; reason: string }[];
    beyondHorizon: { count: number; inflow: string; outflow: string };
  };
  excludedAccounts: number;
  canManage: boolean;
  /** Saldo mínimo da entidade (11.10c) e períodos abaixo dele (ou negativos). */
  minimumBalance: string | null;
  alerts: BalanceAlert[];
}

export interface BalanceAlert {
  key: string;
  label: string;
  closing: string;
  shortfall: string;
  negative: boolean;
}

export interface ForecastItem {
  level: number;
  category: string;
  direction: 'IN' | 'OUT';
  date: string;
  periodKey: string | null;
  ref: string;
  party: string | null;
  sourceType: string;
  sourceId: string;
  currency: string;
  amount: string;
  rate: string;
  rateDate: string;
  functional: string;
  overdue: boolean;
  promised: boolean;
  netOfTax: boolean;
}

export interface ForecastEntity {
  id: string;
  code: string;
  name: string;
  currency: string;
  canManage: boolean;
  /** Publica versões fixas (11.10b). */
  canPublish?: boolean;
}

export interface ForecastSettings {
  legalEntity: { id: string; code: string };
  accounts: { id: string; code: string; name: string; nature: string; excluded: boolean }[];
  minimumBalance: string | null;
  canManage: boolean;
}

export const CATEGORY_LABEL: Record<string, string> = {
  PAYMENT_IN: 'Recebimentos registados',
  PAYMENT_OUT: 'Pagamentos registados',
  BATCH: 'Lotes de pagamento aprovados',
  RECEIVABLE: 'A receber (títulos)',
  RECEIVABLE_OVERDUE: 'A receber — vencido',
  PAYABLE: 'A pagar (facturas de fornecedores)',
  PAYROLL: 'Salários',
  PAYABLE_OVERDUE: 'A pagar — vencido',
  SALES_ORDER: 'Encomendas de venda por facturar',
  PURCHASE_ORDER: 'Ordens de compra por facturar',
  RECURRING: 'Facturação recorrente (líquido)',
  BUDGET_REVENUE: 'Orçamento — rendimentos (líquido)',
  BUDGET_EXPENSE: 'Orçamento — gastos (líquido)',
  MANUAL_IN: 'Linhas manuais — entradas',
  MANUAL_OUT: 'Linhas manuais — saídas',
};

export const LEVEL_LABEL: Record<number, string> = {
  1: 'Decidido (pagamento registado ou lote aprovado)',
  2: 'Título em aberto',
  3: 'Documento por facturar',
  4: 'Recorrência por gerar',
  5: 'Orçamento residual',
  6: 'Linha manual do cenário',
};

export const isNegative = (v: string | null | undefined) => !!v && v.startsWith('-');

/** Linhas de entradas e de saídas, já ordenadas pela API (nível). */
export function splitRows(rows: ForecastRow[]) {
  return {
    inflows: rows.filter((r) => r.direction === 'IN'),
    outflows: rows.filter((r) => r.direction === 'OUT'),
  };
}

/** Previsto vs real de uma versão publicada (11.10c). */
export interface ActualsMeasures {
  inflow: string;
  outflow: string;
  net: string;
  closing: string;
}
export interface ActualsRow {
  key: string;
  label: string;
  status: 'CLOSED' | 'CURRENT' | 'FUTURE';
  forecast: ActualsMeasures;
  actual: ActualsMeasures | null;
  deviation:
    | (ActualsMeasures & {
        inflowPct: string | null;
        outflowPct: string | null;
        netPct: string | null;
        closingPct: string | null;
        exchange: string | null;
        value: string | null;
      })
    | null;
}
export interface Actuals {
  version: {
    id: string;
    label: string;
    number: number;
    asOf: string;
    publishedAt: string;
    opening: string;
  };
  legalEntity: { id: string; code?: string; currency?: string };
  today: string;
  rows: ActualsRow[];
  totals: {
    periods: number;
    forecast: { inflow: string; outflow: string; net: string };
    actual: { inflow: string; outflow: string; net: string };
    deviation: { inflow: string; outflow: string; net: string; netPct: string | null };
  };
  transfers: { count: number; inflow: string; outflow: string; netEffect: string };
  openings: { count: number; amount: string };
  backdated: number;
  missingRate: { account: string; currency: string; amount: string; date: string }[];
}

export const STATUS_LABEL: Record<ActualsRow['status'], string> = {
  CLOSED: 'Fechado',
  CURRENT: 'Em curso',
  FUTURE: 'Futuro',
};

/** Desvio % para mostrar: `null` (previsto 0) → "n/a". */
export const pctText = (v: string | null | undefined) =>
  v === null || v === undefined ? 'n/a' : `${v.replace('.', ',')} %`;
