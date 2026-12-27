import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { rateOn } from '#modules/settings/index'
import { budgetableAccounts, budgetActuals, fiscalYearsForBudget } from '#modules/accounting/index'
import { salesForecastItems, salesForecastPromises } from '#modules/sales/index'
import { procurementForecastOrders } from '#modules/procurement/index'
import { titleSchedules } from '#modules/finance/application/titles_service'
import {
  cents as parseCents,
  dbCents,
  dbRate,
  money,
  toFunctional,
} from '#modules/finance/domain/treasury'
import {
  aggregate,
  balanceAlerts,
  budgetResidual,
  endOfMonth,
  forecastPeriods,
  periodOf,
  placeInstallment,
  uncovered,
  type ForecastItem,
} from '#modules/finance/domain/forecast'

/*
 * Previsão de tesouraria — base (Prompt 11, bloco 11.10a, D-089). Só leitura: nada se grava na tesouraria, nos títulos
 * nem nos documentos; tudo se lê pelos contratos das outras áreas. Permissões no âmbito da entidade legal:
 * `finance.forecast.read` consulta; `finance.forecast.manage` indica as contas do orçamento sem efeito em caixa.
 *
 * - Data de referência: hoje (o saldo real das contas é o actual, por isso a previsão parte sempre de hoje).
 * - Horizonte (P1a): 13 semanas e depois meses até ao fim do exercício seguinte ao da data de referência; sem esse
 *   exercício, até 12 meses depois do fim do exercício corrente (ou de hoje).
 * - Fontes e precedência (P2a): 1 pagamentos registados e lotes aprovados (o que já está decidido); 2 prestações em
 *   aberto dos títulos pelo saldo ainda não coberto pelo nível 1; 3 encomendas de venda e ordens de compra pela parte
 *   por facturar; 4 facturação recorrente ainda não gerada; 5 orçamento residual por período (orçado − realizado já
 *   lançado − níveis 1–4 no período), sem as contas marcadas como sem efeito em caixa. Documentos com imposto;
 *   recorrência e orçamento líquidos de imposto (o imposto só se conhece na emissão).
 * - Vencidos (P3a): com promessa válida → data prometida; sem ela → hoje, em linhas próprias "vencido".
 * - Moeda (P4a): tudo na moeda funcional à taxa mais recente até hoje, com o valor e a moeda originais, a taxa e a data
 *   da taxa no detalhe; sem taxa → fica de fora e é listado em "excluídos por falta de taxa".
 */

export const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const today = () => new Date().toISOString().slice(0, 10)
const max = (a: string, b: string) => (a > b ? a : b)

export async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.forecast.read'),
    manage: await permissionScope(scope, 'finance.forecast.manage'),
    publish: await permissionScope(scope, 'finance.forecast.publish'),
  }
}
export type Scopes = Awaited<ReturnType<typeof scopesOf>>
export const canRead = (s: Scopes, le: string) =>
  covers(s.read, le) || covers(s.manage, le) || covers(s.publish, le)

export async function entityOf(scope: TenantScope, le: unknown, s: Scopes) {
  if (typeof le !== 'string' || !isUuid(le) || !canRead(s, le)) throw ApiError.notFound()
  const e = (
    await scope.trx.rawQuery(
      `select id, code, legal_name, functional_currency from legal_entities where tenant_id = ? and id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
  if (!e) throw ApiError.notFound()
  return {
    id: e.id as string,
    code: e.code as string,
    name: e.legal_name as string,
    currency: String(e.functional_currency).trim(),
  }
}

export interface ForecastDetail extends ForecastItem {
  periodKey: string | null
  ref: string
  party: string | null
  sourceType: string
  sourceId: string
  currency: string
  /** Valor original (texto, 2 casas) na moeda do documento. */
  amount: string
  rate: string
  rateDate: string
  promised: boolean
  netOfTax: boolean
}

async function horizonEnd(scope: TenantScope, le: string, asOf: string) {
  const years = (await fiscalYearsForBudget(scope, le)).sort((a, b) =>
    a.startDate.localeCompare(b.startDate)
  )
  const current = years.find((y) => y.startDate <= asOf && asOf <= y.endDate)
  const after = current?.endDate ?? asOf
  const next = years.find((y) => y.startDate > after)
  if (next) return next.endDate
  const d = new Date(`${after}T00:00:00Z`)
  return endOfMonth(
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 12, 1)).toISOString().slice(0, 10)
  )
}

export type ForecastEntity = Awaited<ReturnType<typeof entityOf>>

/** Calcula a previsão base de uma entidade (sem gravar nada). Reutilizada pelos cenários e pela publicação. */
export async function computeBase(scope: TenantScope, entity: ForecastEntity) {
  const t = scope.context.tenantId
  const le = entity.id
  const asOf = today()
  const end = await horizonEnd(scope, le, asOf)
  const periods = forecastPeriods(asOf, end)
  const lastDay = periods[periods.length - 1].end

  // Câmbio (P4a): taxa mais recente até hoje para a moeda funcional.
  const rates = new Map<string, { rate: string; date: string } | null>()
  const rateOf = async (currency: string) => {
    if (currency === entity.currency) return { rate: '1', date: asOf }
    if (!rates.has(currency)) {
      const r = await rateOn(scope, currency, entity.currency, asOf)
      rates.set(currency, r ? { rate: r.rate, date: r.validOn } : null)
    }
    return rates.get(currency)!
  }
  const details: ForecastDetail[] = []
  const missingRate: {
    kind: string
    ref: string
    party: string | null
    currency: string
    amount: string
    date: string | null
  }[] = []
  const push = async (
    d: Omit<ForecastDetail, 'functional' | 'rate' | 'rateDate' | 'periodKey'>,
    cents: bigint
  ) => {
    if (cents <= 0n) return
    const r = await rateOf(d.currency)
    if (!r) {
      missingRate.push({
        kind: d.category,
        ref: d.ref,
        party: d.party,
        currency: d.currency,
        amount: money(cents),
        date: d.date,
      })
      return
    }
    const i = periodOf(periods, d.date)
    details.push({
      ...d,
      functional: toFunctional(cents, dbRate(r.rate)),
      rate: r.rate,
      rateDate: r.date,
      periodKey: i < 0 ? null : periods[i].key,
    })
  }

  // Saldo inicial real (contas e caixas activas da entidade).
  const accounts = (
    await scope.trx.rawQuery(
      `select id, code, name, kind, currency, balance::text as balance from financial_accounts
        where tenant_id = ? and legal_entity_id = ? and status = 'ACTIVE' order by kind, code`,
      [t, le]
    )
  ).rows as any[]
  let opening = 0n
  const openingAccounts = []
  for (const a of accounts) {
    const currency = String(a.currency).trim()
    const balance = dbCents(a.balance)
    const r = await rateOf(currency)
    if (!r) {
      missingRate.push({
        kind: 'OPENING',
        ref: `${a.code} — ${a.name}`,
        party: null,
        currency,
        amount: money(balance),
        date: null,
      })
      continue
    }
    const functional = toFunctional(balance, dbRate(r.rate))
    opening += functional
    openingAccounts.push({
      id: a.id as string,
      code: a.code as string,
      name: a.name as string,
      kind: a.kind as string,
      currency,
      balance: money(balance),
      rate: r.rate,
      rateDate: r.date,
      functional: money(functional),
    })
  }

  // Nível 1: pagamentos registados por executar e lotes aprovados por executar.
  const coverage = new Map<string, bigint>()
  const addCover = (title: string, v: bigint) =>
    coverage.set(title, (coverage.get(title) ?? 0n) + v)
  const payments = (
    await scope.trx.rawQuery(
      `select id, direction, currency, amount::text as amount, value_date::text as d, reference, party_label
         from finance_payments where tenant_id = ? and legal_entity_id = ? and status = 'PENDING'`,
      [t, le]
    )
  ).rows as any[]
  for (const p of payments)
    await push(
      {
        level: 1,
        category: p.direction === 'IN' ? 'PAYMENT_IN' : 'PAYMENT_OUT',
        direction: p.direction,
        date: max(p.d, asOf),
        overdue: false,
        ref: p.reference ?? '',
        party: p.party_label,
        sourceType: 'PAYMENT',
        sourceId: p.id,
        currency: String(p.currency).trim(),
        amount: money(dbCents(p.amount)),
        promised: false,
        netOfTax: false,
      },
      dbCents(p.amount)
    )
  if (payments.length)
    for (const a of (
      await scope.trx.rawQuery(
        `select title_id, sum(amount)::text as s from finance_payment_allocations
          where tenant_id = ? and payment_id = any(?::uuid[]) group by title_id`,
        [t, payments.map((p) => p.id)]
      )
    ).rows as any[])
      addCover(a.title_id, dbCents(a.s))
  const instructions = (
    await scope.trx.rawQuery(
      `select b.id as batch_id, b.reference, b.currency, b.value_date::text as d, i.title_id, i.party_label,
              i.amount::text as amount, t.kind
         from finance_payment_batches b
         join finance_payment_instructions i on i.tenant_id = b.tenant_id and i.batch_id = b.id
         join finance_titles t on t.tenant_id = i.tenant_id and t.id = i.title_id
        where b.tenant_id = ? and b.legal_entity_id = ? and b.status = 'APPROVED' and i.status = 'PENDING'`,
      [t, le]
    )
  ).rows as any[]
  for (const i of instructions) {
    addCover(i.title_id, dbCents(i.amount))
    await push(
      {
        level: 1,
        category: 'BATCH',
        direction: i.kind === 'RECEIVABLE' ? 'IN' : 'OUT',
        date: max(i.d, asOf),
        overdue: false,
        ref: i.reference,
        party: i.party_label,
        sourceType: 'PAYMENT_BATCH',
        sourceId: i.batch_id,
        currency: String(i.currency).trim(),
        amount: money(dbCents(i.amount)),
        promised: false,
        netOfTax: false,
      },
      dbCents(i.amount)
    )
  }

  // Nível 2: prestações em aberto pelo saldo não coberto; vencidos para a promessa válida ou para hoje.
  const promises = new Map<string, string>()
  for (const p of await salesForecastPromises(scope, le, asOf))
    for (const inv of p.invoiceIds) if (!promises.has(inv)) promises.set(inv, p.promisedDate)
  for (const { title, rows } of await titleSchedules(scope, le, asOf)) {
    const isIn = title.kind === 'RECEIVABLE'
    const base = isIn
      ? 'RECEIVABLE'
      : title.originType === 'PAYROLL_OBLIGATION'
        ? 'PAYROLL'
        : 'PAYABLE'
    const promise =
      title.originType === 'SALES_INVOICE' ? (promises.get(title.originId) ?? null) : null
    for (const r of uncovered(rows, coverage.get(title.id) ?? 0n)) {
      if (r.open <= 0n) continue
      const place = placeInstallment(r.dueDate, asOf, promise)
      await push(
        {
          level: 2,
          category: place.overdue ? `${isIn ? 'RECEIVABLE' : 'PAYABLE'}_OVERDUE` : base,
          direction: isIn ? 'IN' : 'OUT',
          date: place.date,
          overdue: place.overdue,
          ref: rows.length > 1 ? `${title.originRef} · prestação ${r.seq}` : title.originRef,
          party: title.party,
          sourceType: title.originType,
          sourceId: title.id,
          currency: title.currency,
          amount: money(r.open),
          promised: place.promised,
          netOfTax: false,
        },
        r.open
      )
    }
  }

  // Nível 3: encomendas de venda e ordens de compra pela parte por facturar.
  const sales = await salesForecastItems(scope, le, asOf, lastDay)
  for (const s of sales.items)
    await push(
      {
        level: s.kind === 'SALES_ORDER' ? 3 : 4,
        category: s.kind,
        direction: 'IN',
        date: max(s.date, asOf),
        overdue: false,
        ref: s.ref,
        party: s.party,
        sourceType: s.kind,
        sourceId: s.sourceId,
        currency: s.currency,
        amount: s.amount,
        promised: false,
        netOfTax: s.netOfTax,
      },
      dbCents(s.amount)
    )
  for (const o of await procurementForecastOrders(scope, le))
    await push(
      {
        level: 3,
        category: 'PURCHASE_ORDER',
        direction: 'OUT',
        date: max(o.date, asOf),
        overdue: false,
        ref: o.ref,
        party: o.party,
        sourceType: 'PURCHASE_ORDER',
        sourceId: o.orderId,
        currency: o.currency,
        amount: o.amount,
        promised: false,
        netOfTax: false,
      },
      dbCents(o.amount)
    )

  // Nível 5: orçamento residual por período fiscal do horizonte, sem as contas sem efeito em caixa.
  const excluded = new Set(
    (
      (
        await scope.trx.rawQuery(
          `select account_id from finance_forecast_excluded_accounts where tenant_id = ? and legal_entity_id = ?`,
          [t, le]
        )
      ).rows as any[]
    ).map((r) => r.account_id as string)
  )
  const years = (await fiscalYearsForBudget(scope, le)).filter(
    (y) => y.startDate <= lastDay && y.endDate >= asOf
  )
  for (const y of years) {
    const b = (
      await scope.trx.rawQuery(
        `select id, code, active_version_id from finance_budgets
          where tenant_id = ? and legal_entity_id = ? and fiscal_year_id = ? and status = 'OPEN'
            and active_version_id is not null`,
        [t, le, y.id]
      )
    ).rows[0] as any
    if (!b) continue
    const lines = (
      await scope.trx.rawQuery(
        `select l.period_id, l.account_id, a.nature, l.amount::text as amount from finance_budget_lines l
           join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
          where l.tenant_id = ? and l.version_id = ?`,
        [t, b.active_version_id]
      )
    ).rows as any[]
    const actuals = await budgetActuals(scope, le, y.id)
    for (const p of y.periods) {
      if (p.endDate < asOf || p.startDate > lastDay) continue
      const sumBy = (nature: string, rows: { accountId: string; nature: string; v: bigint }[]) =>
        rows
          .filter((r) => r.nature === nature && !excluded.has(r.accountId))
          .reduce((s, r) => s + r.v, 0n)
      const pl = lines
        .filter((l) => l.period_id === p.id)
        .map((l) => ({ accountId: l.account_id, nature: l.nature, v: dbCents(l.amount) }))
      const pa = actuals
        .filter((a) => a.periodId === p.id)
        .map((a) => ({ accountId: a.accountId, nature: a.nature, v: dbCents(a.amount) }))
      const docs = (direction: 'IN' | 'OUT') =>
        details
          .filter(
            (d) =>
              d.level <= 4 &&
              d.direction === direction &&
              d.date >= p.startDate &&
              d.date <= p.endDate
          )
          .reduce((s, d) => s + d.functional, 0n)
      for (const [nature, direction, category] of [
        ['EXPENSE', 'OUT', 'BUDGET_EXPENSE'],
        ['REVENUE', 'IN', 'BUDGET_REVENUE'],
      ] as const) {
        const residual = budgetResidual(sumBy(nature, pl), sumBy(nature, pa), docs(direction))
        await push(
          {
            level: 5,
            category,
            direction,
            date: max(p.endDate > lastDay ? lastDay : p.endDate, asOf),
            overdue: false,
            ref: `${b.code} · ${p.name}`,
            party: null,
            sourceType: 'BUDGET',
            sourceId: b.id,
            currency: entity.currency,
            amount: money(residual),
            promised: false,
            netOfTax: true,
          },
          residual
        )
      }
    }
  }

  const beyond = details.filter((d) => d.periodKey === null)
  return {
    asOf,
    horizonEnd: lastDay,
    periods,
    opening: { total: money(opening), accounts: openingAccounts },
    details,
    missingRate,
    unpriced: sales.unpriced,
    beyond: {
      count: beyond.length,
      inflow: money(
        beyond.filter((d) => d.direction === 'IN').reduce((s, d) => s + d.functional, 0n)
      ),
      outflow: money(
        beyond.filter((d) => d.direction === 'OUT').reduce((s, d) => s + d.functional, 0n)
      ),
    },
    excludedAccounts: [...excluded],
    openingCents: opening,
    /** Taxas consultadas (moeda → taxa e data; `null` = sem taxa), incluindo as que os cenários pedirem depois. */
    rates,
    /** Converte um valor de outra moeda à mesma taxa usada na base (para as linhas manuais dos cenários). */
    rateOf,
  }
}

/** Saldo mínimo da entidade (11.10c) em cêntimos, ou `null` se não foi definido. */
export async function minimumOf(scope: TenantScope, le: string) {
  const r = (
    await scope.trx.rawQuery(
      `select minimum_balance::text as v from finance_forecast_thresholds where tenant_id = ? and legal_entity_id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as { v: string } | undefined
  return r ? dbCents(r.v) : null
}

export const detailView = (d: ForecastDetail) => ({
  level: d.level,
  category: d.category,
  direction: d.direction,
  date: d.date,
  periodKey: d.periodKey,
  ref: d.ref,
  party: d.party,
  sourceType: d.sourceType,
  sourceId: d.sourceId,
  currency: d.currency,
  amount: d.amount,
  rate: d.rate,
  rateDate: d.rateDate,
  functional: money(d.functional),
  overdue: d.overdue,
  promised: d.promised,
  netOfTax: d.netOfTax,
})

export class FinanceForecastService {
  /** Entidades que o utilizador pode consultar (para escolher). */
  entities(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const all = [s.read, s.manage, s.publish]
      if (!all.some((x) => x.tenant) && !all.some((x) => x.legalEntityIds.size))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar a previsão de tesouraria.')
      const rows = (
        await scope.trx.rawQuery(
          `select id, code, legal_name, functional_currency from legal_entities where tenant_id = ? order by code`,
          [context.tenantId]
        )
      ).rows as any[]
      return rows
        .filter((r) => canRead(s, r.id))
        .map((r) => ({
          id: r.id as string,
          code: r.code as string,
          name: r.legal_name as string,
          currency: String(r.functional_currency).trim(),
          canManage: covers(s.manage, r.id),
          canPublish: covers(s.publish, r.id),
        }))
    })
  }

  /** Previsão base: períodos, saldo inicial real, linhas por categoria, saldos e excluídos. */
  forecast(context: TenantContext, legalEntityId: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const entity = await entityOf(scope, legalEntityId, s)
      const x = await computeBase(scope, entity)
      const agg = aggregate(x.periods, x.openingCents, x.details)
      const minimum = await minimumOf(scope, entity.id)
      return {
        legalEntity: entity,
        asOf: x.asOf,
        horizonEnd: x.horizonEnd,
        periods: x.periods,
        opening: x.opening,
        rows: agg.rows,
        summary: agg.summary,
        overdue: agg.overdue,
        lowest: agg.lowest,
        minimumBalance: minimum === null ? null : money(minimum),
        alerts: balanceAlerts(x.periods, agg.summary, minimum),
        excluded: { missingRate: x.missingRate, unpriced: x.unpriced, beyondHorizon: x.beyond },
        excludedAccounts: x.excludedAccounts.length,
        canManage: covers(s.manage, entity.id),
        canPublish: covers(s.publish, entity.id),
      }
    })
  }

  /** Detalhe até ao documento, filtrado por período e/ou categoria. */
  items(context: TenantContext, f: { legalEntityId: string; period?: string; category?: string }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const entity = await entityOf(scope, f.legalEntityId, s)
      const x = await computeBase(scope, entity)
      return x.details
        .filter((d) => (f.period ? d.periodKey === f.period : true))
        .filter((d) => (f.category ? d.category === f.category : true))
        .sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref))
        .slice(0, 500)
        .map(detailView)
    })
  }

  /** Contas do orçamento sem efeito em caixa (nível 5) — consulta. */
  settings(context: TenantContext, legalEntityId: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const entity = await entityOf(scope, legalEntityId, s)
      return this.settingsIn(scope, entity, s)
    })
  }

  /** Substitui a lista de contas sem efeito em caixa da entidade. */
  updateSettings(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const entity = await entityOf(scope, raw.legalEntityId, s)
      if (!covers(s.manage, entity.id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não altera a previsão desta entidade.')
      const ids = Array.isArray(raw.excludedAccountIds) ? raw.excludedAccountIds : null
      const allowed = new Set((await budgetableAccounts(scope, entity.id)).map((a) => a.id))
      if (!ids || ids.some((id) => typeof id !== 'string' || !allowed.has(id)) || ids.length > 1000)
        throw ApiError.validation([
          {
            path: 'excludedAccountIds',
            code: 'INVALID',
            message: 'Lista de contas de gastos ou rendimentos do plano da entidade.',
          },
        ])
      const unique = [...new Set(ids as string[])]
      const t = context.tenantId
      const before = (
        (
          await scope.trx.rawQuery(
            `select account_id from finance_forecast_excluded_accounts where tenant_id = ? and legal_entity_id = ?`,
            [t, entity.id]
          )
        ).rows as any[]
      ).map((r) => r.account_id as string)
      await scope.trx.rawQuery(
        `delete from finance_forecast_excluded_accounts where tenant_id = ? and legal_entity_id = ?`,
        [t, entity.id]
      )
      for (const id of unique)
        await scope.trx.rawQuery(
          `insert into finance_forecast_excluded_accounts (tenant_id, legal_entity_id, account_id, created_by, updated_by)
           values (?, ?, ?, ?, ?)`,
          [t, entity.id, id, context.userId, context.userId]
        )
      await audit(scope, {
        action: 'finance_forecast_settings.updated',
        entityType: 'legal_entity',
        entityId: entity.id,
        changes: { excludedAccounts: { from: before.length, to: unique.length } },
        metadata: { excludedAccountIds: unique },
      })
      return this.settingsIn(scope, entity, s)
    })
  }

  /** Define (ou retira, com `null`) o saldo mínimo da entidade; auditado. */
  updateMinimum(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const entity = await entityOf(scope, raw.legalEntityId, s)
      if (!covers(s.manage, entity.id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não altera a previsão desta entidade.')
      const value =
        raw.minimumBalance === null || raw.minimumBalance === ''
          ? null
          : parseCents(raw.minimumBalance)
      if (
        raw.minimumBalance === undefined ||
        (value === null && raw.minimumBalance !== null && raw.minimumBalance !== '')
      )
        throw ApiError.validation([
          {
            path: 'minimumBalance',
            code: 'INVALID',
            message: 'Valor ≥ 0 com até 2 casas decimais, ou vazio para retirar.',
          },
        ])
      const t = context.tenantId
      const before = await minimumOf(scope, entity.id)
      if (value === null)
        await scope.trx.rawQuery(
          `delete from finance_forecast_thresholds where tenant_id = ? and legal_entity_id = ?`,
          [t, entity.id]
        )
      else
        await scope.trx.rawQuery(
          `insert into finance_forecast_thresholds (tenant_id, legal_entity_id, minimum_balance, created_by, updated_by)
           values (?, ?, ?, ?, ?)
           on conflict (tenant_id, legal_entity_id) do update
             set minimum_balance = excluded.minimum_balance, updated_by = excluded.updated_by, updated_at = now(),
                 version = finance_forecast_thresholds.version + 1`,
          [t, entity.id, money(value), context.userId, context.userId]
        )
      await audit(scope, {
        action: 'finance_forecast_minimum.updated',
        entityType: 'legal_entity',
        entityId: entity.id,
        changes: {
          minimumBalance: {
            from: before === null ? null : money(before),
            to: value === null ? null : money(value),
          },
        },
      })
      return this.settingsIn(scope, entity, s)
    })
  }

  private async settingsIn(scope: TenantScope, entity: { id: string }, s: Scopes) {
    const accounts = await budgetableAccounts(scope, entity.id)
    const excluded = new Set(
      (
        (
          await scope.trx.rawQuery(
            `select account_id from finance_forecast_excluded_accounts where tenant_id = ? and legal_entity_id = ?`,
            [scope.context.tenantId, entity.id]
          )
        ).rows as any[]
      ).map((r) => r.account_id as string)
    )
    const minimum = await minimumOf(scope, entity.id)
    return {
      legalEntity: entity,
      accounts: accounts.map((a) => ({ ...a, excluded: excluded.has(a.id) })),
      minimumBalance: minimum === null ? null : money(minimum),
      canManage: covers(s.manage, entity.id),
    }
  }
}
