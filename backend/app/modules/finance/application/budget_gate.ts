import type { BudgetGate, BudgetGateResult } from '#shared/budget_gate'
import type { TenantScope } from '#modules/tenancy/index'
import { fiscalYearsForBudget } from '#modules/accounting/index'
import { executionInputs } from '#modules/finance/application/budget_execution_inputs'
import { budgetLockKey } from '#modules/finance/application/budgets_service'
import { consumptionOf } from '#modules/finance/domain/budget_execution'
import { dbCents } from '#modules/finance/domain/treasury'

/*
 * Implementação da porta `BudgetGate` (11.9c, D-088), registada no arranque. Para a data do documento das Compras
 * escolhe o exercício da entidade, toma o bloqueio desse orçamento (o mesmo da activação, por isso uma activação e um
 * compromisso nunca se cruzam) e responde:
 * - orçamento fechado → CLOSED;
 * - orçamento aberto com versão activa → ACTIVE, com o orçado anual do centro de custo (gastos de todas as contas e
 *   meses da versão activa, D3a), o consumo nesta hora (comprometido + trânsito + realizado, o mesmo do relatório) e
 *   o controlo da versão;
 * - sem exercício, sem orçamento ou só com versões por activar → NONE, com a política da entidade (ALLOW por omissão).
 */

async function missingPolicy(scope: TenantScope, le: string) {
  const r = (
    await scope.trx.rawQuery(
      `select missing_budget_policy from finance_budget_settings where tenant_id = ? and legal_entity_id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
  return ((r?.missing_budget_policy as string) ?? 'ALLOW') as 'ALLOW' | 'WARN' | 'BLOCK'
}

export const financeBudgetGate: BudgetGate = {
  async evaluate(raw, q): Promise<BudgetGateResult> {
    const scope = raw as TenantScope
    const t = scope.context.tenantId
    const fy = (await fiscalYearsForBudget(scope, q.legalEntityId)).find(
      (y) => q.date >= y.startDate && q.date <= y.endDate
    )
    if (fy) {
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        budgetLockKey(t, q.legalEntityId, fy.id),
      ])
      const b = (
        await scope.trx.rawQuery(
          `select b.id, b.code, b.status, b.active_version_id, v.control from finance_budgets b
             left join finance_budget_versions v on v.tenant_id = b.tenant_id and v.id = b.active_version_id
            where b.tenant_id = ? and b.legal_entity_id = ? and b.fiscal_year_id = ?`,
          [t, q.legalEntityId, fy.id]
        )
      ).rows[0] as any
      if (b?.status === 'CLOSED') return { mode: 'CLOSED', budgetId: b.id, budgetCode: b.code }
      if (b?.active_version_id) {
        const budgeted = dbCents(
          (
            (
              await scope.trx.rawQuery(
                `select coalesce(sum(l.amount), 0)::text as s from finance_budget_lines l
                   join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
                  where l.tenant_id = ? and l.version_id = ? and l.cost_center_id = ? and a.nature = 'EXPENSE'`,
                [t, b.active_version_id, q.costCenterId]
              )
            ).rows[0] as any
          ).s
        )
        const consumed =
          consumptionOf(await executionInputs(scope, q.legalEntityId, fy.id)).byCostCenter.get(
            q.costCenterId
          ) ?? 0n
        return {
          mode: 'ACTIVE',
          budgetId: b.id,
          budgetCode: b.code,
          control: b.control,
          budgeted,
          consumed,
          available: budgeted - consumed,
        }
      }
    }
    return { mode: 'NONE', missingPolicy: await missingPolicy(scope, q.legalEntityId) }
  },
}
