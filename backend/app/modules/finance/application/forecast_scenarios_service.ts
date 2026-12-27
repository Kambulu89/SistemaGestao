import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import {
  canRead,
  computeBase,
  covers,
  minimumOf,
  detailView,
  entityOf,
  scopesOf,
  type ForecastDetail,
  type ForecastEntity,
  type Scopes,
} from '#modules/finance/application/forecast_service'
import { cents, dbCents, dbRate, money, toFunctional } from '#modules/finance/domain/treasury'
import {
  aggregate,
  applyScenario,
  balanceAlerts,
  parseRate,
  periodOf,
  rateText,
  SCENARIO_SOURCES,
} from '#modules/finance/domain/forecast'

/*
 * Cenários da previsão de tesouraria e versões publicadas (Prompt 11, bloco 11.10b, D-090). Permissões no âmbito da
 * entidade: `finance.forecast.read` consulta; `finance.forecast.manage` prepara cenários (pressupostos e linhas
 * manuais); `finance.forecast.publish` publica versões fixas (P5a: sem aprovação de outra pessoa, com auditoria).
 *
 * - Um cenário calcula-se sempre por cima da previsão base do momento e nunca mexe em nada real.
 * - Publicar grava a fotografia completa do cálculo (saldo real, períodos, linhas, saldos, detalhe, pressupostos, linhas
 *   manuais, taxas e excluídos). O que mudar depois nos documentos ou no cenário não altera a versão; a base de dados
 *   recusa alterá-la ou apagá-la. A numeração é por entidade e cenário (a base é o cenário nulo), sob bloqueio e com
 *   chave única.
 */

const CODE = /^[A-Z0-9][A-Z0-9._-]{0,19}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const CURRENCY = /^[A-Z]{3}$/
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

function normalizeScenario(raw: Record<string, unknown>, creating: boolean) {
  const issues: ErrorDetail[] = []
  const code = text(raw.code).toUpperCase()
  const name = text(raw.name)
  if (creating && !CODE.test(code))
    issues.push({
      path: 'code',
      code: 'INVALID',
      message: 'Até 20 caracteres: letras, algarismos, . _ -.',
    })
  if (name.length < 3 || name.length > 120)
    issues.push({ path: 'name', code: 'LENGTH', message: 'Entre 3 e 120 caracteres.' })
  const delay = raw.receivableDelayDays === undefined ? 0 : Number(raw.receivableDelayDays)
  if (!Number.isInteger(delay) || delay < 0 || delay > 365)
    issues.push({
      path: 'receivableDelayDays',
      code: 'INVALID',
      message: 'Dias inteiros entre 0 e 365.',
    })
  const rate = raw.collectionRate === undefined ? 1_000_000n : parseRate(raw.collectionRate)
  if (rate === null)
    issues.push({
      path: 'collectionRate',
      code: 'INVALID',
      message: 'Percentagem entre 0 e 100, até 4 casas decimais.',
    })
  const sources = Array.isArray(raw.excludedSources) ? raw.excludedSources : []
  if (
    !Array.isArray(raw.excludedSources ?? []) ||
    sources.some((x) => typeof x !== 'string' || !(x in SCENARIO_SOURCES))
  )
    issues.push({
      path: 'excludedSources',
      code: 'INVALID',
      message: `Fontes: ${Object.keys(SCENARIO_SOURCES).join(', ')}.`,
    })
  const notes = text(raw.notes).slice(0, 500) || null
  return {
    issues,
    code,
    name,
    delay,
    rate: rate ?? 1_000_000n,
    sources: [...new Set(sources as string[])],
    notes,
  }
}

function normalizeLines(raw: unknown) {
  const issues: ErrorDetail[] = []
  const lines: {
    date: string
    direction: 'IN' | 'OUT'
    currency: string
    amount: bigint
    description: string
  }[] = []
  if (!Array.isArray(raw) || raw.length > 200) {
    issues.push({ path: 'lines', code: 'INVALID', message: 'Lista de até 200 linhas.' })
    return { issues, lines }
  }
  raw.forEach((x: any, i) => {
    const p = `lines.${i}`
    const date = text(x?.date)
    const direction = text(x?.direction)
    const currency = text(x?.currency).toUpperCase()
    const amount = cents(x?.amount)
    const description = text(x?.description)
    if (!DATE.test(date) || Number.isNaN(Date.parse(date)))
      issues.push({ path: `${p}.date`, code: 'INVALID', message: 'Data AAAA-MM-DD.' })
    if (direction !== 'IN' && direction !== 'OUT')
      issues.push({ path: `${p}.direction`, code: 'INVALID', message: 'Entrada ou saída.' })
    if (!CURRENCY.test(currency))
      issues.push({ path: `${p}.currency`, code: 'INVALID', message: 'Moeda ISO de 3 letras.' })
    if (amount === null || amount <= 0n)
      issues.push({ path: `${p}.amount`, code: 'INVALID', message: 'Valor > 0 com até 2 casas.' })
    if (description.length < 3 || description.length > 200)
      issues.push({
        path: `${p}.description`,
        code: 'LENGTH',
        message: 'Entre 3 e 200 caracteres.',
      })
    if (issues.some((d) => d.path.startsWith(`${p}.`))) return
    lines.push({
      date,
      direction: direction as 'IN' | 'OUT',
      currency,
      amount: amount!,
      description,
    })
  })
  return { issues, lines }
}

export async function scenarioRow(scope: TenantScope, id: string, lock = false) {
  if (!isUuid(id)) throw ApiError.notFound()
  return (
    await scope.trx.rawQuery(
      `select * from finance_forecast_scenarios where tenant_id = ? and id = ?${lock ? ' for update' : ''}`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
}

async function linesOf(scope: TenantScope, id: string) {
  return (
    (
      await scope.trx.rawQuery(
        `select id, flow_date::text as d, direction, currency, amount::text as amount, description
           from finance_forecast_scenario_lines where tenant_id = ? and scenario_id = ? order by flow_date, created_at, id`,
        [scope.context.tenantId, id]
      )
    ).rows as any[]
  ).map((l) => ({
    id: l.id as string,
    date: l.d as string,
    direction: l.direction as 'IN' | 'OUT',
    currency: String(l.currency).trim(),
    amount: money(dbCents(l.amount)),
    description: l.description as string,
  }))
}

function scenarioView(r: any, s: Scopes, lines?: Awaited<ReturnType<typeof linesOf>>) {
  return {
    id: r.id as string,
    version: Number(r.version),
    legalEntityId: r.legal_entity_id as string,
    code: r.code as string,
    name: r.name as string,
    receivableDelayDays: Number(r.receivable_delay_days),
    collectionRate: rateText(dbRate4(r.collection_rate)),
    excludedSources: (r.excluded_sources as string[]) ?? [],
    notes: (r.notes as string) ?? null,
    status: r.status as string,
    lines,
    can: {
      manage: r.status === 'ACTIVE' && covers(s.manage, r.legal_entity_id),
      publish: covers(s.publish, r.legal_entity_id),
    },
  }
}
/** `numeric(7,4)` da base → inteiro com 4 casas. */
function dbRate4(v: unknown) {
  const [i, f = ''] = String(v ?? '0').split('.')
  return BigInt(i) * 10_000n + BigInt((f + '0000').slice(0, 4))
}

/** Calcula a previsão de um cenário (ou só a base) e devolve o resultado completo, pronto a mostrar ou a publicar. */
export async function evaluateForecast(
  scope: TenantScope,
  entity: ForecastEntity,
  scenario: any | null
) {
  const base = await computeBase(scope, entity)
  const manualLines = scenario ? await linesOf(scope, scenario.id) : []
  const missingRate = [...base.missingRate]
  const manual: ForecastDetail[] = []
  for (const l of manualLines) {
    const r = await base.rateOf(l.currency)
    if (!r) {
      missingRate.push({
        kind: l.direction === 'IN' ? 'MANUAL_IN' : 'MANUAL_OUT',
        ref: l.description,
        party: null,
        currency: l.currency,
        amount: l.amount,
        date: l.date,
      })
      continue
    }
    const i = periodOf(base.periods, l.date)
    manual.push({
      level: 6,
      category: l.direction === 'IN' ? 'MANUAL_IN' : 'MANUAL_OUT',
      direction: l.direction,
      date: l.date,
      functional: toFunctional(dbCents(l.amount), dbRate(r.rate)),
      overdue: false,
      periodKey: i < 0 ? null : base.periods[i].key,
      ref: l.description,
      party: null,
      sourceType: 'SCENARIO_LINE',
      sourceId: l.id,
      currency: l.currency,
      amount: l.amount,
      rate: r.rate,
      rateDate: r.date,
      promised: false,
      netOfTax: false,
    })
  }
  const assumptions = scenario
    ? {
        receivableDelayDays: Number(scenario.receivable_delay_days),
        collectionRate: rateText(dbRate4(scenario.collection_rate)),
        excludedSources: (scenario.excluded_sources as string[]) ?? [],
      }
    : { receivableDelayDays: 0, collectionRate: '100.0000', excludedSources: [] as string[] }
  const applied = applyScenario(
    base.periods,
    base.details,
    {
      delayDays: assumptions.receivableDelayDays,
      collectionRate: dbRate4(assumptions.collectionRate),
      excludedSources: assumptions.excludedSources,
    },
    manual
  )
  const agg = aggregate(base.periods, base.openingCents, applied.items)
  const minimum = await minimumOf(scope, entity.id)
  return {
    legalEntity: entity,
    scenario: scenario
      ? { id: scenario.id as string, code: scenario.code as string, name: scenario.name as string }
      : null,
    asOf: base.asOf,
    horizonEnd: base.horizonEnd,
    periods: base.periods,
    opening: base.opening,
    rows: agg.rows,
    summary: agg.summary,
    overdue: agg.overdue,
    lowest: agg.lowest,
    minimumBalance: minimum === null ? null : money(minimum),
    alerts: balanceAlerts(base.periods, agg.summary, minimum),
    assumptions,
    manualLines,
    adjustments: {
      uncollected: money(applied.uncollected),
      excludedBySource: {
        count: applied.excluded.count,
        inflow: money(applied.excluded.inflow),
        outflow: money(applied.excluded.outflow),
      },
      beyondHorizon: {
        count: applied.beyond.count,
        inflow: money(applied.beyond.inflow),
        outflow: money(applied.beyond.outflow),
      },
    },
    excluded: { missingRate, unpriced: base.unpriced },
    rates: Object.fromEntries(base.rates),
    details: applied.items,
  }
}

const VERSION_COLUMNS = `select f.id, f.legal_entity_id, f.scenario_id, f.number, f.label, f.as_of::text as as_of,
    f.horizon_end::text as horizon_end, f.currency, f.opening::text as opening, f.lowest_closing::text as lowest,
    f.published_at, u.full_name as publisher, s.code as scenario_code
  from finance_cash_forecasts f
  left join users u on u.id = f.published_by
  left join finance_forecast_scenarios s on s.tenant_id = f.tenant_id and s.id = f.scenario_id`

function versionView(r: any) {
  return {
    id: r.id as string,
    legalEntityId: r.legal_entity_id as string,
    scenarioId: (r.scenario_id as string) ?? null,
    scenarioCode: (r.scenario_code as string) ?? null,
    number: Number(r.number),
    label: r.label as string,
    asOf: r.as_of as string,
    horizonEnd: r.horizon_end as string,
    currency: String(r.currency).trim(),
    opening: money(dbCents(r.opening)),
    lowestClosing: r.lowest === null ? null : money(dbCents(r.lowest)),
    publishedBy: (r.publisher as string) ?? null,
    publishedAt: new Date(r.published_at).toISOString(),
  }
}

async function entityFor(scope: TenantScope, le: unknown) {
  const s = await scopesOf(scope)
  return { s, entity: await entityOf(scope, le, s) }
}

export class FinanceForecastScenarioService {
  list(context: TenantContext, legalEntityId: string) {
    return runInTenant(context, async (scope) => {
      const { s, entity } = await entityFor(scope, legalEntityId)
      const rows = (
        await scope.trx.rawQuery(
          `select * from finance_forecast_scenarios where tenant_id = ? and legal_entity_id = ?
            order by status, code`,
          [context.tenantId, entity.id]
        )
      ).rows as any[]
      return rows.map((r) => scenarioView(r, s))
    })
  }

  show(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const r = await scenarioRow(scope, id)
      if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
      return scenarioView(r, s, await linesOf(scope, id))
    })
  }

  create(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const { s, entity } = await entityFor(scope, raw.legalEntityId)
      if (!covers(s.manage, entity.id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não prepara cenários desta entidade.')
      const n = normalizeScenario(raw, true)
      fail(n.issues)
      let id: string
      try {
        id = (
          (
            await scope.trx.rawQuery(
              `insert into finance_forecast_scenarios (tenant_id, legal_entity_id, code, name, receivable_delay_days,
                  collection_rate, excluded_sources, notes, created_by, updated_by)
               values (?, ?, ?, ?, ?, ?, ?::text[], ?, ?, ?) returning id`,
              [
                context.tenantId,
                entity.id,
                n.code,
                n.name,
                n.delay,
                rateText(n.rate),
                n.sources,
                n.notes,
                context.userId,
                context.userId,
              ] as never[]
            )
          ).rows[0] as any
        ).id
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict('CODE_TAKEN', 'Já há um cenário desta entidade com este código.')
        throw e
      }
      await audit(scope, {
        action: 'finance_forecast_scenario.created',
        entityType: 'finance_forecast_scenario',
        entityId: id,
        metadata: {
          legalEntityId: entity.id,
          code: n.code,
          receivableDelayDays: n.delay,
          collectionRate: rateText(n.rate),
          excludedSources: n.sources,
        },
      })
      return scenarioView(await scenarioRow(scope, id), s, [])
    })
  }

  update(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const r = await scenarioRow(scope, id, true)
      if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, r.legal_entity_id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não prepara cenários desta entidade.')
      if (Number(raw.expectedVersion) !== Number(r.version))
        throw ApiError.versionConflict(Number(r.version))
      if (r.status !== 'ACTIVE')
        throw ApiError.conflict('INVALID_STATE', 'Um cenário arquivado não se altera.')
      const n = normalizeScenario(raw, false)
      const l = raw.lines === undefined ? null : normalizeLines(raw.lines)
      fail([...n.issues, ...(l?.issues ?? [])])
      const t = context.tenantId
      await scope.trx.rawQuery(
        `update finance_forecast_scenarios set name = ?, receivable_delay_days = ?, collection_rate = ?,
            excluded_sources = ?::text[], notes = ?, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [n.name, n.delay, rateText(n.rate), n.sources, n.notes, context.userId, t, id] as never[]
      )
      if (l) {
        await scope.trx.rawQuery(
          `delete from finance_forecast_scenario_lines where tenant_id = ? and scenario_id = ?`,
          [t, id]
        )
        for (const x of l.lines)
          await scope.trx.rawQuery(
            `insert into finance_forecast_scenario_lines (tenant_id, scenario_id, flow_date, direction, currency, amount,
                description, created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              t,
              id,
              x.date,
              x.direction,
              x.currency,
              money(x.amount),
              x.description,
              context.userId,
              context.userId,
            ]
          )
      }
      await audit(scope, {
        action: 'finance_forecast_scenario.updated',
        entityType: 'finance_forecast_scenario',
        entityId: id,
        changes: {
          receivableDelayDays: { from: Number(r.receivable_delay_days), to: n.delay },
          collectionRate: { from: rateText(dbRate4(r.collection_rate)), to: rateText(n.rate) },
          excludedSources: { from: r.excluded_sources, to: n.sources },
        },
        metadata: l ? { lines: l.lines.length } : undefined,
      })
      return scenarioView(await scenarioRow(scope, id), s, await linesOf(scope, id))
    })
  }

  archive(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const r = await scenarioRow(scope, id, true)
      if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, r.legal_entity_id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não prepara cenários desta entidade.')
      if (Number(raw.expectedVersion) !== Number(r.version))
        throw ApiError.versionConflict(Number(r.version))
      if (r.status !== 'ACTIVE')
        throw ApiError.conflict('INVALID_STATE', 'O cenário já está arquivado.')
      await scope.trx.rawQuery(
        `update finance_forecast_scenarios set status = 'ARCHIVED', version = version + 1, updated_at = now(),
            updated_by = ? where tenant_id = ? and id = ?`,
        [context.userId, context.tenantId, id]
      )
      await audit(scope, {
        action: 'finance_forecast_scenario.archived',
        entityType: 'finance_forecast_scenario',
        entityId: id,
        metadata: { code: r.code },
      })
      return scenarioView(await scenarioRow(scope, id), s, await linesOf(scope, id))
    })
  }

  /** Previsão do cenário, calculada agora por cima da base. */
  evaluate(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const r = await scenarioRow(scope, id)
      if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
      const entity = await entityOf(scope, r.legal_entity_id, s)
      const x = await evaluateForecast(scope, entity, r)
      const { details, ...rest } = x
      return { ...rest, items: details.map(detailView), canPublish: covers(s.publish, entity.id) }
    })
  }

  /** Publica uma versão fixa da base (`scenarioId` nulo) ou de um cenário activo. */
  publish(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const { s, entity } = await entityFor(scope, raw.legalEntityId)
      if (!covers(s.publish, entity.id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não publica previsões desta entidade.')
      const t = context.tenantId
      let scenario: any = null
      if (raw.scenarioId !== undefined && raw.scenarioId !== null) {
        scenario = await scenarioRow(scope, String(raw.scenarioId), true)
        if (!scenario || scenario.legal_entity_id !== entity.id) throw ApiError.notFound()
        if (scenario.status !== 'ACTIVE')
          throw ApiError.conflict('INVALID_STATE', 'Um cenário arquivado não se publica.')
      } else {
        // A base não tem linha própria para bloquear: bloqueio transaccional por entidade (e a chave única).
        await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
          `cash-forecast:${t}:${entity.id}`,
        ])
      }
      const x = await evaluateForecast(scope, entity, scenario)
      const number =
        Number(
          (
            (
              await scope.trx.rawQuery(
                `select coalesce(max(number), 0) as n from finance_cash_forecasts
                  where tenant_id = ? and legal_entity_id = ? and scenario_id is not distinct from ?`,
                [t, entity.id, scenario?.id ?? null]
              )
            ).rows[0] as any
          ).n
        ) + 1
      const label = `${scenario ? scenario.code : 'BASE'} v${number} · ${x.asOf}`
      const snapshot = {
        legalEntity: x.legalEntity,
        scenario: x.scenario,
        asOf: x.asOf,
        horizonEnd: x.horizonEnd,
        periods: x.periods,
        opening: x.opening,
        rows: x.rows,
        summary: x.summary,
        overdue: x.overdue,
        lowest: x.lowest,
        minimumBalance: x.minimumBalance,
        alerts: x.alerts,
        assumptions: x.assumptions,
        manualLines: x.manualLines,
        adjustments: x.adjustments,
        excluded: x.excluded,
        rates: x.rates,
        items: x.details.map(detailView),
      }
      let id: string
      try {
        id = (
          (
            await scope.trx.rawQuery(
              `insert into finance_cash_forecasts (tenant_id, legal_entity_id, scenario_id, number, label, as_of,
                  horizon_end, currency, opening, lowest_closing, snapshot, published_by, published_at, created_by,
                  updated_by)
               values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, now(), ?, ?) returning id`,
              [
                t,
                entity.id,
                scenario?.id ?? null,
                number,
                label,
                x.asOf,
                x.horizonEnd,
                entity.currency,
                x.opening.total,
                x.lowest?.closing ?? null,
                JSON.stringify(snapshot),
                context.userId,
                context.userId,
                context.userId,
              ] as never[]
            )
          ).rows[0] as any
        ).id
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict(
            'VERSION_TAKEN',
            'Outra publicação usou este número; tente de novo.'
          )
        throw e
      }
      await audit(scope, {
        action: 'finance_cash_forecast.published',
        entityType: 'finance_cash_forecast',
        entityId: id,
        metadata: {
          legalEntityId: entity.id,
          scenarioId: scenario?.id ?? null,
          number,
          asOf: x.asOf,
          opening: x.opening.total,
          lowest: x.lowest,
        },
      })
      return this.versionIn(scope, id, s)
    })
  }

  versions(context: TenantContext, legalEntityId: string) {
    return runInTenant(context, async (scope) => {
      const { entity } = await entityFor(scope, legalEntityId)
      return (
        (
          await scope.trx.rawQuery(
            `${VERSION_COLUMNS} where f.tenant_id = ? and f.legal_entity_id = ? order by f.published_at desc, f.number desc`,
            [context.tenantId, entity.id]
          )
        ).rows as any[]
      ).map(versionView)
    })
  }

  version(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => this.versionIn(scope, id, await scopesOf(scope)))
  }

  private async versionIn(scope: TenantScope, id: string, s: Scopes) {
    if (!isUuid(id)) throw ApiError.notFound()
    const r = (
      await scope.trx.rawQuery(
        `${VERSION_COLUMNS.replace('f.horizon_end::text as horizon_end,', 'f.horizon_end::text as horizon_end, f.snapshot,')} where f.tenant_id = ? and f.id = ?`,
        [scope.context.tenantId, id]
      )
    ).rows[0] as any
    if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
    return { ...versionView(r), snapshot: r.snapshot }
  }

  /**
   * Comparação lado a lado: a base de agora, cenários activos (calculados agora) e versões publicadas (como foram
   * publicadas). As colunas usam os períodos de agora; uma versão publicada noutra data só mostra os períodos que
   * coincidem (mesmo início e fim). O saldo inicial é sempre o real da data de cada coluna.
   */
  compare(
    context: TenantContext,
    f: { legalEntityId: string; scenarioIds: string[]; versionIds: string[] }
  ) {
    return runInTenant(context, async (scope) => {
      const { s, entity } = await entityFor(scope, f.legalEntityId)
      const base = await evaluateForecast(scope, entity, null)
      const column = (
        kind: string,
        id: string | null,
        label: string,
        x: { asOf: string; opening: { total: string }; periods: any[]; summary: any[]; lowest: any }
      ) => {
        const byRange = new Map(
          x.periods.map((p: any, i: number) => [`${p.start}|${p.end}`, x.summary[i]])
        )
        return {
          kind,
          id,
          label,
          asOf: x.asOf,
          opening: x.opening.total,
          lowest: x.lowest,
          closing: base.periods.map((p) => byRange.get(`${p.start}|${p.end}`)?.closing ?? null),
          inflow: money(x.summary.reduce((t: bigint, r: any) => t + dbCents(r.inflow), 0n)),
          outflow: money(x.summary.reduce((t: bigint, r: any) => t + dbCents(r.outflow), 0n)),
        }
      }
      const columns = [column('BASE', null, 'Base (agora)', base)]
      for (const id of [...new Set(f.scenarioIds)].slice(0, 5)) {
        const r = await scenarioRow(scope, id)
        if (!r || r.legal_entity_id !== entity.id || !canRead(s, r.legal_entity_id))
          throw ApiError.notFound()
        columns.push(
          column('SCENARIO', r.id, `${r.code} (agora)`, await evaluateForecast(scope, entity, r))
        )
      }
      for (const id of [...new Set(f.versionIds)].slice(0, 5)) {
        const v = await this.versionIn(scope, id, s)
        if (v.legalEntityId !== entity.id) throw ApiError.notFound()
        columns.push(column('VERSION', v.id, v.label, v.snapshot))
      }
      return {
        legalEntity: entity,
        periods: base.periods,
        columns,
      }
    })
  }
}
