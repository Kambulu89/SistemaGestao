/** Pagamentos e recebimentos (Prompt 11, bloco 11.3): afectados a títulos, executados por outra pessoa. */

export interface PaymentOptions {
  legalEntities: { id: string; code: string; name: string; canRegister: boolean }[];
  accounts: {
    id: string;
    legalEntityId: string;
    kind: string;
    code: string;
    name: string;
    currency: string;
    balance: string;
  }[];
}

export interface OpenTitle {
  id: string;
  originType: string;
  originRef: string;
  partnerId: string | null;
  party: string;
  partyKey: string;
  currency: string;
  dueDate: string;
  open: string;
}

export interface FinancePayment {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  direction: 'IN' | 'OUT';
  account: { id: string; code: string; name: string; kind: string };
  partnerId: string | null;
  party: string;
  currency: string;
  amount: string;
  advance: string;
  valueDate: string;
  method: string;
  reference: string | null;
  notes: string | null;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'REVERSED';
  createdBy: string | null;
  createdAt: string;
  confirmedBy: string | null;
  confirmedAt: string | null;
  decisionReason: string | null;
  treasuryTransactionId: string | null;
  can?: { confirm: boolean; cancel: boolean };
  reversal?: PaymentReversal | null;
  canRequestReversal?: boolean;
  isSupplierAdvance?: boolean;
  supplierAdvance?: { id: string; status: string; applied: string; balance: string } | null;
  allocations?: {
    titleId: string;
    originType: string;
    originId: string;
    originRef: string;
    amount: string;
    titleOpen: string;
    originSettlementId: string | null;
  }[];
}

/** Pedido de estorno de um pagamento executado (11.7a): pedido com motivo, executado ou recusado por outra pessoa. */
export interface PaymentReversal {
  id: string;
  version: number;
  legalEntityId: string;
  payment: {
    id: string;
    direction: 'IN' | 'OUT';
    amount: string;
    currency: string;
    partyLabel: string;
    reference: string | null;
    status: string;
    account: { code: string; name: string };
  };
  reason: string;
  status: 'PENDING' | 'EXECUTED' | 'REJECTED' | 'CANCELLED';
  requestedBy: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  treasuryTransactionId: string | null;
  can?: { execute: boolean; reject: boolean; cancel: boolean };
}

export const REVERSAL_STATUS: Record<string, string> = {
  PENDING: 'Estorno pedido',
  EXECUTED: 'Estorno executado',
  REJECTED: 'Estorno recusado',
  CANCELLED: 'Pedido anulado',
};

export function reversalTone(s: string): string {
  if (s === 'EXECUTED') return 'bg-danger-soft text-danger-text';
  if (s === 'PENDING') return 'bg-warning-soft text-warning-text';
  return 'bg-surface-2 text-muted';
}

export interface FinanceSetting {
  legalEntity: { id: string; code: string; name: string };
  settlementInFinance: boolean;
  version: number;
  canManage: boolean;
}

export const PAYMENT_DIRECTION: Record<string, string> = { IN: 'Recebimento', OUT: 'Pagamento' };
export const PAYMENT_STATUS: Record<string, string> = {
  PENDING: 'Por executar',
  CONFIRMED: 'Executado',
  CANCELLED: 'Cancelado',
  REVERSED: 'Estornado',
};
export const METHOD: Record<string, string> = {
  TRANSFER: 'Transferência',
  CASH: 'Numerário',
  CARD: 'Cartão',
  CHEQUE: 'Cheque',
  OTHER: 'Outro',
};

export function paymentTone(s: string): string {
  if (s === 'CONFIRMED') return 'bg-success-soft text-success-text';
  if (s === 'CANCELLED') return 'bg-surface-2 text-muted';
  if (s === 'REVERSED') return 'bg-danger-soft text-danger-text';
  return 'bg-warning-soft text-warning-text';
}

/** Contrapartes distintas dos títulos (pela ordem em que aparecem). */
export function partiesOf(titles: OpenTitle[]): { key: string; label: string; count: number }[] {
  const out = new Map<string, { key: string; label: string; count: number }>();
  for (const t of titles) {
    const p = out.get(t.partyKey) ?? { key: t.partyKey, label: t.party, count: 0 };
    p.count++;
    out.set(t.partyKey, p);
  }
  return [...out.values()];
}

/** Total das afectações e adiantamento (texto decimal, sem vírgula flutuante); null se algum valor é inválido. */
export function totals(
  allocations: string[],
  amount: string,
): { allocated: string; rest: string } | null {
  const c = (v: string) => {
    const s = v.trim().replace(',', '.');
    if (!s) return 0n;
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const [i, f = ''] = s.split('.');
    return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
  };
  let sum = 0n;
  for (const a of allocations) {
    const v = c(a);
    if (v === null) return null;
    sum += v;
  }
  const total = c(amount);
  if (total === null) return null;
  const t = (x: bigint) => {
    const neg = x < 0n;
    const a = neg ? -x : x;
    return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
  };
  return { allocated: t(sum), rest: t(total - sum) };
}
