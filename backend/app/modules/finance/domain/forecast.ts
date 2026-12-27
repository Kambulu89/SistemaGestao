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
  /** 1–5 fontes da base (D-089); 6 linha manual de cenário (D-090). */
  level: 1 | 2 | 3 | 4 | 5 | 6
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

/* ------------------------------------------------------------------ cenários (11.10b, D-090) */

/** Fontes que um cenário pode excluir e as categorias de cada uma. */
export const SCENARIO_SOURCES: Record<string, string[]> = {
  PAYMENTS: ['PAYMENT_IN', 'PAYMENT_OUT', 'BATCH'],
  TITLES: ['RECEIVABLE', 'RECEIVABLE_OVERDUE', 'PAYABLE', 'PAYROLL', 'PAYABLE_OVERDUE'],
  SALES_ORDERS: ['SALES_ORDER'],
  PURCHASE_ORDERS: ['PURCHASE_ORDER'],
  RECURRING: ['RECURRING'],
  BUDGET: ['BUDGET_REVENUE', 'BUDGET_EXPENSE'],
}
/** Recebimentos de clientes: os únicos a que o atraso e a percentagem de cobrança se aplicam. */
export const CUSTOMER_RECEIPTS = new Set([
  'RECEIVABLE',
  'RECEIVABLE_OVERDUE',
  'SALES_ORDER',
  'RECURRING',
])

export interface ScenarioAssumptions {
  delayDays: number
  /** Percentagem com 4 casas (100 % = 1 000 000). */
  collectionRate: bigint
  excludedSources: string[]
}

/** Percentagem de cobrança (texto 0–100, até 4 casas) → inteiro com 4 casas; null se inválida. */
export function parseRate(raw: unknown): bigint | null {
  const s =
    typeof raw === 'number'
      ? String(raw)
      : typeof raw === 'string'
        ? raw.trim().replace(',', '.')
        : ''
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(s)) return null
  const [i, f = ''] = s.split('.')
  const v = BigInt(i) * 10_000n + BigInt((f + '0000').slice(0, 4))
  return v > 1_000_000n ? null : v
}
export const rateText = (v: bigint) => `${v / 10_000n}.${(v % 10_000n).toString().padStart(4, '0')}`

/** Parte cobrada (cêntimos) arredondada a metade para cima. */
export function collected(cents: bigint, rate: bigint) {
  const n = cents * rate
  const d = 1_000_000n
  return n / d + ((n % d) * 2n >= d ? 1n : 0n)
}

/**
 * Aplica um cenário à previsão base (sem tocar em nada real): exclui fontes; nos recebimentos de clientes adia a data
 * e aplica a percentagem de cobrança; junta as linhas manuais (que não sofrem nenhum dos dois). O que passa a cair
 * depois do horizonte não desaparece: fica contado em `beyond`. O não cobrado fica em `uncollected`.
 */
export function applyScenario<T extends ForecastItem & { periodKey: string | null }>(
  periods: ForecastPeriod[],
  base: T[],
  a: ScenarioAssumptions,
  manual: T[]
) {
  const excludedCategories = new Set(a.excludedSources.flatMap((s) => SCENARIO_SOURCES[s] ?? []))
  const items: T[] = []
  let uncollected = 0n
  const excluded = { count: 0, inflow: 0n, outflow: 0n }
  for (const it of base) {
    if (excludedCategories.has(it.category)) {
      excluded.count++
      if (it.direction === 'IN') excluded.inflow += it.functional
      else excluded.outflow += it.functional
      continue
    }
    if (!CUSTOMER_RECEIPTS.has(it.category)) {
      items.push(it)
      continue
    }
    const date = a.delayDays > 0 ? addDays(it.date, a.delayDays) : it.date
    const value = collected(it.functional, a.collectionRate)
    uncollected += it.functional - value
    if (value <= 0n) continue
    const i = periodOf(periods, date)
    items.push({ ...it, date, functional: value, periodKey: i < 0 ? null : periods[i].key })
  }
  for (const m of manual) items.push(m)
  const beyond = items.filter((x) => x.periodKey === null)
  return {
    items,
    uncollected,
    excluded,
    beyond: {
      count: beyond.length,
      inflow: beyond.filter((x) => x.direction === 'IN').reduce((s, x) => s + x.functional, 0n),
      outflow: beyond.filter((x) => x.direction === 'OUT').reduce((s, x) => s + x.functional, 0n),
    },
  }
}

/* ------------------------------------------------------------------ previsto vs real e saldo mínimo (11.10c, D-091) */

const cents = (v: string) => {
  const neg = v.startsWith('-')
  const [i, f = ''] = (neg ? v.slice(1) : v).split('.')
  const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2))
  return neg ? -c : c
}

/**
 * Desvio percentual (real − previsto) / |previsto| × 100, com 2 casas, arredondado a metade para cima (em valor
 * absoluto). Previsto 0 → `null` (não há percentagem: nunca NaN nem infinito).
 */
export function deviationPct(actual: bigint, forecast: bigint): string | null {
  if (forecast === 0n) return null
  const d = actual - forecast
  const den = forecast < 0n ? -forecast : forecast
  const abs = d < 0n ? -d : d
  const n = abs * 10_000n // percentagem com 2 casas → × 100 × 100
  const q = n / den + ((n % den) * 2n >= den ? 1n : 0n)
  return money(d < 0n ? -q : q)
}

export interface ActualFlow {
  date: string
  direction: 'IN' | 'OUT'
  /** À taxa da data-valor (ou na moeda funcional). */
  functional: bigint
  /** À taxa gravada na versão publicada; `null` se a versão não tinha taxa para essa moeda. */
  atVersionRate: bigint | null
}

/**
 * Compara uma versão publicada (os seus períodos e saldos) com os fluxos reais. Períodos: FECHADO (já acabou),
 * EM CURSO (contém hoje) e FUTURO (sem real). O real anterior ao primeiro período (data-valor antes da publicação, mas
 * confirmado depois) entra no primeiro. Desvio = real − previsto; o efeito de câmbio é o real à taxa da data menos o
 * real à taxa da versão; o efeito de valor é o resto.
 */
export function compareActuals(
  periods: { key: string; label: string; start: string; end: string }[],
  summary: { opening: string; inflow: string; outflow: string; closing: string }[],
  flows: ActualFlow[],
  today: string
) {
  const n = periods.length
  const inA = Array.from({ length: n }, () => 0n)
  const outA = Array.from({ length: n }, () => 0n)
  const fx = Array.from({ length: n }, () => 0n)
  const fxKnown = Array.from({ length: n }, () => true)
  for (const f of flows) {
    let i = periods.findIndex((p) => p.start <= f.date && f.date <= p.end)
    if (i < 0 && n && f.date < periods[0].start) i = 0
    if (i < 0) continue
    const sign = f.direction === 'IN' ? 1n : -1n
    if (f.direction === 'IN') inA[i] += f.functional
    else outA[i] += f.functional
    if (f.atVersionRate === null) fxKnown[i] = false
    else fx[i] += sign * (f.functional - f.atVersionRate)
  }
  let realBalance = n ? cents(summary[0].opening) : 0n
  const rows = periods.map((p, i) => {
    const status = p.end < today ? 'CLOSED' : p.start <= today ? 'CURRENT' : 'FUTURE'
    const fIn = cents(summary[i].inflow)
    const fOut = cents(summary[i].outflow)
    const fNet = fIn - fOut
    const forecast = {
      inflow: money(fIn),
      outflow: money(fOut),
      net: money(fNet),
      closing: summary[i].closing,
    }
    if (status === 'FUTURE')
      return { key: p.key, label: p.label, status, forecast, actual: null, deviation: null }
    const net = inA[i] - outA[i]
    realBalance += net
    const fClose = cents(summary[i].closing)
    const dNet = net - fNet
    return {
      key: p.key,
      label: p.label,
      status,
      forecast,
      actual: {
        inflow: money(inA[i]),
        outflow: money(outA[i]),
        net: money(net),
        closing: money(realBalance),
      },
      deviation: {
        inflow: money(inA[i] - fIn),
        inflowPct: deviationPct(inA[i], fIn),
        outflow: money(outA[i] - fOut),
        outflowPct: deviationPct(outA[i], fOut),
        net: money(dNet),
        netPct: deviationPct(net, fNet),
        closing: money(realBalance - fClose),
        closingPct: deviationPct(realBalance, fClose),
        /** Parte do desvio do líquido devida ao câmbio; `null` se faltava a taxa na versão. */
        exchange: fxKnown[i] ? money(fx[i]) : null,
        value: fxKnown[i] ? money(dNet - fx[i]) : null,
      },
    }
  })
  const past = rows.filter((r) => r.actual)
  const sum = (pick: (r: (typeof rows)[number]) => string) =>
    past.reduce((s, r) => s + cents(pick(r)), 0n)
  const tIn = sum((r) => r.actual!.inflow)
  const tOut = sum((r) => r.actual!.outflow)
  const fIn = sum((r) => r.forecast.inflow)
  const fOut = sum((r) => r.forecast.outflow)
  return {
    rows,
    /** Totais dos períodos fechados e em curso. */
    totals: {
      periods: past.length,
      forecast: { inflow: money(fIn), outflow: money(fOut), net: money(fIn - fOut) },
      actual: { inflow: money(tIn), outflow: money(tOut), net: money(tIn - tOut) },
      deviation: {
        inflow: money(tIn - fIn),
        inflowPct: deviationPct(tIn, fIn),
        outflow: money(tOut - fOut),
        outflowPct: deviationPct(tOut, fOut),
        net: money(tIn - tOut - (fIn - fOut)),
        netPct: deviationPct(tIn - tOut, fIn - fOut),
      },
    },
  }
}

/**
 * Alertas de saldo: períodos cujo saldo final previsto fica abaixo do mínimo da entidade (se houver) ou negativo, com o
 * montante em falta para o mínimo (ou para zero, sem mínimo).
 */
export function balanceAlerts(
  periods: { key: string; label: string }[],
  summary: { closing: string }[],
  minimum: bigint | null
) {
  const floor = minimum ?? 0n
  return periods.flatMap((p, i) => {
    const closing = cents(summary[i].closing)
    if (closing >= floor) return []
    return [
      {
        key: p.key,
        label: p.label,
        closing: summary[i].closing,
        shortfall: money(floor - closing),
        negative: closing < 0n,
      },
    ]
  })
}
