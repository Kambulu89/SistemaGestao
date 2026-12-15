import type { ErrorDetail } from '#shared/http/api_error'

/*
 * Tesouraria (Prompt 11, bloco 11.1): regras puras — validação dos pedidos, aritmética de dinheiro em inteiros
 * (cêntimos; nunca `float`) e montantes dos eventos contabilísticos. Sem acesso à base.
 */

export const ACCOUNT_KINDS = ['BANK', 'CASH'] as const
export type AccountKind = (typeof ACCOUNT_KINDS)[number]
export const DIRECTIONS = ['IN', 'OUT'] as const
export type Direction = (typeof DIRECTIONS)[number]
export const CATEGORY_DIRECTIONS = ['IN', 'OUT', 'BOTH'] as const
export const TX_KINDS = [
  'OPENING',
  'MANUAL',
  'TRANSFER',
  'CASH_DIFFERENCE',
  'REVERSAL',
  'SETTLEMENT',
] as const
export type TxKind = (typeof TX_KINDS)[number]
export const TX_STATUSES = ['PENDING', 'CONFIRMED', 'CANCELLED'] as const
export const ACCOUNTING_SOURCE = 'FINANCE'
/** Câmbio guardado com 10 casas, como no resto da aplicação. */
export const RATE_ONE = 10n ** 10n

const CODE = /^[A-Z0-9_]{1,30}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY = /^[A-Za-z0-9._:-]{8,80}$/

/** Texto decimal (vírgula ou ponto, com sinal opcional) → cêntimos; `null` se inválido ou com mais de 2 casas. */
export function cents(raw: unknown, allowNegative = false): bigint | null {
  if (typeof raw === 'number') raw = String(raw)
  if (typeof raw !== 'string') return null
  let s = raw.trim().replace(',', '.')
  let neg = false
  if (allowNegative && s.startsWith('-')) {
    neg = true
    s = s.slice(1)
  }
  if (!/^\d{1,16}(\.\d{1,2})?$/.test(s)) return null
  const [i, f = ''] = s.split('.')
  const v = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2))
  return neg ? -v : v
}
/** Valor da base (`numeric` como texto, eventualmente negativo) → cêntimos. */
export const dbCents = (v: unknown) => cents(String(v ?? '0'), true)!
/** Câmbio da base → inteiro com 10 casas. */
export function dbRate(v: unknown): bigint {
  const [i, f = ''] = String(v ?? '1').split('.')
  return BigInt(i) * RATE_ONE + BigInt((f + '0'.repeat(10)).slice(0, 10))
}
export function money(v: bigint) {
  const neg = v < 0n
  const a = neg ? -v : v
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`
}
/** Arredondamento a metade para cima (afastando de zero) de n/d, com d > 0. */
export function divRound(n: bigint, d: bigint): bigint {
  const q = n / d
  const r = n % d
  if (r === 0n) return q
  if (n >= 0n) return r * 2n >= d ? q + 1n : q
  return -r * 2n >= d ? q - 1n : q
}
/** Cêntimos na moeda do movimento → cêntimos na moeda funcional. */
export const toFunctional = (amount: bigint, rate: bigint) => divRound(amount * rate, RATE_ONE)
export const signed = (direction: Direction, amount: bigint) =>
  direction === 'IN' ? amount : -amount

const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const issue = (path: string, code: string, message: string): ErrorDetail => ({
  path,
  code,
  message,
})

export function normalizeCategory(raw: Record<string, unknown>, partial = false) {
  const issues: ErrorDetail[] = []
  const code = typeof raw.code === 'string' ? raw.code.trim().toUpperCase() : ''
  const name = text(raw.name, 120)
  const direction = raw.direction
  if (!partial || raw.code !== undefined)
    if (!CODE.test(code))
      issues.push(issue('code', 'INVALID', 'Código: maiúsculas, números e _ (até 30).'))
  if ((!partial || raw.name !== undefined) && !name)
    issues.push(issue('name', 'REQUIRED', 'Nome da categoria.'))
  if (
    (!partial || direction !== undefined) &&
    !(CATEGORY_DIRECTIONS as readonly unknown[]).includes(direction)
  )
    issues.push(issue('direction', 'INVALID', 'Entradas, saídas ou ambas.'))
  return { code, name, direction: direction as string, issues }
}

export function normalizeAccount(raw: Record<string, unknown>) {
  const issues: ErrorDetail[] = []
  const kind = raw.kind as AccountKind
  const code = typeof raw.code === 'string' ? raw.code.trim().toUpperCase() : ''
  const name = text(raw.name, 120)
  const legalEntityId = typeof raw.legalEntityId === 'string' ? raw.legalEntityId : ''
  const bankAccountId = typeof raw.bankAccountId === 'string' ? raw.bankAccountId : null
  const branchId = typeof raw.branchId === 'string' && raw.branchId ? raw.branchId : null
  const currency = typeof raw.currency === 'string' ? raw.currency.trim().toUpperCase() : ''
  if (!(ACCOUNT_KINDS as readonly unknown[]).includes(kind))
    issues.push(issue('kind', 'INVALID', 'Conta bancária ou caixa.'))
  if (!CODE.test(code))
    issues.push(issue('code', 'INVALID', 'Código: maiúsculas, números e _ (até 30).'))
  if (!name) issues.push(issue('name', 'REQUIRED', 'Nome da conta.'))
  if (!UUID.test(legalEntityId)) issues.push(issue('legalEntityId', 'REQUIRED', 'Entidade legal.'))
  if (branchId && !UUID.test(branchId)) issues.push(issue('branchId', 'INVALID', 'Filial.'))
  if (kind === 'BANK' && (!bankAccountId || !UUID.test(bankAccountId)))
    issues.push(issue('bankAccountId', 'REQUIRED', 'Conta bancária aprovada da entidade.'))
  if (kind === 'CASH' && !/^[A-Z]{3}$/.test(currency))
    issues.push(issue('currency', 'INVALID', 'Moeda da caixa (ISO, 3 letras).'))
  let opening: bigint | null = null
  let openingDate: string | null = null
  if (
    raw.openingBalance !== undefined &&
    raw.openingBalance !== null &&
    raw.openingBalance !== ''
  ) {
    opening = cents(raw.openingBalance)
    if (opening === null || opening === 0n)
      issues.push(issue('openingBalance', 'INVALID', 'Saldo inicial positivo, até 2 casas.'))
    openingDate = typeof raw.openingDate === 'string' ? raw.openingDate : null
    if (!openingDate || !DATE.test(openingDate))
      issues.push(issue('openingDate', 'REQUIRED', 'Data do saldo inicial.'))
  }
  return {
    kind,
    code,
    name,
    legalEntityId,
    bankAccountId: kind === 'BANK' ? bankAccountId : null,
    branchId,
    currency,
    allowNegative: raw.allowNegative === true,
    opening,
    openingDate,
    issues,
  }
}

export function requestKey(raw: unknown, issues: ErrorDetail[]) {
  const k = typeof raw === 'string' ? raw.trim() : ''
  if (!KEY.test(k))
    issues.push(
      issue(
        'requestKey',
        'REQUIRED',
        'Chave do pedido (8–80 caracteres) para não registar duas vezes.'
      )
    )
  return k
}

/** Movimento manual (entrada ou saída) numa conta. */
export function normalizeMovement(raw: Record<string, unknown>, today: string) {
  const issues: ErrorDetail[] = []
  const key = requestKey(raw.requestKey, issues)
  const accountId = typeof raw.accountId === 'string' ? raw.accountId : ''
  if (!UUID.test(accountId)) issues.push(issue('accountId', 'REQUIRED', 'Conta financeira.'))
  const direction = raw.direction as Direction
  if (!(DIRECTIONS as readonly unknown[]).includes(direction))
    issues.push(issue('direction', 'INVALID', 'Entrada ou saída.'))
  const amount = cents(raw.amount)
  if (amount === null || amount <= 0n)
    issues.push(issue('amount', 'INVALID', 'Montante positivo, até 2 casas.'))
  const valueDate = typeof raw.valueDate === 'string' ? raw.valueDate : ''
  if (!DATE.test(valueDate)) issues.push(issue('valueDate', 'REQUIRED', 'Data-valor.'))
  else if (valueDate > today)
    issues.push(issue('valueDate', 'FUTURE', 'A data-valor não pode ser futura.'))
  const categoryId = typeof raw.categoryId === 'string' && raw.categoryId ? raw.categoryId : null
  if (!categoryId || !UUID.test(categoryId))
    issues.push(issue('categoryId', 'REQUIRED', 'Categoria de tesouraria.'))
  const description = text(raw.description, 300)
  if (!description) issues.push(issue('description', 'REQUIRED', 'Descrição do movimento.'))
  return {
    key,
    accountId,
    direction,
    amount: amount ?? 0n,
    valueDate,
    categoryId,
    description: description ?? '',
    reference: text(raw.reference, 80),
    counterparty: text(raw.counterparty, 160),
    issues,
  }
}

/** Transferência entre duas contas da mesma entidade; em moedas diferentes, os dois montantes são indicados. */
export function normalizeTransfer(raw: Record<string, unknown>, today: string) {
  const issues: ErrorDetail[] = []
  const key = requestKey(raw.requestKey, issues)
  const fromId = typeof raw.fromAccountId === 'string' ? raw.fromAccountId : ''
  const toId = typeof raw.toAccountId === 'string' ? raw.toAccountId : ''
  if (!UUID.test(fromId)) issues.push(issue('fromAccountId', 'REQUIRED', 'Conta de origem.'))
  if (!UUID.test(toId)) issues.push(issue('toAccountId', 'REQUIRED', 'Conta de destino.'))
  if (fromId && fromId === toId)
    issues.push(issue('toAccountId', 'SAME_ACCOUNT', 'A origem e o destino têm de ser diferentes.'))
  const amountOut = cents(raw.amount)
  if (amountOut === null || amountOut <= 0n)
    issues.push(issue('amount', 'INVALID', 'Montante positivo, até 2 casas.'))
  let amountIn: bigint | null = null
  if (raw.amountIn !== undefined && raw.amountIn !== null && raw.amountIn !== '') {
    amountIn = cents(raw.amountIn)
    if (amountIn === null || amountIn <= 0n)
      issues.push(issue('amountIn', 'INVALID', 'Montante recebido positivo, até 2 casas.'))
  }
  const valueDate = typeof raw.valueDate === 'string' ? raw.valueDate : ''
  if (!DATE.test(valueDate)) issues.push(issue('valueDate', 'REQUIRED', 'Data-valor.'))
  else if (valueDate > today)
    issues.push(issue('valueDate', 'FUTURE', 'A data-valor não pode ser futura.'))
  return {
    key,
    fromId,
    toId,
    amountOut: amountOut ?? 0n,
    amountIn,
    valueDate,
    reference: text(raw.reference, 80),
    description: text(raw.description, 300) ?? 'Transferência entre contas',
    issues,
  }
}

/** Contagem da caixa: valor contado (≥ 0) e motivo obrigatório quando difere do esperado. */
export function normalizeCount(raw: Record<string, unknown>, expected: bigint) {
  const issues: ErrorDetail[] = []
  const counted = cents(raw.counted)
  if (counted === null) issues.push(issue('counted', 'INVALID', 'Valor contado, até 2 casas.'))
  const reason = text(raw.reason, 300)
  if (counted !== null && counted !== expected && (!reason || reason.length < 5))
    issues.push(issue('reason', 'REQUIRED', 'Motivo da diferença (pelo menos 5 caracteres).'))
  return { counted: counted ?? 0n, reason, difference: (counted ?? 0n) - expected, issues }
}

export function reasonOf(raw: unknown) {
  const r = text(raw, 300)
  return r && r.length >= 5 ? r : null
}

/** Hash do conteúdo de um pedido (para recusar a mesma chave com outro conteúdo). */
export const requestContent = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

/*
 * Montantes dos eventos contabilísticos (na moeda funcional), para as regras da empresa (nada é pré-configurado). O
 * motor recusa uma linha de regra cuja chave falte e omite as que valem 0, por isso cada evento traz o conjunto
 * completo de chaves (as que não se aplicam a 0), como os impostos nas vendas (D-070):
 * - movimento manual, saldo inicial e diferença de caixa: `amount`, `cash` e `bank` (só a do tipo da conta ≠ 0),
 *   `account_<CÓDIGO>` por conta financeira da entidade e `category_<CÓDIGO>` por categoria (manual);
 * - transferência: `out_cash|out_bank`, `in_cash|in_bank`, `out_<CÓDIGO>`/`in_<CÓDIGO>` por conta e
 *   `fx_gain`/`fx_loss` para a diferença entre os dois valores funcionais (entrada + perda = saída + ganho);
 * - estorno: o mesmo evento com o sufixo `_REVERSAL` e os mesmos montantes (a regra inverte os lados).
 */
export function movementAmounts(m: {
  amount: bigint
  rate: bigint
  accountKind: AccountKind
  accountCode: string
  categoryCode: string | null
  /** Códigos de todas as contas e categorias da entidade (as chaves não usadas vão a 0, para as regras genéricas). */
  allAccounts?: string[]
  allCategories?: string[]
}) {
  const f = toFunctional(m.amount, m.rate)
  const a: Record<string, string> = { amount: money(f), cash: '0.00', bank: '0.00' }
  for (const c of m.allAccounts ?? []) a[`account_${c.toLowerCase()}`] = '0.00'
  for (const c of m.allCategories ?? []) a[`category_${c.toLowerCase()}`] = '0.00'
  a[m.accountKind === 'CASH' ? 'cash' : 'bank'] = money(f)
  a[`account_${m.accountCode.toLowerCase()}`] = money(f)
  if (m.categoryCode) a[`category_${m.categoryCode.toLowerCase()}`] = money(f)
  return { amounts: a, total: f }
}

export function transferAmounts(t: {
  out: { amount: bigint; rate: bigint; kind: AccountKind; code: string }
  in: { amount: bigint; rate: bigint; kind: AccountKind; code: string }
  allAccounts?: string[]
}) {
  const fo = toFunctional(t.out.amount, t.out.rate)
  const fi = toFunctional(t.in.amount, t.in.rate)
  const a: Record<string, string> = {
    out_cash: '0.00',
    out_bank: '0.00',
    in_cash: '0.00',
    in_bank: '0.00',
    fx_gain: '0.00',
    fx_loss: '0.00',
  }
  for (const c of t.allAccounts ?? []) {
    a[`out_${c.toLowerCase()}`] = '0.00'
    a[`in_${c.toLowerCase()}`] = '0.00'
  }
  a[`out_${t.out.kind.toLowerCase()}`] = money(fo)
  a[`out_${t.out.code.toLowerCase()}`] = money(fo)
  a[`in_${t.in.kind.toLowerCase()}`] = money(fi)
  a[`in_${t.in.code.toLowerCase()}`] = money(fi)
  if (fi > fo) a.fx_gain = money(fi - fo)
  if (fo > fi) a.fx_loss = money(fo - fi)
  return { amounts: a, total: fo > fi ? fo : fi }
}

/** Nome do evento de um movimento (o estorno usa o do original com `_REVERSAL`). */
export function eventOf(kind: TxKind, direction: Direction): string {
  switch (kind) {
    case 'OPENING':
      return 'OPENING_BALANCE'
    case 'MANUAL':
      return direction === 'IN' ? 'MANUAL_IN' : 'MANUAL_OUT'
    case 'TRANSFER':
      return 'TRANSFER'
    case 'CASH_DIFFERENCE':
      return direction === 'IN' ? 'CASH_OVERAGE' : 'CASH_SHORTAGE'
    default:
      return 'REVERSAL'
  }
}

/** Mascaramento de identificadores bancários: só os últimos 4 caracteres. */
export function maskIdentifier(v: string | null) {
  if (!v) return null
  const s = v.replace(/\s+/g, '')
  return s.length <= 4 ? '••••' : `${'•'.repeat(Math.min(8, s.length - 4))}${s.slice(-4)}`
}
