/** Reembolsos ao cliente pagos pelas Finanças (Prompt 11, bloco 11.7b): registados nas Vendas, pagos aqui. */

export interface RefundAccount {
  id: string;
  code: string;
  name: string;
  kind: string;
  balance: string;
}

export interface PendingRefund {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  customer: string;
  currency: string;
  amount: string;
  method: string;
  reference: string | null;
  refundDate: string;
  origin: { kind: 'CREDIT_NOTE' | 'ADVANCE'; id: string; number: string };
  createdBy: string | null;
  can: { execute: boolean };
  accounts: RefundAccount[];
}

export const REFUND_ORIGIN: Record<string, string> = {
  CREDIT_NOTE: 'Crédito de nota',
  ADVANCE: 'Adiantamento',
};

/** Ligação ao documento de origem nas Vendas. */
export function originLink(o: PendingRefund['origin']): string[] {
  return o.kind === 'CREDIT_NOTE' ? ['/vendas/notas', o.id] : ['/vendas/recebimentos', o.id];
}

/** Contas com saldo suficiente para o reembolso (comparação em cêntimos, sem vírgula flutuante). */
export function payableFrom(r: Pick<PendingRefund, 'amount' | 'accounts'>): RefundAccount[] {
  const c = (v: string) => {
    const neg = v.startsWith('-');
    const [i, f = ''] = v.replace('-', '').split('.');
    const x = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
    return neg ? -x : x;
  };
  return r.accounts.filter((a) => c(a.balance) >= c(r.amount));
}
