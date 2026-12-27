import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { toCsv, type ExportColumn, type ExportRow } from '#shared/export/tabular'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { rateOn } from '#modules/settings/index'
import {
  canRead,
  computeBase,
  entityOf,
  minimumOf,
  scopesOf,
  type Scopes,
} from '#modules/finance/application/forecast_service'
import {
  evaluateForecast,
  scenarioRow,
} from '#modules/finance/application/forecast_scenarios_service'
import { dbCents, dbRate, money, toFunctional } from '#modules/finance/domain/treasury'
import {
  aggregate,
  balanceAlerts,
  compareActuals,
  type ActualFlow,
} from '#modules/finance/domain/forecast'

/*
 * Previsto vs real, alerta de saldo mínimo e exportação CSV da previsão de tesouraria (Prompt 11, bloco 11.10c, D-091).
 *
 * - Real: movimentos CONFIRMADOS da tesouraria da entidade confirmados depois da publicação da versão (o que foi
 *   confirmado antes já estava no saldo real dela), agrupados pela data-valor; data-valor anterior ao primeiro período
 *   entra nele e é contada à parte. Assim saldo real da versão + fluxos reais = saldo real de hoje.
 * - Transferências entre contas da entidade (`TRANSFER`) não são entradas nem saídas: ficam à parte, com o efeito
 *   líquido na moeda funcional (≠ 0 só entre moedas diferentes ou com taxas de datas diferentes). Saldos de abertura de
 *   contas novas (`OPENING`) também ficam à parte. Movimentos sem taxa até à data-valor não entram e são listados.
 * - Câmbio: o real em moeda estrangeira converte-se à taxa mais recente até à data-valor e também à taxa gravada na
 *   versão; a diferença é o efeito de câmbio do desvio.
 * - Exportação CSV auditada da base, de um cenário, de uma versão ou do previsto vs real; textos neutralizados contra
 *   fórmulas pelo `toCsv`, números exactos.
 */

const today = () => new Date().toISOString().slice(0, 10)

async function versionRow(scope: TenantScope, id: string, s: Scopes) {
  if (!isUuid(id)) throw ApiError.notFound()
  const r = (
    await scope.trx.rawQuery(
      `select f.id, f.legal_entity_id, f.label, f.number, f.as_of::text as as_of, f.published_at, f.snapshot,
          f.currency
         from finance_cash_forecasts f where f.tenant_id = ? and f.id = ?`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
  if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
  return r
}

async function actualsOf(scope: TenantScope, v: any) {
  const snap = v.snapshot
  const functional = String(v.currency).trim()
  const versionRates = new Map<string, string>()
  for (const [c, r] of Object.entries((snap.rates ?? {}) as Record<string, any>))
    if (r?.rate) versionRates.set(c, String(r.rate))
  for (const a of snap.opening?.accounts ?? [])
    if (a.rate) versionRates.set(String(a.currency).trim(), String(a.rate))
  versionRates.set(functional, '1')

  const lastEnd = snap.periods[snap.periods.length - 1].end
  const txs = (
    await scope.trx.rawQuery(
      `select t.id, t.kind, t.direction, t.amount::text as amount, t.currency, t.value_date::text as value_date,
          t.transfer_id, a.code as account
         from treasury_transactions t join financial_accounts a on a.tenant_id = t.tenant_id and a.id = t.financial_account_id
        where t.tenant_id = ? and t.legal_entity_id = ? and t.status = 'CONFIRMED' and t.confirmed_at > ?
          and t.value_date <= least(?::date, current_date)
        order by t.value_date, t.id`,
      [scope.context.tenantId, v.legal_entity_id, v.published_at, lastEnd]
    )
  ).rows as any[]
  const rateCache = new Map<string, { rate: string; date: string } | null>()
  const rateAt = async (currency: string, date: string) => {
    if (currency === functional) return { rate: '1', date }
    const k = `${currency}|${date}`
    if (!rateCache.has(k)) {
      const r = await rateOn(scope, currency, functional, date)
      rateCache.set(k, r ? { rate: r.rate, date: r.validOn } : null)
    }
    return rateCache.get(k)!
  }
  const flows: ActualFlow[] = []
  const transfers = { count: 0, legs: 0, inflow: 0n, outflow: 0n }
  const openings = { count: 0, amount: 0n }
  const missingRate: { account: string; currency: string; amount: string; date: string }[] = []
  let backdated = 0
  const firstStart = snap.periods[0].start as string
  for (const t of txs) {
    const currency = String(t.currency).trim()
    const amount = dbCents(t.amount)
    const r = await rateAt(currency, t.value_date)
    if (!r) {
      missingRate.push({ account: t.account, currency, amount: money(amount), date: t.value_date })
      continue
    }
    const fn = toFunctional(amount, dbRate(r.rate))
    if (t.kind === 'TRANSFER') {
      transfers.legs++
      if (t.direction === 'IN') transfers.inflow += fn
      else {
        transfers.outflow += fn
        transfers.count++
      }
      continue
    }
    if (t.kind === 'OPENING') {
      openings.count++
      openings.amount += t.direction === 'IN' ? fn : -fn
      continue
    }
    if (t.value_date < firstStart) backdated++
    const vr = versionRates.get(currency)
    flows.push({
      date: t.value_date,
      direction: t.direction,
      functional: fn,
      atVersionRate: vr ? toFunctional(amount, dbRate(vr)) : null,
    })
  }
  const cmp = compareActuals(snap.periods, snap.summary, flows, today())
  return {
    version: {
      id: v.id as string,
      label: v.label as string,
      number: Number(v.number),
      asOf: v.as_of as string,
      publishedAt: new Date(v.published_at).toISOString(),
      scenario: snap.scenario ?? null,
      opening: snap.opening.total as string,
    },
    legalEntity: snap.legalEntity,
    today: today(),
    rows: cmp.rows,
    totals: cmp.totals,
    transfers: {
      count: transfers.count,
      inflow: money(transfers.inflow),
      outflow: money(transfers.outflow),
      netEffect: money(transfers.inflow - transfers.outflow),
    },
    openings: { count: openings.count, amount: money(openings.amount) },
    backdated,
    missingRate,
  }
}

const n = (v: string | null | undefined) => (v === null || v === undefined ? '' : v)

export class FinanceForecastActualsService {
  /** Previsto (versão publicada) vs real (tesouraria) por período. */
  actuals(context: TenantContext, versionId: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      return actualsOf(scope, await versionRow(scope, versionId, s))
    })
  }

  /**
   * CSV auditado: `BASE` (previsão base de agora), `SCENARIO` (cenário agora), `VERSION` (versão publicada) ou
   * `ACTUALS` (previsto vs real de uma versão). Uma linha por categoria e período mais os saldos e os alertas.
   */
  export(
    context: TenantContext,
    f: { legalEntityId: string; source: 'BASE' | 'SCENARIO' | 'VERSION' | 'ACTUALS'; id?: string }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const entity = await entityOf(scope, f.legalEntityId, s)
      if (f.source !== 'BASE' && !f.id)
        throw ApiError.validation([
          { path: 'id', code: 'REQUIRED', message: 'Indique o cenário ou a versão.' },
        ])
      let rows: ExportRow[] = []
      let columns: ExportColumn[]
      let name: string
      let entityId: string = entity.id
      if (f.source === 'ACTUALS') {
        const v = await versionRow(scope, f.id!, s)
        if (v.legal_entity_id !== entity.id) throw ApiError.notFound()
        const a = await actualsOf(scope, v)
        columns = [
          { key: 'period', label: 'Período' },
          { key: 'status', label: 'Estado' },
          { key: 'measure', label: 'Medida' },
          { key: 'forecast', label: 'Previsto', type: 'number' },
          { key: 'actual', label: 'Real', type: 'number' },
          { key: 'deviation', label: 'Desvio', type: 'number' },
          { key: 'pct', label: 'Desvio %', type: 'number' },
          { key: 'exchange', label: 'Efeito de câmbio', type: 'number' },
        ]
        const status: Record<string, string> = {
          CLOSED: 'Fechado',
          CURRENT: 'Em curso',
          FUTURE: 'Futuro',
        }
        for (const r of a.rows)
          for (const [m, label] of [
            ['inflow', 'Entradas'],
            ['outflow', 'Saídas'],
            ['net', 'Líquido'],
            ['closing', 'Saldo final'],
          ] as const)
            rows.push({
              period: r.label,
              status: status[r.status],
              measure: label,
              forecast: (r.forecast as any)[m],
              actual: r.actual ? (r.actual as any)[m] : '',
              deviation: r.deviation ? (r.deviation as any)[m] : '',
              pct: r.deviation ? n((r.deviation as any)[`${m}Pct`]) : '',
              exchange: m === 'net' && r.deviation ? n(r.deviation.exchange) : '',
            })
        rows.push({
          period: 'Transferências internas (fora das entradas e saídas)',
          measure: `${a.transfers.count} transferência(s)`,
          actual: a.transfers.netEffect,
        })
        name = `previsto-real-${entity.code}-${a.version.label.split(' ')[0]}-v${a.version.number}.csv`
        entityId = v.id
      } else {
        let x: any
        if (f.source === 'BASE') {
          const b = await computeBase(scope, entity)
          const agg = aggregate(b.periods, b.openingCents, b.details)
          const minimum = await minimumOf(scope, entity.id)
          x = {
            periods: b.periods,
            ...agg,
            opening: b.opening,
            alerts: balanceAlerts(b.periods, agg.summary, minimum),
            asOf: b.asOf,
          }
          name = `previsao-${entity.code}-base-${b.asOf}.csv`
        } else if (f.source === 'SCENARIO') {
          const sc = await scenarioRow(scope, f.id!)
          if (!sc || sc.legal_entity_id !== entity.id) throw ApiError.notFound()
          x = await evaluateForecast(scope, entity, sc)
          name = `previsao-${entity.code}-${x.scenario.code}-${x.asOf}.csv`
          entityId = f.id!
        } else {
          const v = await versionRow(scope, f.id!, s)
          if (v.legal_entity_id !== entity.id) throw ApiError.notFound()
          x = v.snapshot
          name = `previsao-${entity.code}-versao-${v.number}-${x.asOf}.csv`
          entityId = v.id
        }
        columns = [
          { key: 'section', label: 'Secção' },
          { key: 'category', label: 'Categoria' },
          { key: 'period', label: 'Período' },
          { key: 'start', label: 'Início' },
          { key: 'end', label: 'Fim' },
          { key: 'amount', label: 'Valor', type: 'number' },
          { key: 'currency', label: 'Moeda' },
        ]
        const periods = x.periods as { key: string; label: string; start: string; end: string }[]
        for (const r of x.rows as any[])
          r.amounts.forEach((a: string, i: number) => {
            if (a === '0.00') return
            rows.push({
              section: r.direction === 'IN' ? 'Entradas' : 'Saídas',
              category: r.category,
              period: periods[i].label,
              start: periods[i].start,
              end: periods[i].end,
              amount: a,
              currency: entity.currency,
            })
          })
        x.summary.forEach((sm: any, i: number) => {
          rows.push({
            section: 'Saldo final previsto',
            category: '',
            period: periods[i].label,
            start: periods[i].start,
            end: periods[i].end,
            amount: sm.closing,
            currency: entity.currency,
          })
        })
        for (const l of (x.manualLines ?? []) as any[])
          rows.push({
            section: l.direction === 'IN' ? 'Linha manual (entrada)' : 'Linha manual (saída)',
            category: l.description,
            period: l.date,
            start: l.date,
            end: l.date,
            amount: l.amount,
            currency: l.currency,
          })
        for (const al of (x.alerts ?? []) as any[])
          rows.push({
            section: al.negative ? 'Alerta: saldo negativo' : 'Alerta: abaixo do saldo mínimo',
            category: 'Em falta',
            period: al.label,
            amount: al.shortfall,
            currency: entity.currency,
          })
        rows = [
          {
            section: `Saldo real em ${x.asOf}`,
            category: '',
            period: '',
            amount: x.opening.total,
            currency: entity.currency,
          },
          ...rows,
        ]
      }
      await audit(scope, {
        action: 'finance_forecast.exported',
        entityType:
          f.source === 'BASE'
            ? 'legal_entity'
            : f.source === 'SCENARIO'
              ? 'finance_forecast_scenario'
              : 'finance_cash_forecast',
        entityId,
        metadata: { legalEntityId: entity.id, source: f.source, format: 'csv', rows: rows.length },
      })
      return {
        buffer: toCsv(columns, rows),
        fileName: name,
        contentType: 'text/csv; charset=utf-8',
      }
    })
  }
}
