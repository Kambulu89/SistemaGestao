/** Conciliação bancária (Prompt 11, bloco 11.6): linhas dos extractos × movimentos confirmados da tesouraria. */

export interface ReconAccount {
  id: string;
  code: string;
  name: string;
  currency: string;
  status: string;
  balance: string;
  legalEntity: { id: string; code: string };
  lastStatementTo: string | null;
  unreconciledLines: number;
  pendingReceipts: number;
}

export interface ReconRules {
  configured: boolean;
  version: number | null;
  dateWindowDays: number;
  amountTolerance: string;
}

export interface ReconCriteria {
  amount?: string;
  dateDiffDays?: number;
  reference?: string | null;
  dateWindowDays?: number;
  manual?: boolean;
  lines?: number;
  transactions?: number;
  executedReceipts?: number;
}

export interface ReconLine {
  id: string;
  statementId: string;
  statementNumber: string | null;
  lineNo: number;
  bookingDate: string;
  valueDate: string | null;
  direction: 'CREDIT' | 'DEBIT';
  amount: string;
  description: string;
  bankReference: string | null;
  counterparty: string | null;
  proposal?: { transactionId: string; criteria: ReconCriteria } | null;
  ambiguity?: { reason: 'MULTIPLE_CANDIDATES' | 'CONTESTED'; candidateIds: string[] } | null;
  candidates?: string[];
  near?: { transactionId: string; difference: string }[];
}

export interface ReconTx {
  id: string;
  kind: string;
  direction: 'IN' | 'OUT';
  amount: string;
  valueDate: string;
  reference: string | null;
  description: string;
  counterparty: string | null;
}

export interface PendingReceipt {
  id: string;
  version: number;
  partyLabel: string;
  amount: string;
  valueDate: string;
  method: string;
  reference: string | null;
  createdBy: string | null;
  canExecute: boolean;
}

export interface ReconSummary {
  periodFrom: string;
  periodTo: string;
  bankOpening: string;
  bankClosing: string;
  bookOpening: string;
  bookClosing: string;
  openingDifference: string;
  closingDifference: string;
  unreconciledLines: string;
  unreconciledTransactions: string;
  unexplained: string;
}

export interface ReconWorkspace {
  account: Omit<ReconAccount, 'lastStatementTo' | 'unreconciledLines' | 'pendingReceipts'>;
  rules: ReconRules;
  summary: ReconSummary | null;
  lines: { total: number; items: ReconLine[] };
  transactions: { total: number; items: ReconTx[] };
  pendingReceipts: PendingReceipt[];
  can: { manage: boolean };
}

export interface Reconciliation {
  id: string;
  version: number;
  account: { id: string; code: string; name: string };
  legalEntityId: string;
  method: 'AUTO' | 'MANUAL';
  criteria: ReconCriteria;
  total: string;
  linesCount: number;
  transactionsCount: number;
  note: string | null;
  status: 'ACTIVE' | 'UNDONE';
  undoReason: string | null;
  createdBy: string | null;
  createdAt: string;
  undoneBy: string | null;
  undoneAt: string | null;
  can?: { undo: boolean };
  lines?: ReconLine[];
  transactions?: ReconTx[];
}

export interface AutoResult {
  matched: number;
  ambiguous: number;
  unmatched: number;
  reconciliationIds: string[];
}

export const RECON_STATUS: Record<string, string> = { ACTIVE: 'Activa', UNDONE: 'Desfeita' };
export const RECON_METHOD: Record<string, string> = { AUTO: 'Automática', MANUAL: 'Manual' };

export function reconTone(s: string): string {
  return s === 'ACTIVE' ? 'bg-success-soft text-success-text' : 'bg-surface-2 text-muted';
}

const toCents = (v: string) => {
  const s = v.trim();
  const neg = s.startsWith('-');
  const [i, f = ''] = s.replace('-', '').split('.');
  const c = BigInt(i || '0') * 100n + BigInt((f + '00').slice(0, 2));
  return neg ? -c : c;
};
const fromCents = (x: bigint) => {
  const neg = x < 0n;
  const a = neg ? -x : x;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
};

/** Montante do lado do banco com sinal (crédito entra, débito sai). */
export const lineSigned = (l: Pick<ReconLine, 'direction' | 'amount'>) =>
  l.direction === 'DEBIT' ? `-${l.amount}` : l.amount;
/** Montante do lado da tesouraria com sinal. */
export const txSigned = (t: Pick<ReconTx, 'direction' | 'amount'>) =>
  t.direction === 'OUT' ? `-${t.amount}` : t.amount;

export type SelectionState = 'empty' | 'too-few' | 'many-to-many' | 'unbalanced' | 'ready';

/**
 * Somas da selecção (texto decimal, sem vírgula flutuante) e se a conciliação pode ser feita: pelo menos dois itens,
 * 1:N (nunca vários a vários) e as duas somas iguais. É a mesma regra que a API aplica — aqui só orienta quem concilia.
 */
export function selectionTotals(lines: ReconLine[], txs: (ReconTx | PendingReceipt)[]) {
  const lt = lines.reduce((s, l) => s + toCents(lineSigned(l)), 0n);
  const tt = txs.reduce((s, t) => s + toCents('direction' in t ? txSigned(t) : t.amount), 0n);
  const count = lines.length + txs.length;
  let state: SelectionState = 'ready';
  if (!count) state = 'empty';
  else if (count < 2) state = 'too-few';
  else if (lines.length > 1 && txs.length > 1) state = 'many-to-many';
  else if (lt !== tt) state = 'unbalanced';
  return {
    lines: fromCents(lt),
    transactions: fromCents(tt),
    difference: fromCents(lt - tt),
    state,
  };
}

/** Explicação legível dos critérios de uma conciliação (o que quem revê pode conferir). */
export function criteriaText(c: ReconCriteria): string {
  if (c.manual) {
    const parts = [
      `${c.lines ?? 0} ${c.lines === 1 ? 'linha' : 'linhas'} = ${c.transactions ?? 0} ${c.transactions === 1 ? 'movimento' : 'movimentos'}`,
    ];
    if (c.executedReceipts)
      parts.push(
        `${c.executedReceipts} ${c.executedReceipts === 1 ? 'recebimento executado' : 'recebimentos executados'} ao conciliar`,
      );
    return `Manual: ${parts.join('; ')}.`;
  }
  const parts = [`montante igual (${c.amount})`];
  const d = c.dateDiffDays ?? 0;
  parts.push(
    d === 0
      ? 'mesma data'
      : `${Math.abs(d)} ${Math.abs(d) === 1 ? 'dia' : 'dias'} de diferença${
          c.dateWindowDays !== undefined ? ` (janela de ${c.dateWindowDays})` : ''
        }`,
  );
  if (c.reference) parts.push(`referência ${c.reference}`);
  return `Automática: ${parts.join(', ')}.`;
}

export const AMBIGUITY: Record<string, string> = {
  MULTIPLE_CANDIDATES: 'Vários movimentos possíveis',
  CONTESTED: 'Outra linha disputa o mesmo movimento',
};
