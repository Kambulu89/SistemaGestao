import type { TenantScope } from '#modules/tenancy/index'
import { budgetActuals, fiscalYearsForBudget } from '#modules/accounting/index'
import {
  procurementBudgetCommitments,
  procurementBudgetDocuments,
} from '#modules/procurement/index'
import { dbCents } from '#modules/finance/domain/treasury'

/**
 * Leituras para a execução do orçamento (11.9b, D-087), todas pelos contratos das outras áreas: períodos NORMAL e
 * realizado contabilizado (Contabilidade), comprometido e documentos com realizado (Compras), entre o início e o fim do
 * exercício (pela data do documento).
 */
export async function executionInputs(scope: TenantScope, le: string, fiscalYearId: string) {
  const [fy] = await fiscalYearsForBudget(scope, le, fiscalYearId)
  const [actuals, commitments, documents] = [
    await budgetActuals(scope, le, fiscalYearId),
    await procurementBudgetCommitments(scope, le, fy.startDate, fy.endDate),
    await procurementBudgetDocuments(scope, le, fy.startDate, fy.endDate),
  ]
  return {
    fiscalYear: fy,
    periods: fy.periods,
    actuals: actuals.map((a) => ({ ...a, amount: dbCents(a.amount) })),
    commitments: commitments.map((c) => ({ ...c, amount: dbCents(c.amount) })),
    documents: documents.map((d) => ({
      costCenterId: d.costCenterId,
      date: d.date,
      expensePart: dbCents(d.expensePart),
      inTransit: d.inTransit,
    })),
    rawDocuments: documents,
  }
}
