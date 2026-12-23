import type { ErrorDetail } from '#shared/http/api_error'
import { cents, money } from '#modules/finance/domain/treasury'

/*
 * Orçamento (11.9a, D-086): regras puras do cabeçalho, das linhas e da verificação da activação (D2a).
 * Valores em cêntimos (bigint) na moeda funcional da entidade; nunca float.
 */

export const BUDGET_STATUSES = ['OPEN', 'CLOSED'] as const
export const BUDGET_VERSION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'ACTIVE',
  'SUPERSEDED',
  'CLOSED',
] as const
export const BUDGET_CONTROLS = ['BLOCK', 'WARN'] as const
export type BudgetControl = (typeof BUDGET_CONTROLS)[number]
export const MAX_BUDGET_LINES = 5000

const CODE = /^[A-Z0-9][A-Z0-9._-]{0,19}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** Código, nome e controlo de um orçamento novo. */
export function normalizeBudgetHeader(raw: Record<string, unknown>) {
  const issues: ErrorDetail[] = []
  const code = text(raw.code).toUpperCase()
  const name = text(raw.name)
  const control = text(raw.control).toUpperCase() || 'BLOCK'
  if (!CODE.test(code))
    issues.push({
      path: 'code',
      code: 'INVALID',
      message: 'Até 20 caracteres: letras, algarismos, ponto, hífen ou sublinhado.',
    })
  if (name.length < 3 || name.length > 120)
    issues.push({ path: 'name', code: 'LENGTH', message: 'Entre 3 e 120 caracteres.' })
  if (!(BUDGET_CONTROLS as readonly string[]).includes(control))
    issues.push({ path: 'control', code: 'INVALID', message: 'BLOCK ou WARN.' })
  return { issues, code, name, control: control as BudgetControl }
}

export function normalizeControl(raw: unknown): BudgetControl | null {
  const c = text(raw).toUpperCase()
  return (BUDGET_CONTROLS as readonly string[]).includes(c) ? (c as BudgetControl) : null
}

/** Motivo de uma revisão, recusa ou fecho (5 a 300 caracteres) ou `null`. */
export function reasonOf(raw: unknown) {
  const r = text(raw)
  return r.length >= 5 ? r.slice(0, 300) : null
}

export interface LineInput {
  accountId: string
  costCenterId: string | null
  periodId: string
  amount: bigint
}

export interface LineContext {
  accounts: Map<string, { requiresCostCenter: boolean }>
  costCenters: Set<string>
  periods: Set<string>
}

/**
 * Linhas enviadas para um rascunho: conta orçamentável da entidade, centro de custo activo da entidade (obrigatório
 * se a conta o exige), período NORMAL do exercício, valor ≥ 0 com 2 casas. Linhas a zero não se guardam; a mesma
 * combinação conta/centro/período duas vezes é recusada.
 */
export function normalizeLines(raw: unknown, ctx: LineContext) {
  const issues: ErrorDetail[] = []
  const lines: LineInput[] = []
  if (!Array.isArray(raw)) {
    issues.push({ path: 'lines', code: 'REQUIRED', message: 'Lista de linhas.' })
    return { issues, lines }
  }
  if (raw.length > MAX_BUDGET_LINES) {
    issues.push({ path: 'lines', code: 'TOO_MANY', message: `Até ${MAX_BUDGET_LINES} linhas.` })
    return { issues, lines }
  }
  const seen = new Set<string>()
  raw.forEach((x: any, i) => {
    const path = `lines.${i}`
    const accountId = text(x?.accountId)
    const costCenterId = text(x?.costCenterId) || null
    const periodId = text(x?.periodId)
    const amount = cents(x?.amount)
    const before = issues.length
    const account = UUID.test(accountId) ? ctx.accounts.get(accountId) : undefined
    if (!account)
      issues.push({
        path: `${path}.accountId`,
        code: 'ACCOUNT',
        message: 'Conta de gastos ou rendimentos movimentável e activa do plano da entidade.',
      })
    if (costCenterId && !(UUID.test(costCenterId) && ctx.costCenters.has(costCenterId)))
      issues.push({
        path: `${path}.costCenterId`,
        code: 'COST_CENTER',
        message: 'Centro de custo activo da entidade.',
      })
    if (account?.requiresCostCenter && !costCenterId)
      issues.push({
        path: `${path}.costCenterId`,
        code: 'REQUIRED',
        message: 'A conta exige centro de custo.',
      })
    if (!(UUID.test(periodId) && ctx.periods.has(periodId)))
      issues.push({
        path: `${path}.periodId`,
        code: 'PERIOD',
        message: 'Período normal do exercício do orçamento.',
      })
    if (amount === null)
      issues.push({
        path: `${path}.amount`,
        code: 'AMOUNT',
        message: 'Valor ≥ 0 com até 2 casas decimais.',
      })
    if (issues.length > before) return
    const key = `${accountId}|${costCenterId ?? ''}|${periodId}`
    if (seen.has(key)) {
      issues.push({
        path,
        code: 'DUPLICATE',
        message: 'A mesma conta, centro de custo e período aparecem mais de uma vez.',
      })
      return
    }
    seen.add(key)
    if (amount! > 0n) lines.push({ accountId, costCenterId, periodId, amount: amount! })
  })
  return { issues, lines }
}

export interface StoredLine {
  accountId: string
  costCenterId: string | null
  periodId: string
  amount: bigint
  nature: 'EXPENSE' | 'REVENUE'
}

/** Totais de uma versão: gastos e rendimentos. */
export function versionTotals(lines: StoredLine[]) {
  let expense = 0n
  let revenue = 0n
  for (const l of lines) {
    if (l.nature === 'EXPENSE') expense += l.amount
    else revenue += l.amount
  }
  return { expense, revenue }
}

export interface Consumption {
  /** Por centro de custo: comprometido em aberto + realizado em trânsito das Compras + realizado de gastos no razão. */
  byCostCenter: Map<string, bigint>
  /** Por conta de gastos, só o realizado do razão sem centro de custo. */
  byAccountWithoutCostCenter: Map<string, bigint>
}

export interface Overrun {
  kind: 'COST_CENTER' | 'ACCOUNT'
  id: string
  budgeted: string
  consumed: string
  shortfall: string
}

/**
 * O que a versão deixa abaixo do já consumido (D2a, D3a: anual). Nos gastos com centro de custo compara-se o total do
 * centro de custo no exercício (todas as contas e meses) com o seu consumo; nos gastos sem centro de custo, o total da
 * conta com o realizado dessa conta sem centro de custo. Rendimentos não têm teto. Só unidades com dotação nesta
 * versão ou que a tinham na versão activa entram (`also`), para não acusar centros de custo que nunca foram orçados.
 */
export function overrunsOf(
  lines: StoredLine[],
  consumption: Consumption,
  also: { costCenters: Iterable<string>; accounts: Iterable<string> } = {
    costCenters: [],
    accounts: [],
  }
): Overrun[] {
  const cc = new Map<string, bigint>()
  const acc = new Map<string, bigint>()
  for (const l of lines) {
    if (l.nature !== 'EXPENSE') continue
    if (l.costCenterId) cc.set(l.costCenterId, (cc.get(l.costCenterId) ?? 0n) + l.amount)
    else acc.set(l.accountId, (acc.get(l.accountId) ?? 0n) + l.amount)
  }
  for (const id of also.costCenters) if (!cc.has(id)) cc.set(id, 0n)
  for (const id of also.accounts) if (!acc.has(id)) acc.set(id, 0n)
  const out: Overrun[] = []
  const push = (kind: Overrun['kind'], id: string, budgeted: bigint, consumed: bigint) => {
    if (consumed > budgeted)
      out.push({
        kind,
        id,
        budgeted: money(budgeted),
        consumed: money(consumed),
        shortfall: money(consumed - budgeted),
      })
  }
  for (const [id, b] of cc) push('COST_CENTER', id, b, consumption.byCostCenter.get(id) ?? 0n)
  for (const [id, b] of acc)
    push('ACCOUNT', id, b, consumption.byAccountWithoutCostCenter.get(id) ?? 0n)
  return out.sort((a, b) =>
    a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind < b.kind ? -1 : 1
  )
}
