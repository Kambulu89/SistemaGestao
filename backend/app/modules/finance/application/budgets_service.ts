import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { budgetableAccounts, budgetActuals, fiscalYearsForBudget } from '#modules/accounting/index'
import { procurementBudgetConsumption } from '#modules/procurement/index'
import { dbCents, money } from '#modules/finance/domain/treasury'
import {
  normalizeBudgetHeader,
  normalizeControl,
  normalizeLines,
  overrunsOf,
  reasonOf,
  versionTotals,
  type Consumption,
  type StoredLine,
} from '#modules/finance/domain/budgets'

/*
 * Orçamentos (Prompt 11, bloco 11.9a, D-086). Permissões no âmbito da entidade legal:
 * - `finance.budgets.read` consulta orçamentos, versões e linhas;
 * - `finance.budgets.manage` cria o orçamento, prepara rascunhos (linhas e controlo), submete e abre revisões;
 * - `finance.budgets.approve` aprova ou recusa (nunca quem submeteu nem quem criou a versão), activa e fecha.
 *
 * Activar (APPROVED → ACTIVE) é o momento vinculativo da verificação contra o já consumido (D2a): sob o bloqueio do
 * orçamento, calcula-se o consumo nessa hora e, se a versão deixa centros de custo ou contas abaixo dele, só activa
 * com a confirmação explícita de quem activa, gravada na versão e na auditoria. A aprovação mostra o mesmo cálculo
 * só como aviso. A versão anterior passa a substituída na mesma transacção (uma só activa, garantido na base).
 */

const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)

/** Chave do bloqueio de um orçamento (entidade e exercício); o controlo das Compras (11.9c) usa a mesma. */
export const budgetLockKey = (tenantId: string, legalEntityId: string, fiscalYearId: string) =>
  `finance-budget:${tenantId}:${legalEntityId}:${fiscalYearId}`

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.budgets.read'),
    manage: await permissionScope(scope, 'finance.budgets.manage'),
    approve: await permissionScope(scope, 'finance.budgets.approve'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) =>
  covers(s.read, le) || covers(s.manage, le) || covers(s.approve, le)
function visible(s: Scopes) {
  const all = [s.read, s.manage, s.approve]
  if (all.some((x) => x.tenant)) return null
  return [...new Set(all.flatMap((x) => [...x.legalEntityIds]))]
}

async function entityRow(scope: TenantScope, le: string) {
  return (
    await scope.trx.rawQuery(
      `select id, code, legal_name as name, functional_currency from legal_entities where tenant_id = ? and id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
}

/** Entidades que o pedido pode ver; uma indicada fora do âmbito ou de outra empresa dá 404. */
async function entities(scope: TenantScope, s: Scopes, le?: string) {
  const les = visible(s)
  if (les !== null && !les.length) throw denied('Não pode consultar orçamentos.')
  if (le) {
    if (!isUuid(le) || (les !== null && !les.includes(le))) throw ApiError.notFound()
    if (!(await entityRow(scope, le))) throw ApiError.notFound()
    return [le]
  }
  if (les !== null) return les
  return (
    (
      await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ?`, [
        scope.context.tenantId,
      ])
    ).rows as any[]
  ).map((r) => r.id as string)
}

async function activeCostCenters(scope: TenantScope, le: string) {
  return (
    (
      await scope.trx.rawQuery(
        `select id, code, name from cost_centers where tenant_id = ? and legal_entity_id = ? and status = 'ACTIVE'
          order by code`,
        [scope.context.tenantId, le]
      )
    ).rows as any[]
  ).map((c) => ({ id: c.id as string, code: c.code as string, name: c.name as string }))
}

const BUDGET_SELECT = `select b.*, le.code as le_code, fy.code as fy_code, fy.start_date::text as fy_start,
    fy.end_date::text as fy_end, cu.full_name as closer
  from finance_budgets b
  join legal_entities le on le.tenant_id = b.tenant_id and le.id = b.legal_entity_id
  join fiscal_years fy on fy.tenant_id = b.tenant_id and fy.id = b.fiscal_year_id
  left join users cu on cu.id = b.closed_by`

const VERSION_SELECT = `select v.*, b.legal_entity_id, b.fiscal_year_id, b.status as b_status, b.code as b_code,
    cu.full_name as creator, su.full_name as submitter, du.full_name as decider, au.full_name as activator,
    bv.number as based_on_number,
    (select coalesce(sum(l.amount) filter (where a.nature = 'EXPENSE'), 0)::text from finance_budget_lines l
       join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
      where l.tenant_id = v.tenant_id and l.version_id = v.id) as expense_total,
    (select coalesce(sum(l.amount) filter (where a.nature = 'REVENUE'), 0)::text from finance_budget_lines l
       join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
      where l.tenant_id = v.tenant_id and l.version_id = v.id) as revenue_total,
    (select count(*)::int from finance_budget_lines l where l.tenant_id = v.tenant_id and l.version_id = v.id)
      as line_count
  from finance_budget_versions v
  join finance_budgets b on b.tenant_id = v.tenant_id and b.id = v.budget_id
  left join finance_budget_versions bv on bv.tenant_id = v.tenant_id and bv.id = v.based_on_version_id
  left join users cu on cu.id = v.created_by
  left join users su on su.id = v.submitted_by
  left join users du on du.id = v.decided_by
  left join users au on au.id = v.activated_by`

function versionView(v: any, s: Scopes, me: string) {
  const le = v.legal_entity_id as string
  const open = v.b_status === 'OPEN'
  return {
    id: v.id as string,
    version: Number(v.version),
    budgetId: v.budget_id as string,
    number: Number(v.number),
    basedOnNumber: v.based_on_number === null ? null : Number(v.based_on_number),
    reason: (v.reason as string) ?? null,
    currency: String(v.currency).trim(),
    control: v.control as string,
    status: v.status as string,
    expenseTotal: money(dbCents(v.expense_total)),
    revenueTotal: money(dbCents(v.revenue_total)),
    lineCount: Number(v.line_count),
    createdBy: (v.creator as string) ?? null,
    createdAt: iso(v.created_at),
    submittedBy: (v.submitter as string) ?? null,
    submittedAt: iso(v.submitted_at),
    decidedBy: (v.decider as string) ?? null,
    decidedAt: iso(v.decided_at),
    decisionReason: (v.decision_reason as string) ?? null,
    activatedBy: (v.activator as string) ?? null,
    activatedAt: iso(v.activated_at),
    activationOverruns: (v.activation_overruns as any[]) ?? null,
    endedAt: iso(v.ended_at),
    can: {
      edit: open && v.status === 'DRAFT' && covers(s.manage, le),
      submit: open && v.status === 'DRAFT' && covers(s.manage, le),
      discard: open && v.status === 'DRAFT' && Number(v.number) > 1 && covers(s.manage, le),
      decide:
        open &&
        v.status === 'SUBMITTED' &&
        covers(s.approve, le) &&
        v.submitted_by !== me &&
        v.created_by !== me,
      activate: open && v.status === 'APPROVED' && covers(s.approve, le),
    },
  }
}

function budgetView(b: any, s: Scopes) {
  return {
    id: b.id as string,
    version: Number(b.version),
    legalEntity: { id: b.legal_entity_id as string, code: b.le_code as string },
    fiscalYear: {
      id: b.fiscal_year_id as string,
      code: b.fy_code as string,
      startDate: b.fy_start as string,
      endDate: b.fy_end as string,
    },
    code: b.code as string,
    name: b.name as string,
    status: b.status as string,
    activeVersionId: (b.active_version_id as string) ?? null,
    closedBy: (b.closer as string) ?? null,
    closedAt: iso(b.closed_at),
    closeReason: (b.close_reason as string) ?? null,
    can: {
      manage: b.status === 'OPEN' && covers(s.manage, b.legal_entity_id),
      close: b.status === 'OPEN' && covers(s.approve, b.legal_entity_id),
    },
  }
}

async function budgetRow(scope: TenantScope, id: string, lock = false) {
  if (!isUuid(id)) throw ApiError.notFound()
  return (
    await scope.trx.rawQuery(
      `select * from finance_budgets where tenant_id = ? and id = ?${lock ? ' for update' : ''}`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
}
async function versionRow(scope: TenantScope, id: string, lock = false) {
  if (!isUuid(id)) throw ApiError.notFound()
  return (
    await scope.trx.rawQuery(
      `select v.*, b.legal_entity_id, b.fiscal_year_id, b.status as b_status from finance_budget_versions v
         join finance_budgets b on b.tenant_id = v.tenant_id and b.id = v.budget_id
        where v.tenant_id = ? and v.id = ?${lock ? ' for update of v' : ''}`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
}

async function versionsOf(scope: TenantScope, budgetId: string, s: Scopes) {
  const rows = (
    await scope.trx.rawQuery(
      `${VERSION_SELECT} where v.tenant_id = ? and v.budget_id = ? order by v.number desc`,
      [scope.context.tenantId, budgetId]
    )
  ).rows as any[]
  return rows.map((v) => versionView(v, s, scope.context.userId))
}

async function budgetDetail(scope: TenantScope, id: string, s: Scopes) {
  const b = (
    await scope.trx.rawQuery(`${BUDGET_SELECT} where b.tenant_id = ? and b.id = ?`, [
      scope.context.tenantId,
      id,
    ])
  ).rows[0] as any
  if (!b || !canRead(s, b.legal_entity_id)) throw ApiError.notFound()
  const versions = await versionsOf(scope, id, s)
  const view = budgetView(b, s)
  const inProgress = versions.some((v) => ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(v.status))
  return {
    ...view,
    versions,
    can: { ...view.can, revise: view.can.manage && !!b.active_version_id && !inProgress },
  }
}

async function storedLines(scope: TenantScope, versionId: string): Promise<StoredLine[]> {
  return (
    (
      await scope.trx.rawQuery(
        `select l.account_id, l.cost_center_id, l.period_id, l.amount::text as amount, a.nature
           from finance_budget_lines l join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
          where l.tenant_id = ? and l.version_id = ?`,
        [scope.context.tenantId, versionId]
      )
    ).rows as any[]
  ).map((l) => ({
    accountId: l.account_id,
    costCenterId: l.cost_center_id ?? null,
    periodId: l.period_id,
    amount: dbCents(l.amount),
    nature: l.nature,
  }))
}

async function versionDetail(scope: TenantScope, id: string, s: Scopes) {
  const v = (
    await scope.trx.rawQuery(`${VERSION_SELECT} where v.tenant_id = ? and v.id = ?`, [
      scope.context.tenantId,
      id,
    ])
  ).rows[0] as any
  if (!v || !canRead(s, v.legal_entity_id)) throw ApiError.notFound()
  const lines = (
    await scope.trx.rawQuery(
      `select l.id, l.account_id, a.code as a_code, a.name as a_name, a.nature, l.cost_center_id,
              cc.code as cc_code, cc.name as cc_name, l.period_id, p.number as p_no, p.name as p_name,
              l.amount::text as amount
         from finance_budget_lines l
         join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
         join fiscal_periods p on p.tenant_id = l.tenant_id and p.id = l.period_id
         left join cost_centers cc on cc.tenant_id = l.tenant_id and cc.id = l.cost_center_id
        where l.tenant_id = ? and l.version_id = ?
        order by a.code, cc.code nulls first, p.number`,
      [scope.context.tenantId, id]
    )
  ).rows as any[]
  return {
    ...versionView(v, s, scope.context.userId),
    budget: { id: v.budget_id as string, code: v.b_code as string, status: v.b_status as string },
    lines: lines.map((l) => ({
      id: l.id as string,
      account: {
        id: l.account_id as string,
        code: l.a_code as string,
        name: l.a_name as string,
        nature: l.nature as string,
      },
      costCenter: l.cost_center_id
        ? { id: l.cost_center_id as string, code: l.cc_code as string, name: l.cc_name as string }
        : null,
      period: { id: l.period_id as string, number: Number(l.p_no), name: l.p_name as string },
      amount: money(dbCents(l.amount)),
    })),
  }
}

/**
 * Consumo do exercício nesta hora (D2a): por centro de custo, o comprometido em aberto e o realizado em trânsito das
 * Compras mais o realizado de gastos contabilizado com esse centro; por conta, o realizado de gastos sem centro de
 * custo. As Compras guardam o ano civil do documento (9.10); até ao 11.9b usa-se o ano do início do exercício.
 */
async function consumptionOf(scope: TenantScope, le: string, fiscalYearId: string) {
  const [fy] = await fiscalYearsForBudget(scope, le, fiscalYearId)
  const byCostCenter = new Map<string, bigint>()
  const byAccountWithoutCostCenter = new Map<string, bigint>()
  const add = (m: Map<string, bigint>, k: string, v: bigint) => m.set(k, (m.get(k) ?? 0n) + v)
  const procurement = await procurementBudgetConsumption(
    scope,
    le,
    Number(fy.startDate.slice(0, 4))
  )
  for (const [cc, x] of procurement)
    add(byCostCenter, cc, dbCents(x.committed) + dbCents(x.inTransit))
  for (const a of await budgetActuals(scope, le, fiscalYearId)) {
    if (a.nature !== 'EXPENSE') continue
    if (a.costCenterId) add(byCostCenter, a.costCenterId, dbCents(a.amount))
    else add(byAccountWithoutCostCenter, a.accountId, dbCents(a.amount))
  }
  return { byCostCenter, byAccountWithoutCostCenter } satisfies Consumption
}

/** Unidades com dotação na versão activa (para acusar também as que a revisão retira). */
async function activeUnits(scope: TenantScope, budgetId: string) {
  const rows = (
    await scope.trx.rawQuery(
      `select distinct l.cost_center_id, case when l.cost_center_id is null then l.account_id end as account_id
         from finance_budget_lines l
         join finance_budget_versions v on v.tenant_id = l.tenant_id and v.id = l.version_id
         join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
        where l.tenant_id = ? and v.budget_id = ? and v.status = 'ACTIVE' and a.nature = 'EXPENSE'`,
      [scope.context.tenantId, budgetId]
    )
  ).rows as any[]
  return {
    costCenters: rows.filter((r) => r.cost_center_id).map((r) => r.cost_center_id as string),
    accounts: rows.filter((r) => r.account_id).map((r) => r.account_id as string),
  }
}

async function overrunsFor(scope: TenantScope, v: any) {
  const lines = await storedLines(scope, v.id)
  const consumption = await consumptionOf(scope, v.legal_entity_id, v.fiscal_year_id)
  const list = overrunsOf(lines, consumption, await activeUnits(scope, v.budget_id))
  if (!list.length) return []
  const t = scope.context.tenantId
  const labels = new Map<string, string>()
  const ccs = list.filter((o) => o.kind === 'COST_CENTER').map((o) => o.id)
  const accs = list.filter((o) => o.kind === 'ACCOUNT').map((o) => o.id)
  if (ccs.length)
    for (const r of (
      await scope.trx.rawQuery(
        `select id, code, name from cost_centers where tenant_id = ? and id = any(?::uuid[])`,
        [t, ccs]
      )
    ).rows as any[])
      labels.set(r.id, `${r.code} — ${r.name}`)
  if (accs.length)
    for (const r of (
      await scope.trx.rawQuery(
        `select id, code, name from accounts where tenant_id = ? and id = any(?::uuid[])`,
        [t, accs]
      )
    ).rows as any[])
      labels.set(r.id, `${r.code} — ${r.name}`)
  return list.map((o) => ({ ...o, label: labels.get(o.id) ?? o.id }))
}

async function lockBudget(
  scope: TenantScope,
  v: { legal_entity_id: string; fiscal_year_id: string }
) {
  await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
    budgetLockKey(scope.context.tenantId, v.legal_entity_id, v.fiscal_year_id),
  ])
}

const expectVersion = (raw: Record<string, unknown>, cur: any) => {
  if (Number(raw.expectedVersion) !== Number(cur.version))
    throw ApiError.versionConflict(Number(cur.version))
}

export class FinanceBudgetService {
  /** Exercícios (com períodos normais), contas orçamentáveis e centros de custo activos de uma entidade. */
  options(context: TenantContext, f: { legalEntityId?: string }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entities(scope, s, f.legalEntityId)
      const out = []
      for (const le of les.slice(0, f.legalEntityId ? 1 : 50)) {
        const e = await entityRow(scope, le)
        out.push({
          legalEntity: {
            id: le,
            code: e.code as string,
            name: e.name as string,
            currency: String(e.functional_currency).trim(),
          },
          canManage: covers(s.manage, le),
          fiscalYears: f.legalEntityId ? await fiscalYearsForBudget(scope, le) : [],
          accounts: f.legalEntityId ? await budgetableAccounts(scope, le) : [],
          costCenters: f.legalEntityId ? await activeCostCenters(scope, le) : [],
        })
      }
      return out
    })
  }

  list(context: TenantContext, f: { legalEntityId?: string; status?: string }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entities(scope, s, f.legalEntityId)
      const rows = (
        await scope.trx.rawQuery(
          `${BUDGET_SELECT} where b.tenant_id = ? and b.legal_entity_id = any(?::uuid[])${f.status ? ' and b.status = ?' : ''}
            order by fy.start_date desc, le.code, b.code`,
          (f.status ? [context.tenantId, les, f.status] : [context.tenantId, les]) as never[]
        )
      ).rows as any[]
      const out = []
      for (const b of rows) {
        const versions = await versionsOf(scope, b.id, s)
        const active = versions.find((v) => v.status === 'ACTIVE' || v.status === 'CLOSED') ?? null
        const current = versions.find((v) => ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(v.status))
        out.push({
          ...budgetView(b, s),
          active: active
            ? {
                id: active.id,
                number: active.number,
                expenseTotal: active.expenseTotal,
                revenueTotal: active.revenueTotal,
                control: active.control,
                currency: active.currency,
              }
            : null,
          inProgress: current
            ? { id: current.id, number: current.number, status: current.status }
            : null,
        })
      }
      return out
    })
  }

  show(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => budgetDetail(scope, id, await scopesOf(scope)))
  }

  version(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => versionDetail(scope, id, await scopesOf(scope)))
  }

  /** Orçamento novo para uma entidade e um exercício aberto dela, com a versão 1 em rascunho. */
  create(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const le = typeof raw.legalEntityId === 'string' ? raw.legalEntityId : ''
      if (!isUuid(le))
        fail([{ path: 'legalEntityId', code: 'REQUIRED', message: 'Entidade legal.' }])
      if (!canRead(s, le)) throw ApiError.notFound()
      const entity = await entityRow(scope, le)
      if (!entity) throw ApiError.notFound()
      if (!covers(s.manage, le)) throw denied('Não prepara orçamentos desta entidade.')
      const h = normalizeBudgetHeader(raw)
      const fyId = typeof raw.fiscalYearId === 'string' ? raw.fiscalYearId : ''
      const [fy] = isUuid(fyId) ? await fiscalYearsForBudget(scope, le, fyId) : []
      if (!fy)
        h.issues.push({
          path: 'fiscalYearId',
          code: 'FISCAL_YEAR',
          message: 'Exercício contabilístico desta entidade.',
        })
      else if (fy.status !== 'OPEN')
        h.issues.push({
          path: 'fiscalYearId',
          code: 'CLOSED',
          message: 'O exercício está fechado.',
        })
      fail(h.issues)
      let budgetId: string
      try {
        budgetId = (
          (
            await scope.trx.rawQuery(
              `insert into finance_budgets (tenant_id, legal_entity_id, fiscal_year_id, code, name, created_by, updated_by)
               values (?, ?, ?, ?, ?, ?, ?) returning id`,
              [context.tenantId, le, fyId, h.code, h.name, context.userId, context.userId]
            )
          ).rows[0] as any
        ).id
      } catch (e: any) {
        if (e?.code === '23505') {
          const year = String(e?.constraint ?? '').includes('year')
          throw ApiError.conflict(
            year ? 'BUDGET_EXISTS' : 'CODE_TAKEN',
            year
              ? 'Já há um orçamento desta entidade para este exercício.'
              : 'Já há um orçamento desta entidade com este código.'
          )
        }
        throw e
      }
      await scope.trx.rawQuery(
        `insert into finance_budget_versions (tenant_id, budget_id, number, currency, control, created_by, updated_by)
         values (?, ?, 1, ?, ?, ?, ?)`,
        [
          context.tenantId,
          budgetId,
          String(entity.functional_currency).trim(),
          h.control,
          context.userId,
          context.userId,
        ]
      )
      await audit(scope, {
        action: 'finance_budget.created',
        entityType: 'finance_budget',
        entityId: budgetId,
        metadata: { legalEntityId: le, fiscalYearId: fyId, code: h.code, control: h.control },
      })
      return budgetDetail(scope, budgetId, s)
    })
  }

  /** Substitui as linhas (e o controlo) de um rascunho. */
  saveLines(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const cur = await versionRow(scope, id, true)
      if (!cur || !canRead(s, cur.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, cur.legal_entity_id))
        throw denied('Não prepara orçamentos desta entidade.')
      expectVersion(raw, cur)
      if (cur.b_status !== 'OPEN' || cur.status !== 'DRAFT')
        throw ApiError.conflict('INVALID_STATE', 'Só um rascunho de um orçamento aberto se altera.')
      const control = raw.control === undefined ? cur.control : normalizeControl(raw.control)
      const issues: ErrorDetail[] = []
      if (!control) issues.push({ path: 'control', code: 'INVALID', message: 'BLOCK ou WARN.' })
      const le = cur.legal_entity_id as string
      const [fy] = await fiscalYearsForBudget(scope, le, cur.fiscal_year_id)
      const accounts = await budgetableAccounts(scope, le)
      const ctx = {
        accounts: new Map(
          accounts.map((a) => [a.id, { requiresCostCenter: a.requiresCostCenter }])
        ),
        costCenters: new Set((await activeCostCenters(scope, le)).map((c) => c.id)),
        periods: new Set(fy.periods.map((p) => p.id)),
      }
      const n = normalizeLines(raw.lines, ctx)
      fail([...issues, ...n.issues])
      const t = context.tenantId
      await scope.trx.rawQuery(
        `delete from finance_budget_lines where tenant_id = ? and version_id = ?`,
        [t, id]
      )
      for (let i = 0; i < n.lines.length; i += 500) {
        const chunk = n.lines.slice(i, i + 500)
        await scope.trx.rawQuery(
          `insert into finance_budget_lines (tenant_id, version_id, account_id, cost_center_id, period_id, amount,
              created_by, updated_by) values ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
          chunk.flatMap((l) => [
            t,
            id,
            l.accountId,
            l.costCenterId,
            l.periodId,
            money(l.amount),
            context.userId,
            context.userId,
          ]) as never[]
        )
      }
      await scope.trx.rawQuery(
        `update finance_budget_versions set control = ?, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [control, context.userId, t, id]
      )
      const natures = new Map(accounts.map((a) => [a.id, a.nature]))
      const totals = versionTotals(
        n.lines.map((l) => ({ ...l, nature: natures.get(l.accountId)! }))
      )
      await audit(scope, {
        action: 'finance_budget_version.lines_saved',
        entityType: 'finance_budget_version',
        entityId: id,
        metadata: {
          lines: n.lines.length,
          control,
          expenseTotal: money(totals.expense),
          revenueTotal: money(totals.revenue),
        },
      })
      return versionDetail(scope, id, s)
    })
  }

  /** Revisão: nova versão em rascunho com as linhas da activa e o motivo. */
  revise(context: TenantContext, budgetId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const b = await budgetRow(scope, budgetId, true)
      if (!b || !canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, b.legal_entity_id))
        throw denied('Não prepara orçamentos desta entidade.')
      expectVersion(raw, b)
      if (b.status !== 'OPEN') throw ApiError.conflict('BUDGET_CLOSED', 'O orçamento está fechado.')
      if (!b.active_version_id)
        throw ApiError.conflict('NO_ACTIVE_VERSION', 'Só se revê um orçamento com versão activa.')
      const reason = reasonOf(raw.reason)
      if (!reason)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      const t = context.tenantId
      const active = await versionRow(scope, b.active_version_id)
      const next = Number(
        (
          (
            await scope.trx.rawQuery(
              `select coalesce(max(number), 0) + 1 as n from finance_budget_versions where tenant_id = ? and budget_id = ?`,
              [t, budgetId]
            )
          ).rows[0] as any
        ).n
      )
      let id: string
      try {
        id = (
          (
            await scope.trx.rawQuery(
              `insert into finance_budget_versions (tenant_id, budget_id, number, based_on_version_id, reason, currency,
                  control, created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
              [
                t,
                budgetId,
                next,
                active.id,
                reason,
                String(active.currency).trim(),
                active.control,
                context.userId,
                context.userId,
              ] as never[]
            )
          ).rows[0] as any
        ).id
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict(
            'REVISION_IN_PROGRESS',
            'Já há uma versão em curso neste orçamento.'
          )
        throw e
      }
      await scope.trx.rawQuery(
        `insert into finance_budget_lines (tenant_id, version_id, account_id, cost_center_id, period_id, amount,
            created_by, updated_by)
         select tenant_id, ?, account_id, cost_center_id, period_id, amount, ?, ? from finance_budget_lines
          where tenant_id = ? and version_id = ?`,
        [id, context.userId, context.userId, t, active.id]
      )
      await scope.trx.rawQuery(
        `update finance_budgets set version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [context.userId, t, budgetId]
      )
      await audit(scope, {
        action: 'finance_budget_version.revision_opened',
        entityType: 'finance_budget_version',
        entityId: id,
        metadata: { budgetId, number: next, basedOn: Number(active.number), reason },
      })
      return versionDetail(scope, id, s)
    })
  }

  /** Descarta um rascunho de revisão (a versão 1 corrige-se, não se descarta). */
  discard(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const cur = await versionRow(scope, id, true)
      if (!cur || !canRead(s, cur.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, cur.legal_entity_id))
        throw denied('Não prepara orçamentos desta entidade.')
      expectVersion(raw, cur)
      if (cur.status !== 'DRAFT' || Number(cur.number) === 1)
        throw ApiError.conflict('INVALID_STATE', 'Só um rascunho de revisão se descarta.')
      const t = context.tenantId
      await scope.trx.rawQuery(
        `delete from finance_budget_lines where tenant_id = ? and version_id = ?`,
        [t, id]
      )
      await scope.trx.rawQuery(
        `delete from finance_budget_versions where tenant_id = ? and id = ?`,
        [t, id]
      )
      await audit(scope, {
        action: 'finance_budget_version.discarded',
        entityType: 'finance_budget_version',
        entityId: id,
        metadata: { budgetId: cur.budget_id, number: Number(cur.number) },
      })
      return budgetDetail(scope, cur.budget_id, s)
    })
  }

  /** O que a versão deixaria abaixo do consumido nesta hora (aviso na aprovação; o vinculativo é na activação). */
  check(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const v = await versionRow(scope, id)
      if (!v || !canRead(s, v.legal_entity_id)) throw ApiError.notFound()
      return { overruns: await overrunsFor(scope, v) }
    })
  }

  /** Submeter (quem prepara), aprovar ou recusar (outra pessoa que não submeteu nem criou; motivo na recusa). */
  decide(
    context: TenantContext,
    id: string,
    raw: Record<string, unknown>,
    action: 'submit' | 'approve' | 'reject'
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const t = context.tenantId
      const cur = await versionRow(scope, id, true)
      if (!cur || !canRead(s, cur.legal_entity_id)) throw ApiError.notFound()
      expectVersion(raw, cur)
      if (cur.b_status !== 'OPEN')
        throw ApiError.conflict('BUDGET_CLOSED', 'O orçamento está fechado.')
      let reason: string | null = null
      if (action === 'submit') {
        if (!covers(s.manage, cur.legal_entity_id))
          throw denied('Não submete orçamentos desta entidade.')
        if (cur.status !== 'DRAFT')
          throw ApiError.conflict('INVALID_STATE', 'Só um rascunho se submete.')
        const count = Number(
          (
            (
              await scope.trx.rawQuery(
                `select count(*)::int as n from finance_budget_lines where tenant_id = ? and version_id = ?`,
                [t, id]
              )
            ).rows[0] as any
          ).n
        )
        if (!count)
          fail([{ path: 'lines', code: 'EMPTY', message: 'A versão não tem linhas com valor.' }])
        await scope.trx.rawQuery(
          `update finance_budget_versions set status = 'SUBMITTED', submitted_by = ?, submitted_at = now(),
              version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
          [context.userId, context.userId, t, id]
        )
      } else {
        if (!covers(s.approve, cur.legal_entity_id))
          throw denied('Não aprova orçamentos desta entidade.')
        if (cur.status !== 'SUBMITTED')
          throw ApiError.conflict('INVALID_STATE', 'Só uma versão submetida se decide.')
        if (cur.submitted_by === context.userId || cur.created_by === context.userId)
          throw ApiError.conflict(
            'SELF_APPROVAL',
            'Quem criou ou submeteu a versão não a aprova nem recusa.'
          )
        reason = reasonOf(raw.reason)
        if (action === 'reject' && !reason)
          fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
        await scope.trx.rawQuery(
          `update finance_budget_versions set status = ?, decided_by = ?, decided_at = now(), decision_reason = ?,
              version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
          [
            action === 'approve' ? 'APPROVED' : 'REJECTED',
            context.userId,
            reason,
            context.userId,
            t,
            id,
          ] as never[]
        )
      }
      await audit(scope, {
        action: `finance_budget_version.${action === 'submit' ? 'submitted' : action === 'approve' ? 'approved' : 'rejected'}`,
        entityType: 'finance_budget_version',
        entityId: id,
        metadata: {
          budgetId: cur.budget_id,
          number: Number(cur.number),
          reason: reason ?? undefined,
        },
      })
      return versionDetail(scope, id, s)
    })
  }

  /**
   * Activar uma versão aprovada (gate vinculativo D2a): sob o bloqueio do orçamento, calcula o consumo nesta hora;
   * se a versão fica abaixo dele em algum centro de custo ou conta, exige `acknowledgeOverrun: true` e grava a lista.
   * A activa anterior passa a substituída na mesma transacção.
   */
  activate(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const t = context.tenantId
      const probe = await versionRow(scope, id)
      if (!probe || !canRead(s, probe.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.approve, probe.legal_entity_id))
        throw denied('Não activa orçamentos desta entidade.')
      await lockBudget(scope, probe)
      const b = await budgetRow(scope, probe.budget_id, true)
      const cur = await versionRow(scope, id, true)
      expectVersion(raw, cur)
      if (b.status !== 'OPEN') throw ApiError.conflict('BUDGET_CLOSED', 'O orçamento está fechado.')
      if (cur.status !== 'APPROVED')
        throw ApiError.conflict('INVALID_STATE', 'Só uma versão aprovada se activa.')
      const overruns = await overrunsFor(scope, cur)
      if (overruns.length && raw.acknowledgeOverrun !== true)
        throw new ApiError(
          409,
          'BUDGET_BELOW_CONSUMPTION',
          'A versão fica abaixo do já comprometido e realizado; confirme para activar.',
          overruns.map((o) => ({
            path: o.kind === 'COST_CENTER' ? 'costCenterId' : 'accountId',
            code: 'BELOW_CONSUMPTION',
            message: `${o.label}: orçado ${o.budgeted}, consumido ${o.consumed}, falta ${o.shortfall}`,
          }))
        )
      const previous = b.active_version_id as string | null
      if (previous)
        await scope.trx.rawQuery(
          `update finance_budget_versions set status = 'SUPERSEDED', ended_at = now(), version = version + 1,
              updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
          [context.userId, t, previous]
        )
      await scope.trx.rawQuery(
        `update finance_budget_versions set status = 'ACTIVE', activated_by = ?, activated_at = now(),
            activation_overruns = ?::jsonb, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [
          context.userId,
          overruns.length ? JSON.stringify(overruns) : null,
          context.userId,
          t,
          id,
        ] as never[]
      )
      await scope.trx.rawQuery(
        `update finance_budgets set active_version_id = ?, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [id, context.userId, t, b.id]
      )
      await audit(scope, {
        action: 'finance_budget_version.activated',
        entityType: 'finance_budget_version',
        entityId: id,
        metadata: {
          budgetId: b.id,
          number: Number(cur.number),
          supersededVersionId: previous,
          overruns: overruns.length ? overruns : undefined,
        },
      })
      return versionDetail(scope, id, s)
    })
  }

  /** Fechar o orçamento (manual, com motivo): a versão activa fica fechada e nada mais se altera. */
  close(context: TenantContext, budgetId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const t = context.tenantId
      const probe = await budgetRow(scope, budgetId)
      if (!probe || !canRead(s, probe.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.approve, probe.legal_entity_id))
        throw denied('Não fecha orçamentos desta entidade.')
      await lockBudget(scope, probe)
      const b = await budgetRow(scope, budgetId, true)
      expectVersion(raw, b)
      if (b.status !== 'OPEN')
        throw ApiError.conflict('BUDGET_CLOSED', 'O orçamento já está fechado.')
      const reason = reasonOf(raw.reason)
      if (!reason)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      const open = (
        await scope.trx.rawQuery(
          `select number from finance_budget_versions where tenant_id = ? and budget_id = ?
              and status in ('DRAFT','SUBMITTED','APPROVED')`,
          [t, budgetId]
        )
      ).rows[0] as any
      if (open)
        throw ApiError.conflict(
          'VERSION_IN_PROGRESS',
          `A versão ${open.number} está em curso: decida-a, active-a ou descarte-a antes de fechar.`
        )
      if (b.active_version_id)
        await scope.trx.rawQuery(
          `update finance_budget_versions set status = 'CLOSED', ended_at = now(), version = version + 1,
              updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
          [context.userId, t, b.active_version_id]
        )
      await scope.trx.rawQuery(
        `update finance_budgets set status = 'CLOSED', closed_by = ?, closed_at = now(), close_reason = ?,
            version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [context.userId, reason, context.userId, t, budgetId] as never[]
      )
      await audit(scope, {
        action: 'finance_budget.closed',
        entityType: 'finance_budget',
        entityId: budgetId,
        metadata: { reason, activeVersionId: b.active_version_id },
      })
      return budgetDetail(scope, budgetId, s)
    })
  }
}
