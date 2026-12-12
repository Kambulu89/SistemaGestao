/** Extractos bancários (Prompt 11, bloco 11.5): formato documentado `SG-EXTRACTO-1`, conferido e contínuo. */

export interface StatementAccount {
  id: string;
  legalEntity: { id: string; code: string };
  code: string;
  name: string;
  currency: string;
  lastPeriodTo: string | null;
  lastClosingBalance: string | null;
}

export interface StatementOptions {
  format: string;
  accounts: StatementAccount[];
}

export interface StatementIssue {
  path: string;
  code: string;
  message: string;
}

export interface StatementLine {
  lineNo: number;
  bookingDate: string;
  valueDate: string | null;
  direction: 'CREDIT' | 'DEBIT';
  amount: string;
  description: string;
  bankReference: string | null;
  counterparty: string | null;
}

export interface StatementPreview {
  currency: string | null;
  number: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  openingBalance: string | null;
  closingBalance: string | null;
  totalCredits: string;
  totalDebits: string;
  linesCount: number;
  issues: StatementIssue[];
  lines: StatementLine[];
}

export interface BankStatement {
  id: string;
  version: number;
  legalEntity: { id: string; code: string };
  account: { id: string; code: string; name: string };
  currency: string;
  number: string | null;
  periodFrom: string;
  periodTo: string;
  openingBalance: string;
  closingBalance: string;
  totalCredits: string;
  totalDebits: string;
  linesCount: number;
  format: string;
  fileName: string;
  fileSha256: string;
  status: 'IMPORTED' | 'CANCELLED';
  cancelReason: string | null;
  createdBy: string | null;
  createdAt: string;
  cancelledBy: string | null;
  cancelledAt: string | null;
  can?: { cancel: boolean };
}

export const STATEMENT_STATUS: Record<string, string> = {
  IMPORTED: 'Importado',
  CANCELLED: 'Anulado',
};
export const LINE_DIRECTION: Record<string, string> = { CREDIT: 'Crédito', DEBIT: 'Débito' };

export function statementTone(s: string): string {
  return s === 'IMPORTED' ? 'bg-success-soft text-success-text' : 'bg-surface-2 text-muted';
}

/** Dia seguinte (AAAA-MM-DD), sem fuso horário. */
export function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** O que o próximo extracto da conta tem de trazer para continuar a cadeia (ou null se é o primeiro). */
export function nextStatement(a: StatementAccount): { from: string; opening: string } | null {
  return a.lastPeriodTo && a.lastClosingBalance
    ? { from: nextDay(a.lastPeriodTo), opening: a.lastClosingBalance }
    : null;
}

/** Modelo do ficheiro para a conta escolhida (metadados preenchidos com o que já se sabe). */
export function statementTemplate(a: StatementAccount | null): string {
  const next = a ? nextStatement(a) : null;
  return [
    '#formato;SG-EXTRACTO-1',
    `#moeda;${a?.currency ?? 'AOA'}`,
    '#numero;',
    `#de;${next?.from ?? 'AAAA-MM-DD'}`,
    '#ate;AAAA-MM-DD',
    `#saldo_inicial;${next?.opening ?? '0.00'}`,
    '#saldo_final;0.00',
    'data;data_valor;descricao;referencia;contraparte;montante',
    '',
  ].join('\r\n');
}

/** Linha do ficheiro de um problema (`file.12` → 12), para ordenar e mostrar. */
export function issueRow(i: StatementIssue): number | null {
  const m = /^file\.(\d+)$/.exec(i.path);
  return m ? Number(m[1]) : null;
}
