import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { receivableSchedules } from '#modules/finance/application/titles_service'
import { dbCents, money } from '#modules/finance/domain/treasury'
import {
  discountFor,
  interestFor,
  levelsReached,
  normalizeVersion,
  rateText,
  termsOf,
  versionAt,
} from '#modules/finance/domain/collections'

/*
 * Crédito e cobrança (Prompt 11, bloco 11.8, D-085). Permissões no âmbito da entidade legal:
 * - `finance.collections.read` consulta políticas, carteira em cobrança e acções;
 * - `finance.collections.manage` prepara e submete versões da política, gera as acções e regista-as;
 * - `finance.collections.approve` aprova ou recusa versões submetidas por outra pessoa.
 *
 * Juros de mora e desconto de pronto pagamento só se calculam e mostram, pela versão aprovada em vigor à data; cobrar
 * juros (nota de débito) ou conceder o desconto (nota de crédito) faz-se nas Vendas, à mão. As acções saem dos níveis
 * atingidos (uma por título e nível, idempotente); não há envios automáticos.
 */

const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const today = () => new Date().toISOString().slice(0, 10)
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.collections.read'),
    manage: await permissionScope(scope, 'finance.collections.manage'),
    approve: await permissionScope(scope, 'finance.collections.approve'),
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
async function entities(scope: TenantScope, s: Scopes, le?: string) {
  const les = visible(s)
  if (les !== null && !les.length) throw denied('Não pode consultar a cobrança.')
  if (le) {
    if (!isUuid(le) || (les !== null && !les.includes(le))) throw ApiError.notFound()
    const exists = (
      await scope.trx.rawQuery(`select 1 from legal_entities where tenant_id = ? and id = ?`, [
        scope.context.tenantId,
        le,
      ])
    ).rows[0]
    if (!exists) throw ApiError.notFound()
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

/** A entidade indicada no pedido existe nesta empresa (a de outra empresa dá 404, como as restantes). */
async function entityExists(scope: TenantScope, le: string) {
  const r = (
    await scope.trx.rawQuery(`select 1 from legal_entities where tenant_id = ? and id = ?`, [
      scope.context.tenantId,
      le,
    ])
  ).rows[0]
  if (!r) throw ApiError.notFound()
}

const VERSION_SELECT = `select v.*, v.valid_from::text as vf, le.code as le_code, cu.full_name as creator,
    su.full_name as submitter, du.full_name as decider
  from finance_collection_policy_versions v
  join legal_entities le on le.tenant_id = v.tenant_id and le.id = v.legal_entity_id
  left join users cu on cu.id = v.created_by
  left join users su on su.id = v.submitted_by
  left join users du on du.id = v.decided_by`

function versionView(v: any, s: Scopes, me: string) {
  const t = termsOf(v)
  return {
    id: v.id as string,
    version: Number(v.version),
    legalEntity: { id: v.legal_entity_id as string, code: v.le_code as string },
    validFrom: v.vf as string,
    interestRate: rateText(t.interestRate),
    dayCount: t.dayCount,
    graceDays: t.graceDays,
    discountRate: rateText(t.discountRate),
    discountDays: t.discountDays,
    levels: t.levels,
    source: v.source as string,
    status: v.status as string,
    createdBy: (v.creator as string) ?? null,
    submittedBy: (v.submitter as string) ?? null,
    decidedBy: (v.decider as string) ?? null,
    decidedAt: v.decided_at ? new Date(v.decided_at).toISOString() : null,
    decisionReason: (v.decision_reason as string) ?? null,
    can: {
      edit: v.status === 'DRAFT' && covers(s.manage, v.legal_entity_id),
      submit: v.status === 'DRAFT' && covers(s.manage, v.legal_entity_id),
      decide:
        v.status === 'SUBMITTED' && covers(s.approve, v.legal_entity_id) && v.submitted_by !== me,
    },
  }
}

async function versionRow(scope: TenantScope, id: string, lock = false) {
  if (!isUuid(id)) throw ApiError.notFound()
  return (
    await scope.trx.rawQuery(
      `select * from finance_collection_policy_versions where tenant_id = ? and id = ?${lock ? ' for update' : ''}`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
}
async function versionDetail(scope: TenantScope, id: string, s: Scopes) {
  const v = (
    await scope.trx.rawQuery(`${VERSION_SELECT} where v.tenant_id = ? and v.id = ?`, [
      scope.context.tenantId,
      id,
    ])
  ).rows[0] as any
  if (!v || !canRead(s, v.legal_entity_id)) throw ApiError.notFound()
  return versionView(v, s, scope.context.userId)
}

/** Versões aprovadas por entidade (para escolher a em vigor). */
async function approvedByEntity(scope: TenantScope, les: string[]) {
  const rows = (
    await scope.trx.rawQuery(
      `select *, valid_from::text as vf from finance_collection_policy_versions
        where tenant_id = ? and status = 'APPROVED' and legal_entity_id = any(?::uuid[])`,
      [scope.context.tenantId, les]
    )
  ).rows as any[]
  const out = new Map<string, any[]>()
  for (const r of rows)
    out.set(r.legal_entity_id, [...(out.get(r.legal_entity_id) ?? []), { ...r, validFrom: r.vf }])
  return out
}

/** Carteira em cobrança: cada título a receber em aberto com atraso, juros e desconto calculados e o nível atingido. */
async function portfolio(scope: TenantScope, les: string[], asOf: string) {
  const items = await receivableSchedules(scope, les, asOf)
  const approved = await approvedByEntity(scope, les)
  return items.map(({ title, rows }) => {
    const v = versionAt(approved.get(title.legalEntity.id) ?? [], asOf)
    const t = v ? termsOf(v) : null
    const interest = t ? rows.reduce((x, r) => x + interestFor(r.open, r.daysOverdue, t), 0n) : null
    const open = dbCents(title.open)
    const discount = t ? discountFor(open, title.issueDate, asOf, t) : null
    const reached = t ? levelsReached(t.levels, title.daysOverdue) : []
    const level = reached[reached.length - 1] ?? null
    return {
      title,
      policyVersionId: (v?.id as string) ?? null,
      interest: interest === null ? null : money(interest),
      discount: discount ? { amount: money(discount.amount), until: discount.until } : null,
      level: level ? { no: level.levelNo, days: level.days, action: level.action } : null,
      reached,
      terms: t,
    }
  })
}

const ACTION_SELECT = `select a.*, a.due_on::text as d, t.origin_ref, t.party_label, t.currency, t.status as t_status,
    le.code as le_code, u.full_name as closer
  from finance_collection_actions a
  join finance_titles t on t.tenant_id = a.tenant_id and t.id = a.title_id
  join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
  left join users u on u.id = a.closed_by`

function actionView(a: any, s: Scopes) {
  return {
    id: a.id as string,
    version: Number(a.version),
    legalEntity: { id: a.legal_entity_id as string, code: a.le_code as string },
    title: {
      id: a.title_id as string,
      originRef: a.origin_ref as string,
      party: a.party_label as string,
      currency: String(a.currency).trim(),
      settled: a.t_status === 'SETTLED',
    },
    levelNo: Number(a.level_no),
    daysThreshold: Number(a.days_threshold),
    action: a.action as string,
    instructions: (a.instructions as string) ?? null,
    dueOn: a.d as string,
    status: a.status as string,
    result: (a.result as string) ?? null,
    closedBy: (a.closer as string) ?? null,
    closedAt: a.closed_at ? new Date(a.closed_at).toISOString() : null,
    can: { close: a.status === 'OPEN' && covers(s.manage, a.legal_entity_id) },
  }
}

export class FinanceCollectionService {
  // ------------------------------------------------------------------ políticas

  versions(context: TenantContext, f: { legalEntityId?: string }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entities(scope, s, f.legalEntityId)
      const rows = (
        await scope.trx.rawQuery(
          `${VERSION_SELECT} where v.tenant_id = ? and v.legal_entity_id = any(?::uuid[])
            order by le.code, v.valid_from desc, v.created_at desc, v.id`,
          [context.tenantId, les]
        )
      ).rows as any[]
      const approved = await approvedByEntity(scope, les)
      return rows.map((v) => ({
        ...versionView(v, s, context.userId),
        inForce: versionAt(approved.get(v.legal_entity_id) ?? [], today())?.id === v.id,
      }))
    })
  }

  version(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => versionDetail(scope, id, await scopesOf(scope)))
  }

  createVersion(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const le = typeof raw.legalEntityId === 'string' ? raw.legalEntityId : ''
      if (!isUuid(le))
        fail([{ path: 'legalEntityId', code: 'REQUIRED', message: 'Entidade legal.' }])
      if (!canRead(s, le)) throw ApiError.notFound()
      await entityExists(scope, le)
      if (!covers(s.manage, le)) throw denied('Não prepara políticas desta entidade.')
      const v = normalizeVersion(raw)
      fail(v.issues)
      const t = v.terms
      const id = (
        (
          await scope.trx.rawQuery(
            `insert into finance_collection_policy_versions (tenant_id, legal_entity_id, valid_from, interest_rate,
                day_count, grace_days, discount_rate, discount_days, levels, source, created_by, updated_by)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?) returning id`,
            [
              context.tenantId,
              le,
              v.validFrom,
              rateText(t.interestRate),
              t.dayCount,
              t.graceDays,
              rateText(t.discountRate),
              t.discountDays,
              JSON.stringify(t.levels),
              v.source,
              context.userId,
              context.userId,
            ] as never[]
          )
        ).rows[0] as any
      ).id as string
      await audit(scope, {
        action: 'finance_collection_policy.created',
        entityType: 'finance_collection_policy',
        entityId: id,
        metadata: { legalEntityId: le, validFrom: v.validFrom },
      })
      return versionDetail(scope, id, s)
    })
  }

  updateVersion(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const cur = await versionRow(scope, id, true)
      if (!cur || !canRead(s, cur.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, cur.legal_entity_id))
        throw denied('Não prepara políticas desta entidade.')
      if (Number(raw.expectedVersion) !== Number(cur.version))
        throw ApiError.versionConflict(Number(cur.version))
      if (cur.status !== 'DRAFT')
        throw ApiError.conflict('INVALID_STATE', 'Só um rascunho se altera.')
      const v = normalizeVersion(raw)
      fail(v.issues)
      const t = v.terms
      await scope.trx.rawQuery(
        `update finance_collection_policy_versions set valid_from = ?, interest_rate = ?, day_count = ?, grace_days = ?,
            discount_rate = ?, discount_days = ?, levels = ?::jsonb, source = ?, version = version + 1, updated_at = now(),
            updated_by = ? where tenant_id = ? and id = ?`,
        [
          v.validFrom,
          rateText(t.interestRate),
          t.dayCount,
          t.graceDays,
          rateText(t.discountRate),
          t.discountDays,
          JSON.stringify(t.levels),
          v.source,
          context.userId,
          context.tenantId,
          id,
        ] as never[]
      )
      return versionDetail(scope, id, s)
    })
  }

  /** Submeter (quem prepara), aprovar ou recusar (outra pessoa, com motivo na recusa). */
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
      if (Number(raw.expectedVersion) !== Number(cur.version))
        throw ApiError.versionConflict(Number(cur.version))
      if (action === 'submit') {
        if (!covers(s.manage, cur.legal_entity_id))
          throw denied('Não submete políticas desta entidade.')
        if (cur.status !== 'DRAFT')
          throw ApiError.conflict('INVALID_STATE', 'Só um rascunho se submete.')
        await scope.trx.rawQuery(
          `update finance_collection_policy_versions set status = 'SUBMITTED', submitted_by = ?, submitted_at = now(),
              version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
          [context.userId, context.userId, t, id]
        )
      } else {
        if (!covers(s.approve, cur.legal_entity_id))
          throw denied('Não aprova políticas desta entidade.')
        if (cur.status !== 'SUBMITTED')
          throw ApiError.conflict('INVALID_STATE', 'Só uma versão submetida se decide.')
        if (cur.submitted_by === context.userId)
          throw ApiError.conflict('SELF_APPROVAL', 'Quem submeteu a versão não a decide.')
        const reason =
          typeof raw.reason === 'string' && raw.reason.trim().length >= 5
            ? raw.reason.trim().slice(0, 300)
            : null
        if (action === 'reject' && !reason)
          fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
        try {
          await scope.trx.rawQuery(
            `update finance_collection_policy_versions set status = ?, decided_by = ?, decided_at = now(),
                decision_reason = ?, version = version + 1, updated_at = now(), updated_by = ?
              where tenant_id = ? and id = ?`,
            [
              action === 'approve' ? 'APPROVED' : 'REJECTED',
              context.userId,
              reason,
              context.userId,
              t,
              id,
            ] as never[]
          )
        } catch (e: any) {
          if (e?.code === '23505')
            throw ApiError.conflict(
              'VERSION_EXISTS',
              'Já há uma versão aprovada desta entidade com a mesma data de início.'
            )
          throw e
        }
      }
      await audit(scope, {
        action: `finance_collection_policy.${action === 'submit' ? 'submitted' : action === 'approve' ? 'approved' : 'rejected'}`,
        entityType: 'finance_collection_policy',
        entityId: id,
        metadata: { reason: raw.reason ?? undefined },
      })
      return versionDetail(scope, id, s)
    })
  }

  // ------------------------------------------------------------------ carteira e acções

  /** Títulos a receber em aberto com atraso, juros e desconto calculados (só mostrados) e o nível atingido. */
  portfolio(
    context: TenantContext,
    f: { legalEntityId?: string; asOf?: string; overdue?: boolean }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entities(scope, s, f.legalEntityId)
      const asOf = f.asOf ?? today()
      const items = await portfolio(scope, les, asOf)
      return {
        asOf,
        items: items
          .filter((x) => !f.overdue || x.title.daysOverdue > 0)
          .map((x) => ({
            title: x.title,
            policyVersionId: x.policyVersionId,
            interest: x.interest,
            discount: x.discount,
            level: x.level,
          })),
      }
    })
  }

  /**
   * Gera as acções em falta para os níveis atingidos à data (uma por título e nível; idempotente) e cancela as abertas
   * de títulos já liquidados.
   */
  generate(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const le = typeof raw.legalEntityId === 'string' ? raw.legalEntityId : ''
      if (!isUuid(le))
        fail([{ path: 'legalEntityId', code: 'REQUIRED', message: 'Entidade legal.' }])
      if (!canRead(s, le)) throw ApiError.notFound()
      await entityExists(scope, le)
      if (!covers(s.manage, le)) throw denied('Não gere a cobrança desta entidade.')
      const t = context.tenantId
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        `${t}:collections:${le}`,
      ])
      const asOf = today()
      const items = await portfolio(scope, [le], asOf)
      let created = 0
      for (const x of items) {
        if (!x.policyVersionId) continue
        for (const l of x.reached) {
          const due = new Date(`${x.title.nextDue ?? x.title.dueDate}T00:00:00Z`)
          due.setUTCDate(due.getUTCDate() + l.days)
          const ins = await scope.trx.rawQuery(
            `insert into finance_collection_actions (tenant_id, legal_entity_id, title_id, policy_version_id, level_no,
                days_threshold, action, instructions, due_on, created_by, updated_by)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             on conflict (tenant_id, title_id, level_no) do nothing returning id`,
            [
              t,
              le,
              x.title.id,
              x.policyVersionId,
              l.levelNo,
              l.days,
              l.action,
              l.instructions,
              due.toISOString().slice(0, 10),
              context.userId,
              context.userId,
            ] as never[]
          )
          if (ins.rows.length) created++
        }
      }
      const cancelled = (
        await scope.trx.rawQuery(
          `update finance_collection_actions a set status = 'CANCELLED', result = 'Título liquidado', closed_by = ?,
              closed_at = now(), version = a.version + 1, updated_at = now(), updated_by = ?
             from finance_titles t
            where a.tenant_id = ? and a.legal_entity_id = ? and a.status = 'OPEN'
              and t.tenant_id = a.tenant_id and t.id = a.title_id and t.status = 'SETTLED' returning a.id`,
          [context.userId, context.userId, t, le]
        )
      ).rows.length
      await audit(scope, {
        action: 'finance_collection.generated',
        entityType: 'legal_entity',
        entityId: le,
        metadata: { created, cancelled, asOf },
      })
      return { created, cancelled }
    })
  }

  actions(
    context: TenantContext,
    f: { legalEntityId?: string; status?: string; limit: number; offset: number }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entities(scope, s, f.legalEntityId)
      const params: unknown[] = [context.tenantId, les]
      let where = 'a.tenant_id = ? and a.legal_entity_id = any(?::uuid[])'
      if (f.status) ((where += ' and a.status = ?'), params.push(f.status))
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_collection_actions a where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${ACTION_SELECT} where ${where} order by a.due_on, a.level_no, a.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((a) => actionView(a, s)) }
    })
  }

  /** Regista a acção como feita (com o resultado) ou cancela-a (com motivo). */
  close(
    context: TenantContext,
    id: string,
    raw: Record<string, unknown>,
    status: 'DONE' | 'CANCELLED'
  ) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const a = (
        await scope.trx.rawQuery(
          `select * from finance_collection_actions where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      if (!a || !canRead(s, a.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, a.legal_entity_id)) throw denied('Não regista acções desta entidade.')
      if (Number(raw.expectedVersion) !== Number(a.version))
        throw ApiError.versionConflict(Number(a.version))
      if (a.status !== 'OPEN') throw ApiError.conflict('INVALID_STATE', 'A acção já foi fechada.')
      const result = typeof raw.result === 'string' ? raw.result.trim().slice(0, 500) : ''
      if (result.length < 3)
        fail([
          {
            path: 'result',
            code: 'REQUIRED',
            message: status === 'DONE' ? 'Resultado da acção.' : 'Motivo do cancelamento.',
          },
        ])
      await scope.trx.rawQuery(
        `update finance_collection_actions set status = ?, result = ?, closed_by = ?, closed_at = now(),
            version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [status, result, context.userId, context.userId, t, id] as never[]
      )
      await audit(scope, {
        action: `finance_collection_action.${status === 'DONE' ? 'done' : 'cancelled'}`,
        entityType: 'finance_collection_action',
        entityId: id,
        metadata: { result, level: Number(a.level_no), action: a.action, dueOn: day(a.due_on) },
      })
      const row = (
        await scope.trx.rawQuery(`${ACTION_SELECT} where a.tenant_id = ? and a.id = ?`, [t, id])
      ).rows[0] as any
      return actionView(row, s)
    })
  }
}
