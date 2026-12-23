import type { ErrorDetail } from '#shared/http/api_error'
import { cents, money } from '#modules/finance/domain/treasury'

/*
 * Conciliação bancária (Prompt 11, bloco 11.6): regras puras — critérios explicáveis da conciliação automática,
 * verificação de um grupo manual e resumo banco × tesouraria. Montantes em cêntimos (`bigint`), nunca `float`.
 *
 * A conciliação automática só liga uma linha a um movimento quando a escolha é única nos dois sentidos e se explica
 * por critérios que quem revê consegue conferir: mesmo sentido, montante igual, data dentro da janela da conta e,
 * quando há várias hipóteses, a referência. Tudo o resto fica para revisão (ambíguo) — nada se adivinha.
 */

export interface Rules {
  dateWindowDays: number
  amountTolerance: bigint
}
/** Sem regra gravada: o mais estrito (data e montante exactos). */
export const STRICT_RULES: Rules = { dateWindowDays: 0, amountTolerance: 0n }
export const MAX_WINDOW_DAYS = 31

export interface RecLine {
  id: string
  direction: 'CREDIT' | 'DEBIT'
  amount: bigint
  date: string
  bankReference: string | null
  description: string
}
export interface RecTx {
  id: string
  direction: 'IN' | 'OUT'
  amount: bigint
  date: string
  reference: string | null
}
export interface Criteria {
  amount: string
  dateDiffDays: number
  reference: string | null
}
export interface AutoMatch {
  lineId: string
  transactionId: string
  criteria: Criteria
}
export interface Ambiguity {
  lineId: string
  reason: 'MULTIPLE_CANDIDATES' | 'CONTESTED'
  candidateIds: string[]
}

const issue = (path: string, code: string, message: string): ErrorDetail => ({
  path,
  code,
  message,
})

export function normalizeRules(raw: Record<string, unknown>) {
  const issues: ErrorDetail[] = []
  const w = Number(raw.dateWindowDays)
  if (!Number.isInteger(w) || w < 0 || w > MAX_WINDOW_DAYS)
    issues.push(
      issue(
        'dateWindowDays',
        'INVALID',
        `Janela de datas em dias inteiros, de 0 a ${MAX_WINDOW_DAYS}.`
      )
    )
  const t = cents(raw.amountTolerance)
  if (t === null)
    issues.push(
      issue('amountTolerance', 'INVALID', 'Tolerância de montante (0 ou mais, até 2 casas).')
    )
  return { rules: { dateWindowDays: w, amountTolerance: t ?? 0n } as Rules, issues }
}

/** Sinal do lado do banco: crédito entra, débito sai. */
export const lineSigned = (l: Pick<RecLine, 'direction' | 'amount'>) =>
  l.direction === 'CREDIT' ? l.amount : -l.amount
export const txSigned = (t: Pick<RecTx, 'direction' | 'amount'>) =>
  t.direction === 'IN' ? t.amount : -t.amount
const sameSense = (l: RecLine, t: RecTx) => (l.direction === 'CREDIT') === (t.direction === 'IN')

/** Dias entre duas datas `AAAA-MM-DD` (b − a). */
export function dayDiff(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}

const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * A referência do movimento aparece na linha do banco: igual à referência do banco, ou contida nela ou na descrição
 * (ignorando maiúsculas, espaços e pontuação). Referências com menos de 3 caracteres não contam.
 */
export function referenceMatches(l: RecLine, t: RecTx) {
  const r = norm(t.reference)
  if (r.length < 3) return false
  return norm(l.bankReference).includes(r) || norm(l.description).includes(r)
}

/** Movimentos que podem ser a linha: mesmo sentido, montante igual, data dentro da janela. */
export function exactCandidates(l: RecLine, txs: RecTx[], rules: Rules) {
  return txs.filter(
    (t) =>
      sameSense(l, t) &&
      t.amount === l.amount &&
      Math.abs(dayDiff(l.date, t.date)) <= rules.dateWindowDays
  )
}

/**
 * Candidatos próximos (para revisão, nunca automáticos): mesmo sentido, data dentro da janela e montante diferente
 * dentro da tolerância da conta. A diferença tem de ser explicada (por exemplo, registando a comissão na tesouraria e
 * juntando-a à conciliação).
 */
export function nearCandidates(l: RecLine, txs: RecTx[], rules: Rules) {
  if (rules.amountTolerance <= 0n) return []
  return txs
    .filter((t) => {
      const d = t.amount - l.amount
      return (
        sameSense(l, t) &&
        d !== 0n &&
        (d < 0n ? -d : d) <= rules.amountTolerance &&
        Math.abs(dayDiff(l.date, t.date)) <= rules.dateWindowDays
      )
    })
    .map((t) => ({ transactionId: t.id, difference: money(t.amount - l.amount) }))
}

/**
 * Conciliação automática 1:1. Uma linha liga-se a um movimento quando:
 * - só há um candidato com a referência, e nenhuma outra linha tem esse movimento como candidato com referência; ou
 * - não há candidatos com referência, só há um candidato, e nenhuma outra linha o tem como candidato.
 * O resto com candidatos é ambíguo (para revisão); sem candidatos fica por conciliar.
 */
export function autoMatch(lines: RecLine[], txs: RecTx[], rules: Rules) {
  const cand = new Map<string, RecTx[]>()
  const refCand = new Map<string, RecTx[]>()
  const byTx = new Map<string, string[]>()
  const byTxRef = new Map<string, string[]>()
  const push = (m: Map<string, string[]>, k: string, v: string) =>
    m.set(k, [...(m.get(k) ?? []), v])
  for (const l of lines) {
    const c = exactCandidates(l, txs, rules)
    const r = c.filter((t) => referenceMatches(l, t))
    cand.set(l.id, c)
    refCand.set(l.id, r)
    for (const t of c) push(byTx, t.id, l.id)
    for (const t of r) push(byTxRef, t.id, l.id)
  }
  const matches: AutoMatch[] = []
  const ambiguous: Ambiguity[] = []
  for (const l of lines) {
    const c = cand.get(l.id)!
    if (!c.length) continue
    const r = refCand.get(l.id)!
    let chosen: RecTx | null = null
    let byRef = false
    if (r.length === 1) {
      chosen = r[0]
      byRef = true
    } else if (r.length === 0 && c.length === 1) chosen = c[0]
    if (!chosen) {
      ambiguous.push({
        lineId: l.id,
        reason: 'MULTIPLE_CANDIDATES',
        candidateIds: (r.length ? r : c).map((t) => t.id),
      })
      continue
    }
    const rivals = (byRef ? byTxRef : byTx).get(chosen.id)!
    if (rivals.length > 1) {
      ambiguous.push({ lineId: l.id, reason: 'CONTESTED', candidateIds: c.map((t) => t.id) })
      continue
    }
    matches.push({
      lineId: l.id,
      transactionId: chosen.id,
      criteria: {
        amount: money(l.amount),
        dateDiffDays: dayDiff(l.date, chosen.date),
        reference: byRef ? chosen.reference : null,
      },
    })
  }
  return { matches, ambiguous }
}

/**
 * Grupo manual: pelo menos dois itens; somas com sinal iguais; 1:N (uma linha com vários movimentos, ou vários
 * movimentos com uma linha), nunca N:M. Também se aceita um só lado a somar zero (um estorno e o original, ou um
 * débito e o crédito que o anula no banco).
 */
export function checkGroup(lines: RecLine[], txs: RecTx[]): ErrorDetail[] {
  const issues: ErrorDetail[] = []
  if (lines.length + txs.length < 2)
    issues.push(
      issue('items', 'TOO_FEW', 'Escolha pelo menos uma linha do extracto e um movimento.')
    )
  if (lines.length > 1 && txs.length > 1)
    issues.push(
      issue(
        'items',
        'MANY_TO_MANY',
        'Uma conciliação liga uma linha a vários movimentos ou vários movimentos a uma linha, não vários a vários.'
      )
    )
  const lt = lines.reduce((s, l) => s + lineSigned(l), 0n)
  const tt = txs.reduce((s, t) => s + txSigned(t), 0n)
  if (lt !== tt)
    issues.push(
      issue(
        'items',
        'UNBALANCED',
        `O extracto soma ${money(lt)} e os movimentos ${money(tt)}: a diferença (${money(lt - tt)}) tem de ser explicada antes de conciliar.`
      )
    )
  return issues
}

export interface SummaryInput {
  /** Saldo inicial do primeiro extracto importado e saldo final do último. */
  bankOpening: bigint
  bankClosing: bigint
  /** Saldo da tesouraria (confirmados) antes do primeiro extracto e até ao fim do último. */
  bookOpening: bigint
  bookClosing: bigint
  /** Somas com sinal do que está por conciliar no período dos extractos. */
  unreconciledLines: bigint
  unreconciledTransactions: bigint
}

/**
 * Resumo da conciliação no período coberto pelos extractos:
 * - diferença inicial = saldo inicial do banco − saldo da tesouraria antes do primeiro extracto;
 * - movimento do banco por explicar = linhas por conciliar; movimento da tesouraria por explicar = movimentos por
 *   conciliar;
 * - diferença por explicar = (variação do banco − linhas por conciliar) − (variação da tesouraria − movimentos por
 *   conciliar). Zero quando tudo o que foi conciliado se compensa; diferente de zero aponta conciliações que atravessam
 *   o período ou movimentos fora dele.
 */
export function reconciliationSummary(i: SummaryInput) {
  const bankChange = i.bankClosing - i.bankOpening
  const bookChange = i.bookClosing - i.bookOpening
  return {
    bankOpening: money(i.bankOpening),
    bankClosing: money(i.bankClosing),
    bookOpening: money(i.bookOpening),
    bookClosing: money(i.bookClosing),
    openingDifference: money(i.bankOpening - i.bookOpening),
    closingDifference: money(i.bankClosing - i.bookClosing),
    unreconciledLines: money(i.unreconciledLines),
    unreconciledTransactions: money(i.unreconciledTransactions),
    unexplained: money(
      bankChange - i.unreconciledLines - (bookChange - i.unreconciledTransactions)
    ),
  }
}
