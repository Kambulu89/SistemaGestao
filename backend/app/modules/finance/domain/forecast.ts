import { money } from '#modules/finance/domain/treasury'

/*
 * Previsão de tesouraria (11.10a, D-089): regras puras. Datas AAAA-MM-DD; valores em cêntimos (bigint) na moeda
 * funcional da entidade; nunca float.
 *
 * - Períodos (P1a): 13 semanas de segunda a domingo a partir da semana da data de referência; depois, se a semana 13
 *   acabar a meio de um mês, o resto desse mês; depois meses completos até ao horizonte. Intervalos contíguos e
 *   disjuntos.
 * - Precedência (P2a): 1 pagamento registado ou lote aprovado > 2 título em aberto (pelo saldo ainda não coberto pelo
 *   nível 1) > 3 encomenda/ordem por facturar (só a parte por facturar) > 4 recorrência ainda não gerada > 5 orçamento
 *   residual (o que sobra depois do realizado no mês e dos níveis 1–4 no mês).
 * - Vencidos (P3a): prestação vencida com promessa válida → data prometida; sem promessa → data de referência,
 *   marcada como vencida.
 */

const D = (s: string) => new Date(`${s}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)

export function addDays(date: string, days: number) {
  const d = D(date)
  d.setUTCDate(d.getUTCDate() + days)
  return iso(d)
}
/** Segunda-feira da semana da data. */
export function mondayOf(date: string) {
  const d = D(date)
  const wd = (d.getUTCDay() + 6) % 7 // 0 = segunda
  d.setUTCDate(d.getUTCDate() - wd)
  return iso(d)
}
export function endOfMonth(date: string) {
  const d = D(date)
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)))
}
const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

export interface ForecastPeriod {
  key: string
  kind: 'WEEK' | 'MONTH'
  start: string
  end: string
  label: string
}

/**
 * 13 semanas a partir da segunda-feira da semana de `asOf` e depois meses até `horizonEnd` (inclusive; arredondado ao
 * fim do mês). O primeiro mês depois da semana 13 começa no dia a seguir a ela (pode ser só o resto do mês).
 */
export function forecastPeriods(asOf: string, horizonEnd: string): ForecastPeriod[] {
  const out: ForecastPeriod[] = []
  let start = mondayOf(asOf)
  for (let w = 1; w <= 13; w++) {
    const end = addDays(start, 6)
    out.push({
      key: `W${String(w).padStart(2, '0')}`,
      kind: 'WEEK',
      start,
      end,
      label: `S${w} · ${start.slice(8, 10)}/${start.slice(5, 7)}`,
    })
    start = addDays(end, 1)
  }
  const last = endOfMonth(horizonEnd)
  while (start <= last) {
    const end = endOfMonth(start)
    const m = Number(start.slice(5, 7))
    out.push({
      key: `M${start.slice(0, 7)}`,
      kind: 'MONTH',
      start,
      end,
      label: `${MONTHS[m - 1]} ${start.slice(0, 4)}${start.slice(8, 10) !== '01' ? ` (desde ${start.slice(8, 10)})` : ''}`,
    })
    start = addDays(end, 1)
  }
  return out
}

/** Índice do período que contém a data, ou -1 (fora do horizonte). */
export function periodOf(periods: ForecastPeriod[], date: string) {
  return periods.findIndex((p) => date >= p.start && date <= p.end)
}

/**
 * Tira a cobertura do nível 1 (pagamentos registados e lotes aprovados que liquidam o título) às prestações em
 * aberto, a começar pela mais antiga. Nunca fica negativo nem apaga o resto.
 */
export function uncovered<T extends { open: bigint }>(rows: T[], covered: bigint): T[] {
  let left = covered > 0n ? covered : 0n
  return rows.map((r) => {
    const take = left > r.open ? r.open : left
    left -= take
    return { ...r, open: r.open - take }
  })
}

/** Data de uma prestação (P3a): vencida → promessa válida ou data de referência (marcada). */
export function placeInstallment(dueDate: string, asOf: string, promisedDate: string | null) {
  if (dueDate >= asOf) return { date: dueDate, overdue: false, promised: false }
  if (promisedDate && promisedDate >= asOf)
    return { date: promisedDate, overdue: true, promised: true }
  return { date: asOf, overdue: true, promised: false }
}

/** Orçamento que sobra num mês (P2a, nível 5): nunca negativo. */
export function budgetResidual(budget: bigint, alreadyActual: bigint, documents: bigint) {
  const r = budget - alreadyActual - documents
  return r > 0n ? r : 0n
}

export interface ForecastItem {
  level: 1 | 2 | 3 | 4 | 5
  category: string
  direction: 'IN' | 'OUT'
  date: string
  /** Valor na moeda funcional (cêntimos, sempre positivo; o sentido está em `direction`). */
  functional: bigint
  overdue: boolean
}

/** Linhas por categoria × período e o resumo (saldo inicial, entradas, saídas, saldo final por período). */
export function aggregate(periods: ForecastPeriod[], opening: bigint, items: ForecastItem[]) {
  const n = periods.length
  const rows = new Map<
    string,
    { category: string; direction: 'IN' | 'OUT'; level: number; amounts: bigint[] }
  >()
  const inflow = Array.from({ length: n }, () => 0n)
  const outflow = Array.from({ length: n }, () => 0n)
  let overdueIn = 0n
  let overdueOut = 0n
  for (const it of items) {
    const i = periodOf(periods, it.date)
    if (i < 0) continue
    const k = `${it.direction}|${it.category}`
    let r = rows.get(k)
    if (!r)
      rows.set(
        k,
        (r = {
          category: it.category,
          direction: it.direction,
          level: it.level,
          amounts: Array.from({ length: n }, () => 0n),
        })
      )
    r.amounts[i] += it.functional
    if (it.direction === 'IN') inflow[i] += it.functional
    else outflow[i] += it.functional
    if (it.overdue) {
      if (it.direction === 'IN') overdueIn += it.functional
      else overdueOut += it.functional
    }
  }
  let balance = opening
  let lowestIndex = -1
  let lowestValue = 0n
  const summary = periods.map((p, i) => {
    const open = balance
    balance = balance + inflow[i] - outflow[i]
    if (lowestIndex < 0 || balance < lowestValue) {
      lowestIndex = i
      lowestValue = balance
    }
    return {
      key: p.key,
      opening: money(open),
      inflow: money(inflow[i]),
      outflow: money(outflow[i]),
      net: money(inflow[i] - outflow[i]),
      closing: money(balance),
    }
  })
  return {
    rows: [...rows.values()]
      .sort((a, b) =>
        a.direction === b.direction ? a.level - b.level : a.direction === 'IN' ? -1 : 1
      )
      .map((r) => ({
        category: r.category,
        direction: r.direction,
        level: r.level,
        amounts: r.amounts.map(money),
        total: money(r.amounts.reduce((s, v) => s + v, 0n)),
      })),
    summary,
    overdue: { inflow: money(overdueIn), outflow: money(overdueOut) },
    lowest: lowestIndex < 0 ? null : { key: periods[lowestIndex].key, closing: money(lowestValue) },
  }
}
