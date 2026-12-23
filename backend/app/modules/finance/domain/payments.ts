import type { ErrorDetail } from '#shared/http/api_error'
import { cents, type Direction, money, requestKey } from '#modules/finance/domain/treasury'

/*
 * Pagamentos e recebimentos (Prompt 11, bloco 11.3): regras puras — validação do pedido e das afectações aos títulos.
 */

export const PAYMENT_METHODS = ['CASH', 'TRANSFER', 'CARD', 'CHEQUE', 'OTHER'] as const
export const PAYMENT_STATUSES = ['PENDING', 'CONFIRMED', 'CANCELLED', 'REVERSED'] as const
export const MAX_ALLOCATIONS = 100

const DATE = /^\d{4}-\d{2}-\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

export function normalizePayment(raw: Record<string, unknown>, today: string) {
  const issues: ErrorDetail[] = []
  const key = requestKey(raw.requestKey, issues)
  const accountId = typeof raw.accountId === 'string' ? raw.accountId : ''
  if (!UUID.test(accountId))
    issues.push({ path: 'accountId', code: 'REQUIRED', message: 'Conta financeira.' })
  const direction = raw.direction as Direction
  if (direction !== 'IN' && direction !== 'OUT')
    issues.push({ path: 'direction', code: 'INVALID', message: 'Recebimento ou pagamento.' })
  const method = raw.method as string
  if (!(PAYMENT_METHODS as readonly unknown[]).includes(method))
    issues.push({ path: 'method', code: 'INVALID', message: 'Meio de pagamento.' })
  const amount = cents(raw.amount)
  if (amount === null || amount <= 0n)
    issues.push({ path: 'amount', code: 'INVALID', message: 'Montante positivo, até 2 casas.' })
  const valueDate = typeof raw.valueDate === 'string' ? raw.valueDate : ''
  if (!DATE.test(valueDate)) issues.push({ path: 'valueDate', code: 'REQUIRED', message: 'Data.' })
  else if (valueDate > today)
    issues.push({ path: 'valueDate', code: 'FUTURE', message: 'A data não pode ser futura.' })
  const reference = text(raw.reference, 60)
  // As origens exigem a referência nos pagamentos e nos recebimentos que não são em numerário.
  if (!reference && (direction === 'OUT' || (method && method !== 'CASH')))
    issues.push({
      path: 'reference',
      code: 'REQUIRED',
      message: 'Referência (transferência, cheque, cartão).',
    })
  const list = Array.isArray(raw.allocations) ? raw.allocations : []
  if (!list.length || list.length > MAX_ALLOCATIONS)
    issues.push({
      path: 'allocations',
      code: 'REQUIRED',
      message: `Afecte a pelo menos um título (até ${MAX_ALLOCATIONS}).`,
    })
  const allocations: { titleId: string; amount: bigint }[] = []
  list.slice(0, MAX_ALLOCATIONS).forEach((x: any, i: number) => {
    const titleId = typeof x?.titleId === 'string' ? x.titleId : ''
    const v = cents(x?.amount)
    if (!UUID.test(titleId))
      issues.push({ path: `allocations.${i}.titleId`, code: 'REQUIRED', message: 'Título.' })
    else if (allocations.some((a) => a.titleId === titleId))
      issues.push({
        path: `allocations.${i}.titleId`,
        code: 'DUPLICATE',
        message: 'Título repetido.',
      })
    if (v === null || v <= 0n)
      issues.push({
        path: `allocations.${i}.amount`,
        code: 'INVALID',
        message: 'Montante positivo.',
      })
    allocations.push({ titleId, amount: v ?? 0n })
  })
  const allocated = allocations.reduce((s, a) => s + a.amount, 0n)
  let advance = 0n
  if (amount !== null && amount > 0n && !issues.some((i) => i.path.startsWith('allocations'))) {
    if (allocated > amount)
      issues.push({
        path: 'allocations',
        code: 'OVER_ALLOCATED',
        message: `As afectações (${money(allocated)}) passam o montante (${money(amount)}).`,
      })
    else if (allocated < amount) {
      if (direction === 'OUT')
        issues.push({
          path: 'amount',
          code: 'UNALLOCATED',
          message: `Um pagamento é todo afectado: faltam ${money(amount - allocated)}.`,
        })
      else if (raw.acceptAdvance !== true)
        issues.push({
          path: 'amount',
          code: 'UNALLOCATED',
          message: `Sobram ${money(amount - allocated)}: afecte-os ou aceite-os como adiantamento do cliente.`,
        })
      else advance = amount - allocated
    }
  }
  return {
    key,
    accountId,
    direction,
    method,
    amount: amount ?? 0n,
    advance,
    valueDate,
    reference,
    notes: text(raw.notes, 300),
    allocations,
    issues,
  }
}

/** Contraparte de um título para agrupar afectações: o terceiro, ou a própria obrigação salarial (sem terceiro). */
export const partyKey = (t: { partner_id: string | null; party_label: string }) =>
  t.partner_id ? `p:${t.partner_id}` : `l:${t.party_label}`
