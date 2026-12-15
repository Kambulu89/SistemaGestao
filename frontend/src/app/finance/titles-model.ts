/** Carteira de títulos (Prompt 11, bloco 11.2): a receber e a pagar, um por documento de origem. */

export type TitleKind = 'RECEIVABLE' | 'PAYABLE';
export type AgingBucket = 'CURRENT' | 'D1_30' | 'D31_60' | 'D61_90' | 'D90_PLUS';

export interface FinanceTitle {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  kind: TitleKind;
  originType: 'SALES_INVOICE' | 'PROCUREMENT_INVOICE' | 'PAYROLL_OBLIGATION';
  originId: string;
  originRef: string;
  partnerId: string | null;
  party: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  exchangeRate: string | null;
  amount: string;
  adjustments: string;
  total: string;
  settled: string;
  open: string;
  functionalOpen: string | null;
  status: 'OPEN' | 'OVERDUE' | 'SETTLED';
  nextDue: string | null;
  daysOverdue: number;
  planNo: number;
  installments: number;
  syncedAt: string;
}

export interface TitleDetail extends FinanceTitle {
  schedule: {
    seq: number;
    dueDate: string;
    amount: string;
    paid: string;
    open: string;
    daysOverdue: number;
    bucket: AgingBucket | null;
  }[];
  plans: {
    planNo: number;
    reason: string | null;
    createdAt: string;
    createdBy: string | null;
    installments: { seq: number; dueDate: string; amount: string }[];
  }[];
  can: { replan: boolean };
}

export interface AgingReport {
  asOf: string;
  groups: {
    legalEntity: { id: string; code: string };
    kind: TitleKind;
    currency: string;
    titles: number;
    open: string;
    buckets: Record<AgingBucket, string>;
    functionalOpen: string;
    withoutRate: number;
  }[];
  partners: {
    partnerId: string;
    party: string;
    currency: string;
    receivable: string;
    payable: string;
    net: string;
  }[];
}

export const TITLE_KIND: Record<TitleKind, string> = {
  RECEIVABLE: 'A receber',
  PAYABLE: 'A pagar',
};
export const ORIGIN: Record<string, string> = {
  SALES_INVOICE: 'Factura de venda',
  PROCUREMENT_INVOICE: 'Factura de compra',
  PAYROLL_OBLIGATION: 'Obrigação salarial',
};
export const TITLE_STATUS: Record<string, string> = {
  OPEN: 'Em aberto',
  OVERDUE: 'Vencido',
  SETTLED: 'Liquidado',
};
export const BUCKETS: [AgingBucket, string][] = [
  ['CURRENT', 'Não vencido'],
  ['D1_30', '1–30 dias'],
  ['D31_60', '31–60 dias'],
  ['D61_90', '61–90 dias'],
  ['D90_PLUS', 'Mais de 90 dias'],
];

export function titleTone(s: string): string {
  if (s === 'SETTLED') return 'bg-success-soft text-success-text';
  if (s === 'OVERDUE') return 'bg-danger-soft text-danger-text';
  return 'bg-warning-soft text-warning-text';
}

/** Ficha do documento de origem (o salário não tem ficha por obrigação). */
export function originLink(t: Pick<FinanceTitle, 'originType' | 'originId'>): string[] | null {
  if (t.originType === 'SALES_INVOICE') return ['/vendas/facturas', t.originId];
  if (t.originType === 'PROCUREMENT_INVOICE') return ['/compras/obrigacoes', t.originId];
  return null;
}

/** Soma de montantes em texto (cêntimos, sem vírgula flutuante); null se algum é inválido. */
export function sumAmounts(values: string[]): string | null {
  let total = 0n;
  for (const v of values) {
    const s = v.trim().replace(',', '.');
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const [i, f = ''] = s.split('.');
    total += BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
  }
  return `${total / 100n}.${(total % 100n).toString().padStart(2, '0')}`;
}

/** Divide um total em n prestações iguais (o resto de cêntimos na última), com datas mensais a partir de `first`. */
export function splitEvenly(
  total: string,
  n: number,
  first: string,
): { dueDate: string; amount: string }[] {
  const [i, f = ''] = total.split('.');
  const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
  const each = c / BigInt(n);
  const out: { dueDate: string; amount: string }[] = [];
  const [y, m, d] = first.split('-').map(Number);
  for (let k = 0; k < n; k++) {
    const v = k === n - 1 ? c - each * BigInt(n - 1) : each;
    const date = new Date(Date.UTC(y, m - 1 + k, 1));
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(d, last));
    out.push({
      dueDate: date.toISOString().slice(0, 10),
      amount: `${v / 100n}.${(v % 100n).toString().padStart(2, '0')}`,
    });
  }
  return out;
}
