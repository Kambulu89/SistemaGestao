import { money } from '#modules/finance/domain/treasury'
import type { Consumption, StoredLine } from '#modules/finance/domain/budgets'

/*
 * Execução do orçamento (11.9b, D-087): regras puras que juntam o orçado (linhas da versão), o comprometido e o
 * realizado em trânsito (Compras) e o realizado contabilizado (razão). Cêntimos (bigint) na moeda funcional.
 *
 * - Por conta × centro de custo × mês: orçado e realizado do razão; desvio = orçado − realizado.
 * - Por centro de custo (controlo anual, D3a, só gastos): orçado, comprometido, trânsito, realizado e disponível =
 *   orçado − comprometido − trânsito − realizado. O comprometido e o trânsito vêm das Compras (sem conta), por isso só
 *   existem ao nível do centro de custo.
 * - Gastos sem centro de custo: por conta, orçado e realizado do razão sem centro.
 * - Bens em stock (D1a): o comprometido conta até à factura; a factura salda as recepções (não é gasto); o consumo
 *   aparece quando o stock sai para o centro de custo (lançamento do Inventário com o centro de custo).
 */

export interface PeriodRange {
  id: string
  number: number
  name: string
  startDate: string
  endDate: string
}
export interface ActualRow {
  accountId: string
  costCenterId: string | null
  periodId: string
  nature: 'EXPENSE' | 'REVENUE'
  source: string
  amount: bigint
}
export interface CommitmentRow {
  costCenterId: string
  date: string
  amount: bigint
}
export interface TransitRow {
  costCenterId: string
  date: string
  expensePart: bigint
  inTransit: boolean
}

/** Índice do período que contém a data (`-1` se fora do exercício). */
export function periodIndex(periods: PeriodRange[], date: string) {
  return periods.findIndex((p) => date >= p.startDate && date <= p.endDate)
}

const zeros = (n: number) => Array.from({ length: n }, () => 0n)
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n)
const texts = (xs: bigint[]) => xs.map(money)

export interface ExecutionInput {
  periods: PeriodRange[]
  lines: StoredLine[]
  actuals: ActualRow[]
  commitments: CommitmentRow[]
  documents: TransitRow[]
}

/** Junta tudo por conta × centro de custo, por centro de custo e por conta sem centro de custo, mês a mês. */
export function buildExecution(x: ExecutionInput) {
  const n = x.periods.length
  const pIndex = new Map(x.periods.map((p, i) => [p.id, i]))
  const byDate = (d: string) => periodIndex(x.periods, d)

  // Conta × centro de custo: orçado e realizado.
  const rows = new Map<
    string,
    {
      accountId: string
      costCenterId: string | null
      nature: 'EXPENSE' | 'REVENUE'
      budget: bigint[]
      actual: bigint[]
    }
  >()
  const row = (accountId: string, costCenterId: string | null, nature: 'EXPENSE' | 'REVENUE') => {
    const k = `${accountId}|${costCenterId ?? ''}`
    let r = rows.get(k)
    if (!r)
      rows.set(k, (r = { accountId, costCenterId, nature, budget: zeros(n), actual: zeros(n) }))
    return r
  }
  for (const l of x.lines) {
    const i = pIndex.get(l.periodId)
    if (i !== undefined) row(l.accountId, l.costCenterId, l.nature).budget[i] += l.amount
  }
  for (const a of x.actuals) {
    const i = pIndex.get(a.periodId)
    if (i !== undefined) row(a.accountId, a.costCenterId, a.nature).actual[i] += a.amount
  }

  // Centro de custo (só gastos).
  const ccs = new Map<
    string,
    { budget: bigint[]; committed: bigint[]; inTransit: bigint[]; actual: bigint[] }
  >()
  const cc = (id: string) => {
    let c = ccs.get(id)
    if (!c)
      ccs.set(
        id,
        (c = { budget: zeros(n), committed: zeros(n), inTransit: zeros(n), actual: zeros(n) })
      )
    return c
  }
  // Fora do exercício não acontece (as leituras já filtram as datas); por prudência vai para o último mês.
  const at = (d: string) => {
    const i = byDate(d)
    return i < 0 ? n - 1 : i
  }
  for (const r of rows.values()) {
    if (r.nature !== 'EXPENSE' || !r.costCenterId) continue
    const c = cc(r.costCenterId)
    r.budget.forEach((v, i) => (c.budget[i] += v))
    r.actual.forEach((v, i) => (c.actual[i] += v))
  }
  for (const c of x.commitments) cc(c.costCenterId).committed[at(c.date)] += c.amount
  for (const d of x.documents)
    if (d.inTransit) cc(d.costCenterId).inTransit[at(d.date)] += d.expensePart

  const accountRows = [...rows.values()].map((r) => ({
    accountId: r.accountId,
    costCenterId: r.costCenterId,
    nature: r.nature,
    budget: texts(r.budget),
    actual: texts(r.actual),
    totals: {
      budget: money(sum(r.budget)),
      actual: money(sum(r.actual)),
      variance: money(sum(r.budget) - sum(r.actual)),
    },
  }))
  const costCenterRows = [...ccs.entries()].map(([id, c]) => {
    const t = {
      budget: sum(c.budget),
      committed: sum(c.committed),
      inTransit: sum(c.inTransit),
      actual: sum(c.actual),
    }
    return {
      costCenterId: id,
      budget: texts(c.budget),
      committed: texts(c.committed),
      inTransit: texts(c.inTransit),
      actual: texts(c.actual),
      totals: {
        budget: money(t.budget),
        committed: money(t.committed),
        inTransit: money(t.inTransit),
        actual: money(t.actual),
        available: money(t.budget - t.committed - t.inTransit - t.actual),
        variance: money(t.budget - t.actual),
      },
    }
  })
  const noCostCenterRows = [...rows.values()]
    .filter((r) => r.nature === 'EXPENSE' && !r.costCenterId)
    .map((r) => ({
      accountId: r.accountId,
      totals: {
        budget: money(sum(r.budget)),
        actual: money(sum(r.actual)),
        available: money(sum(r.budget) - sum(r.actual)),
      },
    }))
  let expenseBudget = 0n
  let expenseActual = 0n
  let revenueBudget = 0n
  let revenueActual = 0n
  for (const r of rows.values()) {
    if (r.nature === 'EXPENSE') {
      expenseBudget += sum(r.budget)
      expenseActual += sum(r.actual)
    } else {
      revenueBudget += sum(r.budget)
      revenueActual += sum(r.actual)
    }
  }
  let committed = 0n
  let inTransit = 0n
  for (const c of ccs.values()) {
    committed += sum(c.committed)
    inTransit += sum(c.inTransit)
  }
  return {
    accounts: accountRows,
    costCenters: costCenterRows,
    withoutCostCenter: noCostCenterRows,
    totals: {
      expenseBudget: money(expenseBudget),
      expenseActual: money(expenseActual),
      committed: money(committed),
      inTransit: money(inTransit),
      expenseAvailable: money(expenseBudget - committed - inTransit - expenseActual),
      revenueBudget: money(revenueBudget),
      revenueActual: money(revenueActual),
      revenueVariance: money(revenueActual - revenueBudget),
    },
  }
}

/** Consumo para a activação (D2a): o mesmo cálculo, reduzido ao total anual por centro de custo e por conta sem centro. */
export function consumptionOf(x: Omit<ExecutionInput, 'lines' | 'periods'>): Consumption {
  const byCostCenter = new Map<string, bigint>()
  const byAccountWithoutCostCenter = new Map<string, bigint>()
  const add = (m: Map<string, bigint>, k: string, v: bigint) => m.set(k, (m.get(k) ?? 0n) + v)
  for (const c of x.commitments) add(byCostCenter, c.costCenterId, c.amount)
  for (const d of x.documents) if (d.inTransit) add(byCostCenter, d.costCenterId, d.expensePart)
  for (const a of x.actuals) {
    if (a.nature !== 'EXPENSE') continue
    if (a.costCenterId) add(byCostCenter, a.costCenterId, a.amount)
    else add(byAccountWithoutCostCenter, a.accountId, a.amount)
  }
  return { byCostCenter, byAccountWithoutCostCenter }
}
