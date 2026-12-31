/*
| Ligações entre módulos registadas no arranque (para não criar importações circulares):
| - efeito da conclusão de aprovações de contas bancárias (configurações) e de vagas e propostas (RH);
| - filtro de notificações pelas configurações da empresa;
| - quem regista liquidações (origens ou Finanças, por entidade);
| - o orçamento das Finanças no controlo dos compromissos das Compras;
| - os adiantamentos a fornecedores no extracto de conta corrente das Compras.
*/
import { registerSubjectHandler } from '#modules/approvals/index'
import { registerNotificationFilter } from '#modules/notifications/index'
import { onBankAccountDecided, tenantSettings } from '#modules/settings/index'
import { onCompensationDecided, onOfferDecided, onRequisitionDecided } from '#modules/hr/index'
import {
  financeBudgetGate,
  settlementInFinance,
  supplierAdvanceLedger,
} from '#modules/finance/index'
import { registerSupplierAdvanceLedger } from '#shared/supplier_advance_ledger'
import { registerSettlementGuard } from '#shared/settlement_guard'
import { registerBudgetGate } from '#shared/budget_gate'
import type { TenantScope } from '#modules/tenancy/index'

registerSubjectHandler('bank_account', onBankAccountDecided)
registerSubjectHandler('job_requisition', onRequisitionDecided)
registerSubjectHandler('job_offer', onOfferDecided)
registerSubjectHandler('compensation_proposal', onCompensationDecided)

// Liquidações nas Finanças (11.3): as origens recusam o registo directo quando a entidade liquida nas Finanças.
registerSettlementGuard((scope, legalEntityId) =>
  settlementInFinance(scope as TenantScope, legalEntityId)
)

// Orçamento das Finanças no controlo das Compras (11.9c): as Compras consultam a porta, sem importar as Finanças.
registerBudgetGate(financeBudgetGate)

// Adiantamentos a fornecedores no extracto de conta corrente, pela mesma via.
registerSupplierAdvanceLedger((scope, supplierId) =>
  supplierAdvanceLedger(scope as TenantScope, supplierId)
)

registerNotificationFilter(async (scope, type) => {
  const settings = await tenantSettings(scope)
  if (type === 'approval.pending') return settings.notifyApprovalPending
  if (type === 'approval.approved' || type === 'approval.rejected')
    return settings.notifyApprovalDecided
  return true
})
