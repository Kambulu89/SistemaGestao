import type { ErrorDetail } from '#shared/http/api_error'
import { cents, money } from '#modules/finance/domain/treasury'

/*
 * Carteira de títulos (Prompt 11, bloco 11.2): regras puras — calendário das prestações, antiguidade e validação de
 * um novo plano. Dinheiro em cêntimos (bigint).
 */

export const TITLE_KINDS = ['RECEIVABLE', 'PAYABLE'] as const
export type TitleKind = (typeof TITLE_KINDS)[number]
export const ORIGIN_TYPES = ['SALES_INVOICE', 'PROCUREMENT_INVOICE', 'PAYROLL_OBLIGATION'] as const
export type OriginType = (typeof ORIGIN_TYPES)[number]
export const AGING_BUCKETS = ['CURRENT', 'D1_30', 'D31_60', 'D61_90', 'D90_PLUS'] as const
export type AgingBucket = (typeof AGING_BUCKETS)[number]
export const MAX_INSTALLMENTS = 60

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY = 86_400_000

export function daysOverdue(dueDate: string, asOf: string) {
  const d = (Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / DAY
  return d > 0 ? Math.round(d) : 0
}
export function agingBucket(dueDate: string, asOf: string): AgingBucket {
  const d = daysOverdue(dueDate, asOf)
  if (d === 0) return 'CURRENT'
  if (d <= 30) return 'D1_30'
  if (d <= 60) return 'D31_60'
  if (d <= 90) return 'D61_90'
  return 'D90_PLUS'
}

/**
 * Calendário efectivo de um título: o total (valor + ajustes) distribui-se pelas prestações do plano em vigor, pela
 * ordem; se o total mudou depois do plano (nota de crédito ou débito), a diferença fica na última prestação (ou tira-se
 * das últimas). O liquidado abate as prestações mais antigas primeiro.
 */
export function schedule(
  plan: { seq: number; dueDate: string; amount: bigint }[],
  total: bigint,
  settled: bigint,
  asOf: string
) {
  const ordered = [...plan].sort((a, b) => a.seq - b.seq)
  let left = total > 0n ? total : 0n
  let paid = settled
  return ordered.map((p, i) => {
    const amount = i === ordered.length - 1 ? left : p.amount < left ? p.amount : left
    left -= amount
    const applied = paid < amount ? paid : amount
    paid -= applied
    const open = amount - applied
    return {
      seq: p.seq,
      dueDate: p.dueDate,
      amount,
      paid: applied,
      open,
      daysOverdue: open > 0n ? daysOverdue(p.dueDate, asOf) : 0,
      bucket: open > 0n ? agingBucket(p.dueDate, asOf) : null,
    }
  })
}

/** Soma por antiguidade do que está em aberto num calendário. */
export function agingOf(rows: { open: bigint; bucket: AgingBucket | null }[]) {
  const out = Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0n])) as Record<AgingBucket, bigint>
  for (const r of rows) if (r.open > 0n && r.bucket) out[r.bucket] += r.open
  return out
}

/**
 * Novo plano de prestações: 1 a 60, datas crescentes e não anteriores à emissão, montantes positivos que somam o total
 * do título; motivo obrigatório.
 */
export function normalizePlan(
  raw: Record<string, unknown>,
  title: { total: bigint; issueDate: string }
) {
  const issues: ErrorDetail[] = []
  const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 300) : ''
  if (reason.length < 5)
    issues.push({ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' })
  const list = Array.isArray(raw.installments) ? raw.installments : []
  if (!list.length || list.length > MAX_INSTALLMENTS)
    issues.push({
      path: 'installments',
      code: 'INVALID',
      message: `Entre 1 e ${MAX_INSTALLMENTS} prestações.`,
    })
  const out: { seq: number; dueDate: string; amount: bigint }[] = []
  let prev = ''
  list.slice(0, MAX_INSTALLMENTS).forEach((x: any, i: number) => {
    const dueDate = typeof x?.dueDate === 'string' ? x.dueDate : ''
    const amount = cents(x?.amount)
    if (!DATE.test(dueDate))
      issues.push({ path: `installments.${i}.dueDate`, code: 'REQUIRED', message: 'Data.' })
    else if (dueDate < title.issueDate)
      issues.push({
        path: `installments.${i}.dueDate`,
        code: 'BEFORE_ISSUE',
        message: 'Não pode vencer antes da emissão.',
      })
    else if (prev && dueDate <= prev)
      issues.push({
        path: `installments.${i}.dueDate`,
        code: 'ORDER',
        message: 'As datas têm de ser crescentes.',
      })
    if (amount === null || amount <= 0n)
      issues.push({
        path: `installments.${i}.amount`,
        code: 'INVALID',
        message: 'Montante positivo.',
      })
    prev = dueDate || prev
    out.push({ seq: i + 1, dueDate, amount: amount ?? 0n })
  })
  const sum = out.reduce((s, x) => s + x.amount, 0n)
  if (list.length && !issues.some((x) => x.path.startsWith('installments.')) && sum !== title.total)
    issues.push({
      path: 'installments',
      code: 'SUM_MISMATCH',
      message: `As prestações somam ${money(sum)}; o total do título é ${money(title.total)}.`,
    })
  return { reason, installments: out, issues }
}

export const PAYROLL_PARTY: Record<string, string> = {
  NET_PAY: 'Colaboradores — líquido a pagar',
  IRT: 'IRT retido a entregar',
  INSS: 'Segurança social (INSS) a entregar',
  DEDUCTIONS: 'Outros descontos a entregar',
}
