/** Orçamentos (Prompt 11, bloco 11.9a): orçamento por entidade e exercício, versões com ciclo e linhas mensais. */

export type VersionStatus =
  'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'ACTIVE' | 'SUPERSEDED' | 'CLOSED';

export interface Overrun {
  kind: 'COST_CENTER' | 'ACCOUNT';
  id: string;
  label: string;
  budgeted: string;
  consumed: string;
  shortfall: string;
}

export interface BudgetVersion {
  id: string;
  version: number;
  budgetId: string;
  number: number;
  basedOnNumber: number | null;
  reason: string | null;
  currency: string;
  control: 'BLOCK' | 'WARN';
  status: VersionStatus;
  expenseTotal: string;
  revenueTotal: string;
  lineCount: number;
  createdBy: string | null;
  createdAt: string | null;
  submittedBy: string | null;
  submittedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  activationOverruns: Overrun[] | null;
  endedAt: string | null;
  can: { edit: boolean; submit: boolean; discard: boolean; decide: boolean; activate: boolean };
}

export interface BudgetLine {
  id: string;
  account: { id: string; code: string; name: string; nature: 'EXPENSE' | 'REVENUE' };
  costCenter: { id: string; code: string; name: string } | null;
  period: { id: string; number: number; name: string };
  amount: string;
}

export interface BudgetVersionDetail extends BudgetVersion {
  budget: { id: string; code: string; status: 'OPEN' | 'CLOSED' };
  lines: BudgetLine[];
}

export interface Budget {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  fiscalYear: { id: string; code: string; startDate: string; endDate: string };
  code: string;
  name: string;
  status: 'OPEN' | 'CLOSED';
  activeVersionId: string | null;
  closedBy: string | null;
  closedAt: string | null;
  closeReason: string | null;
  can: { manage: boolean; close: boolean; revise?: boolean };
}

export interface BudgetDetail extends Budget {
  versions: BudgetVersion[];
  can: { manage: boolean; close: boolean; revise: boolean };
}

export interface BudgetListRow extends Budget {
  active: {
    id: string;
    number: number;
    expenseTotal: string;
    revenueTotal: string;
    control: string;
    currency: string;
  } | null;
  inProgress: { id: string; number: number; status: VersionStatus } | null;
}

export interface BudgetPeriod {
  id: string;
  number: number;
  name: string;
  startDate: string;
  endDate: string;
}

export interface BudgetOptions {
  legalEntity: { id: string; code: string; name: string; currency: string };
  canManage: boolean;
  fiscalYears: {
    id: string;
    code: string;
    startDate: string;
    endDate: string;
    status: string;
    periods: BudgetPeriod[];
  }[];
  accounts: {
    id: string;
    code: string;
    name: string;
    nature: 'EXPENSE' | 'REVENUE';
    requiresCostCenter: boolean;
  }[];
  costCenters: { id: string; code: string; name: string }[];
}

export const BUDGET_STATUS: Record<string, string> = { OPEN: 'Aberto', CLOSED: 'Fechado' };
export const VERSION_STATUS: Record<string, string> = {
  DRAFT: 'Rascunho',
  SUBMITTED: 'Submetida',
  APPROVED: 'Aprovada (por activar)',
  REJECTED: 'Recusada',
  ACTIVE: 'Activa',
  SUPERSEDED: 'Substituída',
  CLOSED: 'Fechada',
};
export const CONTROL_LABEL: Record<string, string> = {
  BLOCK: 'Bloqueia o que passa a dotação',
  WARN: 'Avisa e deixa passar',
};

export function versionTone(s: string): string {
  if (s === 'ACTIVE') return 'bg-success-soft text-success-text';
  if (s === 'SUBMITTED' || s === 'APPROVED') return 'bg-warning-soft text-warning-text';
  if (s === 'REJECTED') return 'bg-danger-soft text-danger-text';
  return 'bg-surface-2 text-muted';
}

/** Texto decimal (vírgula ou ponto, sem sinal, até 2 casas) → cêntimos; vazio é zero; `null` se inválido. */
export function toCents(v: string | null | undefined): bigint | null {
  const s = (v ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!s) return 0n;
  if (!/^\d{1,16}(\.\d{1,2})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
}
export function fromCents(c: bigint): string {
  return `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;
}

/** Uma linha da grelha: conta × centro de custo com um valor por período (pela ordem dos períodos). */
export interface GridRow {
  accountId: string;
  costCenterId: string | null;
  amounts: string[];
}

/** Linhas guardadas → grelha (conta × centro de custo), ordenada como a API a devolve. */
export function toGrid(lines: BudgetLine[], periods: BudgetPeriod[]): GridRow[] {
  const index = new Map(periods.map((p, i) => [p.id, i]));
  const rows = new Map<string, GridRow>();
  for (const l of lines) {
    const key = `${l.account.id}|${l.costCenter?.id ?? ''}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        accountId: l.account.id,
        costCenterId: l.costCenter?.id ?? null,
        amounts: periods.map(() => ''),
      };
      rows.set(key, row);
    }
    const i = index.get(l.period.id);
    if (i !== undefined) row.amounts[i] = l.amount;
  }
  return [...rows.values()];
}

/** Grelha → linhas para a API (sem as vazias e a zero); `issues` lista valores inválidos e linhas repetidas. */
export function fromGrid(rows: GridRow[], periods: BudgetPeriod[]) {
  const issues: string[] = [];
  const lines: {
    accountId: string;
    costCenterId: string | null;
    periodId: string;
    amount: string;
  }[] = [];
  const seen = new Set<string>();
  rows.forEach((r, ri) => {
    const key = `${r.accountId}|${r.costCenterId ?? ''}`;
    if (!r.accountId) issues.push(`Linha ${ri + 1}: escolha a conta.`);
    else if (seen.has(key))
      issues.push(`Linha ${ri + 1}: a mesma conta e centro de custo já estão noutra linha.`);
    seen.add(key);
    r.amounts.forEach((a, pi) => {
      const c = toCents(a);
      if (c === null) issues.push(`Linha ${ri + 1}, ${periods[pi]?.name}: valor inválido.`);
      else if (c > 0n && r.accountId)
        lines.push({
          accountId: r.accountId,
          costCenterId: r.costCenterId,
          periodId: periods[pi].id,
          amount: fromCents(c),
        });
    });
  });
  return { issues, lines };
}

/** Total de uma linha da grelha (valores inválidos contam zero). */
export function rowTotal(r: GridRow): string {
  return fromCents(r.amounts.reduce((s, a) => s + (toCents(a) ?? 0n), 0n));
}

/* ------------------------------------------------------------------ execução e reconciliação (11.9b) */

export interface ExecutionReport {
  budget: {
    id: string;
    code: string;
    name: string;
    status: string;
    legalEntity: { id: string; code: string };
    fiscalYear: { id: string; code: string; startDate: string; endDate: string };
  };
  version: { id: string; number: number; status: string; currency: string; control: string };
  periods: { id: string; number: number; name: string }[];
  accounts: {
    account: { id: string; code: string; name: string; nature: string };
    costCenter: { id: string; code: string; name: string } | null;
    nature: 'EXPENSE' | 'REVENUE';
    budget: string[];
    actual: string[];
    totals: { budget: string; actual: string; variance: string };
  }[];
  costCenters: {
    costCenter: { id: string; code: string; name: string };
    budget: string[];
    committed: string[];
    inTransit: string[];
    actual: string[];
    totals: {
      budget: string;
      committed: string;
      inTransit: string;
      actual: string;
      available: string;
      variance: string;
    };
  }[];
  withoutCostCenter: {
    account: { id: string; code: string; name: string };
    totals: { budget: string; actual: string; available: string };
  }[];
  totals: {
    expenseBudget: string;
    expenseActual: string;
    committed: string;
    inTransit: string;
    expenseAvailable: string;
    revenueBudget: string;
    revenueActual: string;
    revenueVariance: string;
  };
}

export interface ReconciliationDocument {
  type: 'INVOICE' | 'CREDIT_NOTE';
  id: string;
  ref: string | null;
  date: string;
  costCenter: { id: string; code: string; name: string };
  actual: string;
  expensePart: string;
  stockPart: string;
  accountingStatus: string;
  ledger: { withCostCenter: string; withoutCostCenter: string; otherCostCenter: string };
  flags: string[];
}

export interface BudgetReconciliation {
  budget: { id: string; code: string; legalEntity: { id: string; code: string } };
  rulesWithoutCostCenter: {
    ruleId: string;
    code: string;
    name: string;
    source: string;
    event: string;
    lines: { lineNo: number; accountCode: string; accountName: string; amountKey: string }[];
  }[];
  documents: ReconciliationDocument[];
  stock: {
    costCenter: { id: string; code: string; name: string };
    purchased: string;
    issuedToCostCenter: string;
  }[];
  summary: {
    documents: number;
    inTransit: number;
    postedWithoutCostCenter: number;
    expenseDiffers: number;
  };
}

export const DOC_TYPE: Record<string, string> = {
  INVOICE: 'Factura',
  CREDIT_NOTE: 'Nota de crédito',
};
export const ACCOUNTING_STATUS: Record<string, string> = {
  NONE: 'Sem evento',
  PENDING: 'Pendente',
  FAILED: 'Falhado',
  DRAFTED: 'Em rascunho',
  POSTED: 'Contabilizado',
  REVERSED: 'Estornado',
};
export const FLAG_LABEL: Record<string, string> = {
  IN_TRANSIT: 'Em trânsito (ainda não está no razão)',
  REVERSED: 'Lançamento estornado',
  POSTED_WITHOUT_COST_CENTER: 'Contabilizado sem este centro de custo',
  EXPENSE_DIFFERS: 'Gasto no razão diferente do documento',
  STOCK: 'Bens em stock: contam quando saem do armazém',
};
export function flagTone(f: string): string {
  if (f === 'POSTED_WITHOUT_COST_CENTER' || f === 'EXPENSE_DIFFERS')
    return 'bg-danger-soft text-danger-text';
  if (f === 'IN_TRANSIT' || f === 'REVERSED') return 'bg-warning-soft text-warning-text';
  return 'bg-surface-2 text-muted';
}

/** Valor negativo (texto decimal da API): para destacar o disponível abaixo de zero. */
export const isNegative = (v: string | null | undefined) => !!v && v.startsWith('-');

/* ------------------------------------------------------------------ controlo das Compras (11.9c) */

export interface BudgetSettings {
  legalEntity: { id: string; code: string };
  missingBudgetPolicy: 'ALLOW' | 'WARN' | 'BLOCK';
  version: number;
  canManage: boolean;
}
export const MISSING_POLICY: Record<string, string> = {
  ALLOW: 'Deixar passar (como até aqui)',
  WARN: 'Deixar passar e registar o aviso',
  BLOCK: 'Recusar o compromisso',
};
