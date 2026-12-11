/** Tesouraria (Prompt 11, bloco 11.1): contas financeiras, caixas, movimentos e transferências. */

export type AccountKind = 'BANK' | 'CASH';
export type Direction = 'IN' | 'OUT';

export interface CashSession {
  id: string;
  version: number;
  status: 'OPEN' | 'CLOSED';
  openedBy: string | null;
  openedById: string;
  openedAt: string;
  openingExpected: string;
  openingCounted: string;
  openingReason: string | null;
  closedBy: string | null;
  closedAt: string | null;
  closingExpected: string | null;
  closingCounted: string | null;
  closingReason: string | null;
}

export interface FinancialAccount {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  branch: { id: string; code: string } | null;
  kind: AccountKind;
  code: string;
  name: string;
  currency: string;
  balance: string;
  allowNegative: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  bank: {
    id: string;
    bankName: string;
    holderName: string;
    identifier: string | null;
    status: string;
  } | null;
  openSession: CashSession | null;
  sessionOpen?: boolean;
  pendingCount?: number;
  can?: {
    edit: boolean;
    openSession: boolean;
    closeSession: boolean;
    move: boolean;
    moveConfirmed: boolean;
  };
}

export interface TreasuryCategory {
  id: string;
  version: number;
  code: string;
  name: string;
  direction: 'IN' | 'OUT' | 'BOTH';
  status: 'ACTIVE' | 'INACTIVE';
}

export interface FinanceEvent {
  id: string;
  version: number;
  transactionId: string;
  event: string;
  sourceRef: string;
  occurredOn: string;
  total: string | null;
  amounts: Record<string, string> | null;
  status: string;
  error: string | null;
  attempts: number;
  entry: { id: string; number: string | null } | null;
}

export interface TreasuryTransaction {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  account: { id: string; code: string; name: string; kind: AccountKind };
  direction: Direction;
  kind: string;
  category: { id: string; code: string; name: string } | null;
  amount: string;
  currency: string;
  valueDate: string;
  reference: string | null;
  description: string;
  counterparty: string | null;
  transferId: string | null;
  reversalOfId: string | null;
  reversedById: string | null;
  cashSessionId: string | null;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED';
  createdBy: string | null;
  createdAt: string;
  confirmedBy: string | null;
  confirmedAt: string | null;
  decisionReason: string | null;
  can?: { confirm: boolean; cancel: boolean; reverse: boolean };
  counterpart?: TreasuryTransaction | null;
  accounting?: FinanceEvent[];
}

export interface TreasuryOptions {
  legalEntities: {
    id: string;
    code: string;
    name: string;
    functionalCurrency: string;
    canManage: boolean;
  }[];
  bankAccounts: {
    id: string;
    legalEntityId: string;
    bankName: string;
    holderName: string;
    identifier: string | null;
    currency: string;
  }[];
  branches: { id: string; code: string; name: string; legalEntityId: string }[];
  categories: { id: string; code: string; name: string; direction: string }[];
}

export const KIND: Record<AccountKind, string> = { BANK: 'Banco', CASH: 'Caixa' };
export const DIRECTION: Record<Direction, string> = { IN: 'Entrada', OUT: 'Saída' };
export const CATEGORY_DIRECTION: Record<string, string> = {
  IN: 'Entradas',
  OUT: 'Saídas',
  BOTH: 'Entradas e saídas',
};
export const TX_KIND: Record<string, string> = {
  OPENING: 'Saldo inicial',
  MANUAL: 'Manual',
  TRANSFER: 'Transferência',
  CASH_DIFFERENCE: 'Diferença de caixa',
  REVERSAL: 'Estorno',
};
export const TX_STATUS: Record<string, string> = {
  PENDING: 'Por confirmar',
  CONFIRMED: 'Confirmado',
  CANCELLED: 'Cancelado',
};
export const EVENT_STATUS: Record<string, string> = {
  PENDING: 'Por enviar',
  POSTED: 'Lançado',
  DRAFTED: 'Lançamento em rascunho',
  FAILED: 'Falhou — repetir',
};

export function txTone(s: string): string {
  if (s === 'CONFIRMED') return 'bg-success-soft text-success-text';
  if (s === 'CANCELLED') return 'bg-surface-2 text-muted';
  return 'bg-warning-soft text-warning-text';
}
export function eventTone(s: string): string {
  if (s === 'POSTED') return 'bg-success-soft text-success-text';
  if (s === 'FAILED') return 'bg-danger-soft text-danger-text';
  return 'bg-warning-soft text-warning-text';
}

/** Montante com sinal pelo sentido (saída negativa), para listas. */
export function signedAmount(direction: Direction, amount: string): string {
  return direction === 'OUT' ? `-${amount}` : amount;
}

/** Diferença entre o contado e o esperado (texto decimal, sem vírgula flutuante); null se o contado é inválido. */
export function countDifference(counted: string, expected: string): string | null {
  const parse = (v: string) => {
    const s = v.trim().replace(',', '.');
    if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
    const neg = s.startsWith('-');
    const [i, f = ''] = s.replace('-', '').split('.');
    const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
    return neg ? -c : c;
  };
  const c = parse(counted);
  const e = parse(expected);
  if (c === null || e === null) return null;
  const d = c - e;
  const a = d < 0n ? -d : d;
  return `${d < 0n ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
}

/** Categorias que servem um sentido. */
export function categoriesFor<T extends { direction: string }>(list: T[], direction: string): T[] {
  return list.filter((c) => c.direction === 'BOTH' || c.direction === direction);
}
