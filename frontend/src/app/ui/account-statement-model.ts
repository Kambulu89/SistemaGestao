export type Party = 'customer' | 'supplier';

export interface StatementLine {
  kind: string;
  label: string;
  documentId: string;
  reference: string;
  date: string;
  debit: string;
  credit: string;
  balance: string;
}

export interface StatementGroup {
  legalEntity: { id: string; code: string };
  currency: string;
  opening: string;
  totalDebit: string;
  totalCredit: string;
  closing: string;
  movements: StatementLine[];
}

export interface AccountStatement {
  party: { id: string; code: string; name: string };
  from: string | null;
  to: string | null;
  entities: { id: string; code: string }[];
  groups: StatementGroup[];
}

export interface StatementParams {
  from: string;
  to: string;
  legalEntityId: string;
}

export function statementUrl(
  party: Party,
  id: string,
  p: StatementParams,
  format?: 'csv' | 'xlsx',
) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
  if (format) q.set('format', format);
  const base =
    party === 'customer'
      ? `sales/customers/${id}/statement`
      : `procurement/suppliers/${id}/statement`;
  return q.size ? `${base}?${q}` : base;
}

const LINKS: Record<Party, Record<string, string>> = {
  customer: {
    INVOICE: '/vendas/facturas',
    DEBIT_NOTE: '/vendas/notas',
    CREDIT_NOTE: '/vendas/notas',
    RECEIPT: '/vendas/recebimentos',
    RECEIPT_REVERSAL: '/vendas/recebimentos',
  },
  // Os pagamentos abrem a factura que pagam (o documentId é o da factura).
  supplier: {
    INVOICE: '/compras/facturas',
    CREDIT_NOTE: '/compras/notas-credito',
    PAYMENT: '/compras/facturas',
    PAYMENT_REVERSAL: '/compras/facturas',
    ADVANCE: '/financas/pagamentos',
    ADVANCE_REVERSAL: '/financas/pagamentos',
  },
};

/** Ligação para o documento do movimento; null quando não tem ecrã próprio (reembolsos). */
export function documentLink(party: Party, kind: string, documentId: string): string[] | null {
  const base = LINKS[party][kind];
  return base ? [base, documentId] : null;
}

/** O que o saldo significa: o sinal positivo é o normal de cada conta. */
export function balanceMeaning(party: Party, closing: string) {
  if (/^-?0\.00$/.test(closing)) return 'Conta saldada';
  const negative = closing.startsWith('-');
  if (party === 'customer') return negative ? 'Saldo a favor do cliente' : 'O cliente deve';
  return negative ? 'Saldo a nosso favor' : 'Devemos ao fornecedor';
}
