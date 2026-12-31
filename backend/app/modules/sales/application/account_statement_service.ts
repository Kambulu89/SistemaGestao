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
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope } from '#modules/rbac/index'

/*
 * Extracto de conta corrente do cliente: facturas emitidas e notas de débito a débito; notas de crédito e recebimentos
 * confirmados a crédito; reembolsos confirmados e estornos de recebimentos a débito. A aplicação de um adiantamento não
 * é um movimento (o dinheiro já entrou com o recibo). Permissão: `sales.collections.read` ou `.manage`, por entidade.
 */

/** Entidades que o utilizador vê (null = todas). */
async function visible(scope: TenantScope) {
  const read = await permissionScope(scope, 'sales.collections.read')
  const manage = await permissionScope(scope, 'sales.collections.manage')
  if (read.tenant || manage.tenant) return null
  const les = new Set([...read.legalEntityIds, ...manage.legalEntityIds])
  if (!les.size) throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar contas correntes.')
  return les
}

async function customer(scope: TenantScope, id: string) {
  if (!isUuid(id)) throw ApiError.notFound()
  const c = (
    await scope.trx.rawQuery(
      `select c.id, p.code, p.name from customers c
         join business_partners p on p.tenant_id = c.tenant_id and p.id = c.partner_id
        where c.tenant_id = ? and c.id = ?`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as { id: string; code: string; name: string } | undefined
  if (!c) throw ApiError.notFound()
  return c
}

async function movements(scope: TenantScope, customerId: string, les: Set<string> | null) {
  const t = scope.context.tenantId
  const rows = (
    await scope.trx.rawQuery(
      `select x.*, le.code as le_code from (
          select 'INVOICE' as kind, id as document_id, number as reference, invoice_date::text as date,
                 issued_at::text as at, legal_entity_id, currency, payable_total as debit, 0 as credit
            from sales_invoices where tenant_id = ? and customer_id = ? and status in ('ISSUED','CORRECTED')
          union all
          select case kind when 'DEBIT' then 'DEBIT_NOTE' else 'CREDIT_NOTE' end, id, number, note_date::text,
                 issued_at::text, legal_entity_id, currency,
                 case kind when 'DEBIT' then payable_total else 0 end,
                 case kind when 'CREDIT' then payable_total else 0 end
            from sales_notes where tenant_id = ? and customer_id = ? and status = 'ISSUED'
          union all
          select 'RECEIPT', id, number, received_date::text, confirmed_at::text, legal_entity_id, currency, 0, amount
            from sales_receipts where tenant_id = ? and customer_id = ? and status in ('CONFIRMED','REVERSED')
          union all
          select 'RECEIPT_REVERSAL', id, number, reversed_at::date::text, reversed_at::text, legal_entity_id, currency,
                 amount, 0
            from sales_receipts where tenant_id = ? and customer_id = ? and status = 'REVERSED'
          union all
          select 'REFUND', f.id, coalesce(n.number, r.number), f.refund_date::text, f.confirmed_at::text,
                 f.legal_entity_id, f.currency, f.amount, 0
            from sales_refunds f
            left join sales_notes n on n.tenant_id = f.tenant_id and n.id = f.note_id
            left join sales_receipts r on r.tenant_id = f.tenant_id and r.id = f.receipt_id
           where f.tenant_id = ? and f.customer_id = ? and f.status = 'CONFIRMED'
        ) x join legal_entities le on le.tenant_id = ? and le.id = x.legal_entity_id`,
      [...Array.from({ length: 5 }, () => [t, customerId]).flat(), t]
    )
  ).rows as any[]
  return rows
    .filter((r) => !les || les.has(r.legal_entity_id))
    .map<Movement>((r) => ({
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
}

async function load(scope: TenantScope, customerId: string, filter: StatementFilter) {
  const les = await visible(scope)
  const party = await customer(scope, customerId)
  const all = await movements(scope, customerId, les)
  return { party, ...buildStatement(all, filter, 'DEBIT') }
}

export class CustomerStatementService {
  statement(context: TenantContext, customerId: string, filter: StatementFilter) {
    return runInTenant(context, (scope) => load(scope, customerId, filter))
  }

  export(
    context: TenantContext,
    customerId: string,
    filter: StatementFilter,
    format: 'csv' | 'xlsx'
  ) {
    return runInTenant(context, async (scope) => {
      const s = await load(scope, customerId, filter)
      await audit(scope, {
        action: 'sales.account_statement.exported',
        entityType: 'customer',
        entityId: s.party.id,
        metadata: { format, from: s.from, to: s.to, groups: s.groups.length },
      })
      return statementFile(s, format, `conta-corrente-${s.party.code}`)
    })
  }
}
