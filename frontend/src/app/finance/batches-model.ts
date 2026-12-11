/** Instruções e lotes de pagamento (Prompt 11, bloco 11.4): aprovado ≠ executado; execução por contraparte. */

export interface BatchOptions {
  legalEntities: { id: string; code: string; name: string }[];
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

export interface BatchCandidate {
  id: string;
  originType: string;
  originRef: string;
  party: string;
  partyKey: string;
  dueDate: string;
  open: string;
  /** Referência do outro lote activo onde o título já está (não pode entrar neste). */
  inBatch: string | null;
}

export type BatchStatus =
  'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'EXECUTED' | 'REJECTED' | 'CANCELLED';

export interface BatchInstruction {
  titleId: string;
  originType: string;
  originRef: string;
  party: string;
  dueDate: string;
  amount: string;
  titleOpen: string;
  status: 'PENDING' | 'EXECUTED' | 'FAILED';
  paymentId: string | null;
  error: string | null;
}

export interface PaymentBatch {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  account: { id: string; code: string; name: string; kind: string };
  currency: string;
  valueDate: string;
  method: string;
  reference: string;
  description: string | null;
  status: BatchStatus;
  linesCount: number;
  total: string;
  executedCount: number;
  failedCount: number;
  decisionReason: string | null;
  createdBy: string | null;
  createdAt: string;
  submittedBy: string | null;
  submittedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  executedBy: string | null;
  executedAt: string | null;
  can?: {
    edit: boolean;
    submit: boolean;
    approve: boolean;
    reject: boolean;
    execute: boolean;
    cancel: boolean;
  };
  instructions?: BatchInstruction[];
}

export const BATCH_STATUS: Record<BatchStatus, string> = {
  DRAFT: 'Rascunho',
  SUBMITTED: 'Submetido',
  APPROVED: 'Aprovado (por executar)',
  EXECUTED: 'Executado',
  REJECTED: 'Rejeitado',
  CANCELLED: 'Cancelado',
};
export const BATCH_METHOD: Record<string, string> = {
  TRANSFER: 'Transferência',
  CHEQUE: 'Cheque',
  CASH: 'Numerário',
  OTHER: 'Outro',
};
export const INSTRUCTION_STATUS: Record<string, string> = {
  PENDING: 'Por executar',
  EXECUTED: 'Paga',
  FAILED: 'Falhou',
};

export function batchTone(s: string): string {
  if (s === 'EXECUTED') return 'bg-success-soft text-success-text';
  if (s === 'REJECTED' || s === 'CANCELLED') return 'bg-surface-2 text-muted';
  if (s === 'APPROVED') return 'bg-info-soft text-info-text';
  return 'bg-warning-soft text-warning-text';
}

export function instructionTone(s: string): string {
  if (s === 'EXECUTED') return 'bg-success-soft text-success-text';
  if (s === 'FAILED') return 'bg-danger-soft text-danger-text';
  return 'bg-surface-2 text-muted';
}

/**
 * Pagamentos que a execução cria: um por contraparte, com o total das suas instruções (texto decimal, sem vírgula
 * flutuante), pela ordem em que aparecem.
 */
export function paymentsOf(
  lines: { party: string; amount: string }[],
): { party: string; count: number; total: string }[] {
  const out = new Map<string, { party: string; count: number; cents: bigint }>();
  for (const l of lines) {
    const [i, f = ''] = l.amount.split('.');
    const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
    const g = out.get(l.party) ?? { party: l.party, count: 0, cents: 0n };
    g.count++;
    g.cents += c;
    out.set(l.party, g);
  }
  return [...out.values()].map((g) => ({
    party: g.party,
    count: g.count,
    total: `${g.cents / 100n}.${(g.cents % 100n).toString().padStart(2, '0')}`,
  }));
}
