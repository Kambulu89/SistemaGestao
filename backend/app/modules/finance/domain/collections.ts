import type { ErrorDetail } from '#shared/http/api_error'
import { divRound } from '#modules/finance/domain/treasury'
import { daysOverdue } from '#modules/finance/domain/titles'

/*
 * Políticas de cobrança (Prompt 11, bloco 11.8, D-085): regras puras — validação de uma versão, juros de mora e
 * desconto de pronto pagamento (só calculados, nunca cobrados nem concedidos), versão em vigor e níveis atingidos.
 * Dinheiro em cêntimos e taxas com 4 casas em inteiros; nunca `float`.
 */

export const ACTIONS = ['REMINDER', 'CALL', 'LETTER', 'VISIT', 'CREDIT_REVIEW', 'LEGAL'] as const
export type CollectionAction = (typeof ACTIONS)[number]
export const MAX_LEVELS = 10
const RATE_ONE = 10_000n // 4 casas
const DATE = /^\d{4}-\d{2}-\d{2}$/

export interface Level {
  days: number
  action: CollectionAction
  instructions: string | null
}
export interface PolicyTerms {
  interestRate: bigint // percentagem anual × 10 000
  dayCount: 360 | 365
  graceDays: number
  discountRate: bigint // percentagem × 10 000
  discountDays: number
  levels: Level[]
}

const issue = (path: string, code: string, message: string): ErrorDetail => ({
  path,
  code,
  message,
})

/** Percentagem com até 4 casas (texto, vírgula ou ponto) → inteiro × 10 000; `null` se inválida ou fora de 0–100. */
export function rate(raw: unknown): bigint | null {
  if (typeof raw === 'number') raw = String(raw)
  if (typeof raw !== 'string') return null
  const s = raw.trim().replace(',', '.')
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(s)) return null
  const [i, f = ''] = s.split('.')
  const v = BigInt(i) * RATE_ONE + BigInt((f + '0000').slice(0, 4))
  return v > 100n * RATE_ONE ? null : v
}
export const rateText = (v: bigint) =>
  `${v / RATE_ONE}.${(v % RATE_ONE).toString().padStart(4, '0')}`

const int = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null

/** Versão nova: data, taxas, base, tolerância, desconto (taxa e dias juntos), níveis crescentes e fonte. */
export function normalizeVersion(raw: Record<string, unknown>) {
  const issues: ErrorDetail[] = []
  const validFrom = typeof raw.validFrom === 'string' ? raw.validFrom : ''
  if (!DATE.test(validFrom))
    issues.push(issue('validFrom', 'REQUIRED', 'Data de início da versão.'))
  const interestRate = rate(raw.interestRate)
  if (interestRate === null)
    issues.push(issue('interestRate', 'INVALID', 'Juro anual em %, de 0 a 100, até 4 casas.'))
  const dayCount = raw.dayCount === 360 || raw.dayCount === 365 ? raw.dayCount : null
  if (dayCount === null) issues.push(issue('dayCount', 'INVALID', 'Base de dias: 360 ou 365.'))
  const graceDays = int(raw.graceDays, 0, 365)
  if (graceDays === null)
    issues.push(issue('graceDays', 'INVALID', 'Dias de tolerância (0 a 365).'))
  const discountRate = rate(raw.discountRate ?? '0')
  const discountDays = int(raw.discountDays ?? 0, 0, 365)
  if (discountRate === null || discountDays === null)
    issues.push(issue('discountRate', 'INVALID', 'Desconto em % (0 a 100) e dias (0 a 365).'))
  else if ((discountRate === 0n) !== (discountDays === 0))
    issues.push(
      issue(
        'discountDays',
        'INVALID',
        'O desconto precisa da taxa e dos dias (ou nenhum dos dois).'
      )
    )
  const source = typeof raw.source === 'string' ? raw.source.trim().slice(0, 300) : ''
  if (source.length < 5)
    issues.push(issue('source', 'REQUIRED', 'Fonte das condições (contrato, condições gerais…).'))
  const levels: Level[] = []
  if (!Array.isArray(raw.levels) || raw.levels.length > MAX_LEVELS)
    issues.push(issue('levels', 'INVALID', `Níveis de cobrança (até ${MAX_LEVELS}).`))
  else
    raw.levels.forEach((l: any, i: number) => {
      const days = int(l?.days, 1, 3650)
      const action = (ACTIONS as readonly unknown[]).includes(l?.action)
        ? (l.action as CollectionAction)
        : null
      if (days === null || !action)
        issues.push(
          issue(`levels.${i}`, 'INVALID', `Nível ${i + 1}: dias de atraso (1 ou mais) e acção.`)
        )
      else if (levels.length && days <= levels[levels.length - 1].days)
        issues.push(
          issue(
            `levels.${i}`,
            'ORDER',
            `Nível ${i + 1}: os dias têm de crescer de nível para nível.`
          )
        )
      else
        levels.push({
          days,
          action,
          instructions:
            typeof l.instructions === 'string' && l.instructions.trim()
              ? l.instructions.trim().slice(0, 300)
              : null,
        })
    })
  return {
    validFrom,
    source,
    terms: {
      interestRate: interestRate ?? 0n,
      dayCount: (dayCount ?? 365) as 360 | 365,
      graceDays: graceDays ?? 0,
      discountRate: discountRate ?? 0n,
      discountDays: discountDays ?? 0,
      levels,
    } as PolicyTerms,
    issues,
  }
}

/**
 * Juro de mora de uma prestação em aberto: valor × taxa anual × (dias de atraso − tolerância) ÷ base, arredondado ao
 * cêntimo (metade para cima). Sem atraso para lá da tolerância, zero. Juro simples, só calculado.
 */
export function interestFor(open: bigint, overdueDays: number, t: PolicyTerms) {
  const days = overdueDays - t.graceDays
  if (open <= 0n || days <= 0 || t.interestRate === 0n) return 0n
  return divRound(open * t.interestRate * BigInt(days), 100n * RATE_ONE * BigInt(t.dayCount))
}

/** Desconto de pronto pagamento ainda possível à data: dentro dos dias contados da emissão, sobre o em aberto. */
export function discountFor(open: bigint, issueDate: string, asOf: string, t: PolicyTerms) {
  if (open <= 0n || t.discountRate === 0n) return null
  const elapsed = daysOverdue(issueDate, asOf)
  if (elapsed > t.discountDays) return null
  const limit = new Date(`${issueDate}T00:00:00Z`)
  limit.setUTCDate(limit.getUTCDate() + t.discountDays)
  return {
    amount: divRound(open * t.discountRate, 100n * RATE_ONE),
    until: limit.toISOString().slice(0, 10),
  }
}

/** Versão aprovada em vigor numa data: a de início mais recente que não passa a data. */
export function versionAt<T extends { validFrom: string }>(approved: T[], date: string): T | null {
  return (
    [...approved]
      .filter((v) => v.validFrom <= date)
      .sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))[0] ?? null
  )
}

/** Níveis atingidos com o atraso (numerados a partir de 1). */
export function levelsReached(levels: Level[], overdueDays: number) {
  return levels.map((l, i) => ({ ...l, levelNo: i + 1 })).filter((l) => overdueDays >= l.days)
}

/** Termos de uma linha da base. */
export function termsOf(v: any): PolicyTerms {
  return {
    interestRate: rate(String(v.interest_rate)) ?? 0n,
    dayCount: Number(v.day_count) as 360 | 365,
    graceDays: Number(v.grace_days),
    discountRate: rate(String(v.discount_rate)) ?? 0n,
    discountDays: Number(v.discount_days),
    levels: (v.levels as Level[]) ?? [],
  }
}
