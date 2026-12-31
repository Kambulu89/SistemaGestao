import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import {
  buildStatement,
  statementFile,
  toCents,
  type Movement,
  type MovementKind,
  type StatementFilter,
} from '#shared/account_statement'
import { supplierAdvanceEntries } from '#shared/supplier_advance_ledger'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope } from '#modules/rbac/index'

/*
 * Extracto de conta corrente do fornecedor: facturas validadas a crédito (líquidas da retenção, como a obrigação);
 * notas de crédito validadas, pagamentos e adiantamentos a débito; os estornos a crédito. A aplicação de um
 * adiantamento a uma factura não é um movimento (o dinheiro já saiu com o adiantamento). Permissão:
 * `procurement.payables.read` ou `.pay`, por entidade.
 */

async function visible(scope: TenantScope) {
  const read = await permissionScope(scope, 'procurement.payables.read')
  const pay = await permissionScope(scope, 'procurement.payables.pay')
  if (read.tenant || pay.tenant) return null
  const les = new Set([...read.legalEntityIds, ...pay.legalEntityIds])
  if (!les.size) throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar contas correntes.')
  return les
}

async function supplier(scope: TenantScope, id: string) {
  if (!isUuid(id)) throw ApiError.notFound()
  const s = (
    await scope.trx.rawQuery(
      `select s.id, p.code, p.name from suppliers s
         join business_partners p on p.tenant_id = s.tenant_id and p.id = s.partner_id
        where s.tenant_id = ? and s.id = ?`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as { id: string; code: string; name: string } | undefined
  if (!s) throw ApiError.notFound()
  return s
}

async function movements(scope: TenantScope, supplierId: string, les: Set<string> | null) {
  const t = scope.context.tenantId
  const rows = (
    await scope.trx.rawQuery(
      `select x.*, le.code as le_code from (
          select 'INVOICE' as kind, i.id as document_id, i.invoice_number as reference, i.invoice_date::text as date,
                 i.validated_at::text as at, p.legal_entity_id, p.currency, 0 as debit, p.amount as credit
            from procurement_payables p
            join purchase_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
           where p.tenant_id = ? and p.supplier_id = ?
          union all
          select 'CREDIT_NOTE', c.id, c.credit_note_number, c.credit_note_date::text, c.validated_at::text,
                 c.legal_entity_id, c.currency, c.total_amount - c.withholding_total, 0
            from purchase_credit_notes c
           where c.tenant_id = ? and c.supplier_id = ? and c.status = 'VALIDATED'
          union all
          -- Os pagamentos por adiantamento ficam de fora; o estorno tem montante negativo e passa para o crédito.
          select case when y.reversal_of_id is null then 'PAYMENT' else 'PAYMENT_REVERSAL' end, i.id, y.reference,
                 y.paid_on::text, y.created_at::text, p.legal_entity_id, p.currency,
                 case when y.reversal_of_id is null then y.amount else 0 end,
                 case when y.reversal_of_id is null then 0 else -y.amount end
            from procurement_payments y
            join procurement_payables p on p.tenant_id = y.tenant_id and p.id = y.payable_id
            join purchase_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
           where y.tenant_id = ? and p.supplier_id = ? and y.advance_ref is null
        ) x join legal_entities le on le.tenant_id = ? and le.id = x.legal_entity_id`,
      [t, supplierId, t, supplierId, t, supplierId, t]
    )
  ).rows as any[]
  const list = rows.map<Movement>((r) => ({
    kind: r.kind as MovementKind,
    documentId: r.document_id,
    reference: r.reference,
    date: r.date,
    at: r.at,
    legalEntity: { id: r.legal_entity_id, code: r.le_code },
    currency: String(r.currency).trim(),
    debit: toCents(r.debit),
    credit: toCents(r.credit),
  }))
  for (const a of await supplierAdvanceEntries(scope, supplierId)) {
    const base = {
      documentId: a.paymentId,
      reference: a.reference,
      legalEntity: a.legalEntity,
      currency: a.currency,
    }
    list.push({
      ...base,
      kind: 'ADVANCE',
      date: a.date,
      at: a.at,
      debit: toCents(a.amount),
      credit: 0n,
    })
    if (a.reversal)
      list.push({
        ...base,
        kind: 'ADVANCE_REVERSAL',
        date: a.reversal.date,
        at: a.reversal.at,
        debit: 0n,
        credit: toCents(a.amount),
      })
  }
  return list.filter((m) => !les || les.has(m.legalEntity.id))
}

async function load(scope: TenantScope, supplierId: string, filter: StatementFilter) {
  const les = await visible(scope)
  const party = await supplier(scope, supplierId)
  const all = await movements(scope, supplierId, les)
  return { party, ...buildStatement(all, filter, 'CREDIT') }
}

export class SupplierStatementService {
  statement(context: TenantContext, supplierId: string, filter: StatementFilter) {
    return runInTenant(context, (scope) => load(scope, supplierId, filter))
  }

  export(
    context: TenantContext,
    supplierId: string,
    filter: StatementFilter,
    format: 'csv' | 'xlsx'
  ) {
    return runInTenant(context, async (scope) => {
      const s = await load(scope, supplierId, filter)
      await audit(scope, {
        action: 'procurement.account_statement.exported',
        entityType: 'supplier',
        entityId: s.party.id,
        metadata: { format, from: s.from, to: s.to, groups: s.groups.length },
      })
      return statementFile(s, format, `conta-corrente-${s.party.code}`)
    })
  }
}
