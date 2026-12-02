import { divRound, scaledText } from '#modules/sales/domain/pricing'

/*
 * Integração contabilística de Vendas (10.12) — regras puras. Montantes na moeda funcional (2 casas), sempre
 * equilibrados por construção: o valor a receber é a soma das partes convertidas (nunca convertido à parte), e nas
 * liquidações a diferença de câmbio fecha o lançamento.
 *
 * Chaves (as regras de contabilização da empresa escolhem as contas; nada é pré-configurado):
 *  - factura / nota de débito / nota de crédito: `revenue_goods`, `revenue_services`, `revenue`, `tax`, `tax_<código>`
 *    (um por imposto activo, 0 quando não se aplica), `withholding`, `wht_<código>`, `receivable`;
 *  - recebimento: `received`, `received_<meio>`, `receivable`, `advance`, `fx_gain`, `fx_loss`;
 *  - uso de adiantamento: `advance`, `receivable`, `fx_gain`, `fx_loss`;
 *  - reembolso: `receivable`, `paid`, `paid_<meio>`, `fx_gain`, `fx_loss`.
 */

export const ACCOUNTING_SOURCE = 'SALES'
export const METHODS = ['cash', 'transfer', 'card', 'cheque', 'other'] as const
const RATE_ONE = 10n ** 10n

export const money = (v: bigint) => scaledText(v, 2)
/** Converte para a moeda funcional (câmbio com 10 casas). */
export const toFunctional = (cents: bigint, rate: bigint) => divRound(cents * rate, RATE_ONE)
/** Chave de um código (minúsculas, só letras/dígitos/_), até 40 caracteres. */
export const codeKey = (prefix: string, code: string) =>
  `${prefix}_${code.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`.slice(0, 40)

export interface DocumentLine {
  net: bigint
  isStock: boolean
}
export interface DocumentTax {
  code: string
  kind: 'TAX' | 'WITHHOLDING'
  amount: bigint
  applied: boolean
}

/** Factura, nota de débito ou nota de crédito: receita, impostos por código, retenções e valor a receber. */
export function documentAmounts(
  lines: DocumentLine[],
  taxes: DocumentTax[],
  rate: bigint,
  allCodes: { code: string; kind: 'TAX' | 'WITHHOLDING' }[]
) {
  let goods = 0n
  let services = 0n
  for (const l of lines) {
    const f = toFunctional(l.net, rate)
    if (l.isStock) goods += f
    else services += f
  }
  const amounts: Record<string, string> = {}
  for (const c of allCodes) amounts[codeKey(c.kind === 'TAX' ? 'tax' : 'wht', c.code)] = '0.00'
  let tax = 0n
  let wht = 0n
  const byKey = new Map<string, bigint>()
  for (const t of taxes) {
    if (t.kind === 'WITHHOLDING' && !t.applied) continue
    const f = toFunctional(t.amount, rate)
    const k = codeKey(t.kind === 'TAX' ? 'tax' : 'wht', t.code)
    byKey.set(k, (byKey.get(k) ?? 0n) + f)
    if (t.kind === 'TAX') tax += f
    else wht += f
  }
  for (const [k, v] of byKey) amounts[k] = money(v)
  const receivable = goods + services + tax - wht
  Object.assign(amounts, {
    revenue_goods: money(goods),
    revenue_services: money(services),
    revenue: money(goods + services),
    tax: money(tax),
    withholding: money(wht),
    receivable: money(receivable),
  })
  return { total: goods + services + tax, amounts }
}

/** Diferença de câmbio de uma liquidação: o que entrou/saiu ao câmbio do dia contra o que saldou ao câmbio original. */
function fx(day: bigint, original: bigint) {
  return {
    fx_gain: money(day > original ? day - original : 0n),
    fx_loss: money(original > day ? original - day : 0n),
  }
}

/** Recebimento confirmado: entrada (câmbio do dia), facturas saldadas (câmbio de cada factura) e adiantamento. */
export function receiptAmounts(p: {
  amount: bigint
  method: string
  dayRate: bigint
  cleared: { amount: bigint; rate: bigint }[]
  advance: bigint
}) {
  const received = toFunctional(p.amount, p.dayRate)
  const receivable = p.cleared.reduce((s, c) => s + toFunctional(c.amount, c.rate), 0n)
  const advance = toFunctional(p.advance, p.dayRate)
  const amounts: Record<string, string> = {
    received: money(received),
    receivable: money(receivable),
    advance: money(advance),
    ...fx(received, receivable + advance),
  }
  for (const m of METHODS)
    amounts[`received_${m}`] = m === p.method.toLowerCase() ? money(received) : '0.00'
  return { total: received > receivable + advance ? received : receivable + advance, amounts }
}

/** Uso de adiantamento: o adiantamento sai ao câmbio do recebimento, a factura salda-se ao seu. */
export function advanceAmounts(amount: bigint, receiptRate: bigint, invoiceRate: bigint) {
  const advance = toFunctional(amount, receiptRate)
  const receivable = toFunctional(amount, invoiceRate)
  return {
    total: advance > receivable ? advance : receivable,
    amounts: { advance: money(advance), receivable: money(receivable), ...fx(advance, receivable) },
  }
}

/** Reembolso: o crédito do cliente sai ao câmbio da nota, o dinheiro ao do dia. */
export function refundAmounts(amount: bigint, method: string, noteRate: bigint, dayRate: bigint) {
  const receivable = toFunctional(amount, noteRate)
  const paid = toFunctional(amount, dayRate)
  const amounts: Record<string, string> = {
    receivable: money(receivable),
    paid: money(paid),
    // Pagar mais (em moeda funcional) do que o crédito valia é perda; menos, ganho.
    fx_gain: money(receivable > paid ? receivable - paid : 0n),
    fx_loss: money(paid > receivable ? paid - receivable : 0n),
  }
  for (const m of METHODS) amounts[`paid_${m}`] = m === method.toLowerCase() ? money(paid) : '0.00'
  return { total: receivable > paid ? receivable : paid, amounts }
}
