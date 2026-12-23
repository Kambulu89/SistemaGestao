/** Crédito e cobrança (Prompt 11, bloco 11.8): políticas versionadas, juros e desconto só calculados, acções. */

export type CollectionActionKind =
  'REMINDER' | 'CALL' | 'LETTER' | 'VISIT' | 'CREDIT_REVIEW' | 'LEGAL';

export interface PolicyLevel {
  days: number;
  action: CollectionActionKind;
  instructions: string | null;
}

export interface PolicyVersion {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  validFrom: string;
  interestRate: string;
  dayCount: 360 | 365;
  graceDays: number;
  discountRate: string;
  discountDays: number;
  levels: PolicyLevel[];
  source: string;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  createdBy: string | null;
  submittedBy: string | null;
  decidedBy: string | null;
  decisionReason: string | null;
  inForce?: boolean;
  can: { edit: boolean; submit: boolean; decide: boolean };
}

export interface CollectionItem {
  title: {
    id: string;
    legalEntity: { id: string; code: string };
    originRef: string;
    party: string;
    currency: string;
    open: string;
    dueDate: string;
    nextDue: string | null;
    daysOverdue: number;
  };
  policyVersionId: string | null;
  interest: string | null;
  discount: { amount: string; until: string } | null;
  level: { no: number; days: number; action: CollectionActionKind } | null;
}

export interface CollectionActionRow {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  title: { id: string; originRef: string; party: string; currency: string; settled: boolean };
  levelNo: number;
  daysThreshold: number;
  action: CollectionActionKind;
  instructions: string | null;
  dueOn: string;
  status: 'OPEN' | 'DONE' | 'CANCELLED';
  result: string | null;
  closedBy: string | null;
  can: { close: boolean };
}

export const ACTION_LABEL: Record<string, string> = {
  REMINDER: 'Lembrete',
  CALL: 'Telefonema',
  LETTER: 'Carta',
  VISIT: 'Visita',
  CREDIT_REVIEW: 'Revisão do crédito',
  LEGAL: 'Via judicial',
};
export const POLICY_STATUS: Record<string, string> = {
  DRAFT: 'Rascunho',
  SUBMITTED: 'Submetida',
  APPROVED: 'Aprovada',
  REJECTED: 'Recusada',
};
export const ACTION_STATUS: Record<string, string> = {
  OPEN: 'Por fazer',
  DONE: 'Feita',
  CANCELLED: 'Cancelada',
};

export function policyTone(s: string, inForce?: boolean): string {
  if (s === 'APPROVED')
    return inForce ? 'bg-success-soft text-success-text' : 'bg-surface-2 text-muted';
  if (s === 'SUBMITTED') return 'bg-warning-soft text-warning-text';
  if (s === 'REJECTED') return 'bg-danger-soft text-danger-text';
  return 'bg-surface-2 text-muted';
}

/** Problemas dos níveis antes de enviar (a API volta a verificar): dias inteiros positivos e crescentes. */
export function levelIssues(levels: { days: number | string }[]): string[] {
  const out: string[] = [];
  let last = 0;
  levels.forEach((l, i) => {
    const d = Number(l.days);
    if (!Number.isInteger(d) || d < 1)
      out.push(`Nível ${i + 1}: dias de atraso inteiros, 1 ou mais.`);
    else if (d <= last) out.push(`Nível ${i + 1}: os dias têm de crescer de nível para nível.`);
    else last = d;
  });
  return out;
}
