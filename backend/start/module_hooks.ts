/*
| Ligações entre módulos registadas no arranque (para não criar importações circulares):
| - efeito da conclusão de aprovações de contas bancárias (configurações) e de vagas e propostas (RH);
| - filtro de notificações pelas configurações da empresa;
| - quem regista liquidações (origens ou Finanças, por entidade).
*/
import { registerSubjectHandler } from '#modules/approvals/index'
import { registerNotificationFilter } from '#modules/notifications/index'
import { onBankAccountDecided, tenantSettings } from '#modules/settings/index'
import { onCompensationDecided, onOfferDecided, onRequisitionDecided } from '#modules/hr/index'
import { settlementInFinance } from '#modules/finance/index'
import { registerSettlementGuard } from '#shared/settlement_guard'
import type { TenantScope } from '#modules/tenancy/index'

registerSubjectHandler('bank_account', onBankAccountDecided)
registerSubjectHandler('job_requisition', onRequisitionDecided)
registerSubjectHandler('job_offer', onOfferDecided)
registerSubjectHandler('compensation_proposal', onCompensationDecided)

// Liquidações nas Finanças (11.3): as origens recusam o registo directo quando a entidade liquida nas Finanças.
registerSettlementGuard((scope, legalEntityId) =>
  settlementInFinance(scope as TenantScope, legalEntityId)
)

registerNotificationFilter(async (scope, type) => {
  const settings = await tenantSettings(scope)
  if (type === 'approval.pending') return settings.notifyApprovalPending
  if (type === 'approval.approved' || type === 'approval.rejected')
    return settings.notifyApprovalDecided
  return true
})
