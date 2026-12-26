import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { canRead, scopesOf } from '#modules/finance/application/budgets_service'

/*
 * Política da entidade para compras sem orçamento (11.9c, D4a, D-088). Ler com `finance.budgets.read|manage|approve`
 * no âmbito da entidade; alterar com `finance.budgets.approve` (é uma decisão de controlo, como aprovar o orçamento).
 * Entidade fora do âmbito ou de outra empresa: 404.
 */

export const MISSING_POLICIES = ['ALLOW', 'WARN', 'BLOCK'] as const
type Policy = (typeof MISSING_POLICIES)[number]

const covers = (s: { tenant: boolean; legalEntityIds: Set<string> }, le: string) =>
  s.tenant || s.legalEntityIds.has(le)

async function entityOf(scope: TenantScope, le: unknown) {
  if (typeof le !== 'string' || !isUuid(le)) throw ApiError.notFound()
  const s = await scopesOf(scope)
  if (!canRead(s, le)) throw ApiError.notFound()
  const e = (
    await scope.trx.rawQuery(`select id, code from legal_entities where tenant_id = ? and id = ?`, [
      scope.context.tenantId,
      le,
    ])
  ).rows[0] as any
  if (!e) throw ApiError.notFound()
  return { s, e }
}

async function view(scope: TenantScope, le: string, code: string, canManage: boolean) {
  const r = (
    await scope.trx.rawQuery(
      `select missing_budget_policy, version from finance_budget_settings where tenant_id = ? and legal_entity_id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
  return {
    legalEntity: { id: le, code },
    missingBudgetPolicy: ((r?.missing_budget_policy as Policy) ?? 'ALLOW') as Policy,
    version: r ? Number(r.version) : 0,
    canManage,
  }
}

export class FinanceBudgetSettingsService {
  show(context: TenantContext, legalEntityId: string) {
    return runInTenant(context, async (scope) => {
      const { s, e } = await entityOf(scope, legalEntityId)
      return view(scope, e.id, e.code, covers(s.approve, e.id))
    })
  }

  update(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const { s, e } = await entityOf(scope, raw.legalEntityId)
      if (!covers(s.approve, e.id))
        throw ApiError.forbidden(
          'OUT_OF_SCOPE',
          'Não altera a política de orçamento desta entidade.'
        )
      const policy = typeof raw.missingBudgetPolicy === 'string' ? raw.missingBudgetPolicy : ''
      if (!(MISSING_POLICIES as readonly string[]).includes(policy))
        throw ApiError.validation([
          { path: 'missingBudgetPolicy', code: 'INVALID', message: 'ALLOW, WARN ou BLOCK.' },
        ])
      const t = context.tenantId
      const cur = (
        await scope.trx.rawQuery(
          `select missing_budget_policy, version from finance_budget_settings
            where tenant_id = ? and legal_entity_id = ? for update`,
          [t, e.id]
        )
      ).rows[0] as any
      const expected = Number(raw.expectedVersion ?? 0)
      if ((cur ? Number(cur.version) : 0) !== expected)
        throw ApiError.versionConflict(cur ? Number(cur.version) : 0)
      if (cur)
        await scope.trx.rawQuery(
          `update finance_budget_settings set missing_budget_policy = ?, version = version + 1, updated_at = now(),
              updated_by = ? where tenant_id = ? and legal_entity_id = ?`,
          [policy, context.userId, t, e.id]
        )
      else
        await scope.trx.rawQuery(
          `insert into finance_budget_settings (tenant_id, legal_entity_id, missing_budget_policy, created_by, updated_by)
           values (?, ?, ?, ?, ?)`,
          [t, e.id, policy, context.userId, context.userId]
        )
      await audit(scope, {
        action: 'finance_budget_settings.updated',
        entityType: 'legal_entity',
        entityId: e.id,
        changes: {
          missingBudgetPolicy: { from: cur?.missing_budget_policy ?? 'ALLOW', to: policy },
        },
      })
      return view(scope, e.id, e.code, true)
    })
  }
}
