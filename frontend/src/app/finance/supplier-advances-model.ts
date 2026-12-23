/** Adiantamentos a fornecedores (Prompt 11, bloco 11.7c): pagos sem factura e aplicados depois às facturas. */

export interface SupplierAdvance {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  supplier: { id: string; label: string };
  paymentId: string;
  account: string;
  reference: string | null;
  paidOn: string;
  currency: string;
  amount: string;
  applied: string;
  balance: string;
  status: 'OPEN' | 'REVERSED';
  can?: { apply: boolean };
  applications?: {
    titleId: string;
    originRef: string;
    amount: string;
    at: string;
    by: string | null;
  }[];
  openInvoices?: { titleId: string; originRef: string; dueDate: string; open: string }[];
}

export const ADVANCE_STATUS: Record<string, string> = { OPEN: 'Em aberto', REVERSED: 'Estornado' };

export function advanceTone(a: Pick<SupplierAdvance, 'status' | 'balance'>): string {
  if (a.status === 'REVERSED') return 'bg-surface-2 text-muted';
  return a.balance === '0.00'
    ? 'bg-success-soft text-success-text'
    : 'bg-warning-soft text-warning-text';
}

const toCents = (v: string) => {
  const s = v.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
};

/**
 * Valor que se pode aplicar a uma factura (texto decimal, sem vírgula flutuante): o menor entre o saldo do
 * adiantamento e o em aberto da factura; null se o valor pedido é inválido ou passa um deles.
 */
export function applicable(balance: string, open: string, wanted?: string): string | null {
  const b = toCents(balance) ?? 0n;
  const o = toCents(open) ?? 0n;
  const max = b < o ? b : o;
  const w = wanted === undefined || wanted.trim() === '' ? max : toCents(wanted);
  if (w === null || w <= 0n || w > max) return null;
  return `${w / 100n}.${(w % 100n).toString().padStart(2, '0')}`;
}
