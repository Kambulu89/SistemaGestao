import { failureReason } from '#shared/failure_reason'
import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { postAccountingEvent } from '#modules/accounting/index'
import { rateOn } from '#modules/settings/index'
import { dbScaled, scaledText } from '#modules/sales/domain/pricing'
import {
  ACCOUNTING_SOURCE,
  advanceAmounts,
  documentAmounts,
  receiptAmounts,
  refundAmounts,
} from '#modules/sales/domain/integration'

/*
 * Integração de Vendas (10.12). Cada facto de vendas que mexe em valores — emissão de factura/factura-recibo, nota de
 * crédito/débito, recebimento confirmado, uso de adiantamento, reembolso confirmado — grava UM evento (chave única)
 * na mesma transacção do documento e envia-o ao motor de contabilização (origem `SALES`) num savepoint: se falhar
 * (sem regra, sem câmbio), o documento fica e o evento repete-se depois; o motor também é idempotente pela chave, por
 * isso nunca há dois lançamentos. Stock e custo das vendas: Inventário (expedição/devolução). Liquidação: o contrato de
 * leitura `salesSettlements` serve o futuro módulo Finanças (Prompt 11).
 */

type DocType = 'INVOICE' | 'CREDIT_NOTE' | 'DEBIT_NOTE' | 'RECEIPT' | 'ADVANCE' | 'REFUND'
const cents = (v: unknown) => dbScaled(v ?? '0', 2)
const rate10 = (v: unknown) => dbScaled(v ?? '1', 10)
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'sales.integration.read'),
    manage: await permissionScope(scope, 'sales.integration.manage'),
  }
}
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)

async function functionalOf(scope: TenantScope, le: string) {
  const r = (
    await scope.trx.rawQuery(
      `select functional_currency, country_code from legal_entities where tenant_id = ? and id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
  return { currency: String(r.functional_currency).trim(), country: String(r.country_code).trim() }
}
/** Câmbio do dia para a moeda funcional (1 na mesma moeda); sem câmbio, o evento falha e repete-se mais tarde. */
async function dayRate(scope: TenantScope, le: string, currency: string, date: string) {
  const f = await functionalOf(scope, le)
  if (currency.trim() === f.currency) return 10n ** 10n
  const r = await rateOn(scope, currency.trim(), f.currency, date)
  if (!r)
    throw ApiError.conflict('NO_RATE', `Sem câmbio ${currency.trim()}→${f.currency} até ${date}.`)
  return rate10(r.rate)
}
async function taxCodesOf(scope: TenantScope, le: string) {
  const f = await functionalOf(scope, le)
  return (
    (
      await scope.trx.rawQuery(
        `select code, kind from tax_codes where tenant_id = ? and country_code = ? order by code`,
        [scope.context.tenantId, f.country]
      )
    ).rows as any[]
  ).map((c) => ({ code: c.code as string, kind: c.kind as 'TAX' | 'WITHHOLDING' }))
}
const summaryTaxes = (rows: any[]) =>
  rows.map((s) => ({
    code: String(s.code),
    kind: s.kind as 'TAX' | 'WITHHOLDING',
    amount: cents(s.amount),
    applied: s.applied !== false,
  }))

/** Montantes (moeda funcional) de um evento, calculados do documento no momento do envio. */
async function amountsOf(scope: TenantScope, x: any) {
  const t = scope.context.tenantId
  switch (x.document_type as DocType) {
    case 'INVOICE': {
      const i = (
        await scope.trx.rawQuery(`select * from sales_invoices where tenant_id = ? and id = ?`, [
          t,
          x.document_id,
        ])
      ).rows[0] as any
      const lines = (
        await scope.trx.rawQuery(
          `select l.net_amount, p.product_type from sales_invoice_lines l join products p on p.tenant_id = l.tenant_id and p.id = l.product_id
            where l.tenant_id = ? and l.invoice_id = ?`,
          [t, x.document_id]
        )
      ).rows as any[]
      return documentAmounts(
        lines.map((l) => ({ net: cents(l.net_amount), isStock: l.product_type !== 'SERVICE' })),
        summaryTaxes((i.tax_summary as any)?.summary ?? []),
        rate10(i.exchange_rate),
        await taxCodesOf(scope, i.legal_entity_id)
      )
    }
    case 'CREDIT_NOTE':
    case 'DEBIT_NOTE': {
      const n = (
        await scope.trx.rawQuery(`select * from sales_notes where tenant_id = ? and id = ?`, [
          t,
          x.document_id,
        ])
      ).rows[0] as any
      const lines = (
        await scope.trx.rawQuery(
          `select l.net_amount, p.product_type from sales_note_lines l
             join sales_invoice_lines il on il.tenant_id = l.tenant_id and il.id = l.invoice_line_id
             join products p on p.tenant_id = il.tenant_id and p.id = il.product_id
            where l.tenant_id = ? and l.note_id = ?`,
          [t, x.document_id]
        )
      ).rows as any[]
      return documentAmounts(
        lines.map((l) => ({ net: cents(l.net_amount), isStock: l.product_type !== 'SERVICE' })),
        summaryTaxes((n.tax_summary as any[]) ?? []),
        rate10(n.exchange_rate),
        await taxCodesOf(scope, n.legal_entity_id)
      )
    }
    case 'RECEIPT': {
      const r = (
        await scope.trx.rawQuery(
          `select *, received_date::text as rd from sales_receipts where tenant_id = ? and id = ?`,
          [t, x.document_id]
        )
      ).rows[0] as any
      let cleared: { amount: bigint; rate: bigint }[]
      if (r.purpose === 'INVOICE_RECEIPT') {
        const i = (
          await scope.trx.rawQuery(
            `select exchange_rate from sales_invoices where tenant_id = ? and id = ?`,
            [t, r.invoice_id]
          )
        ).rows[0] as any
        cleared = [{ amount: cents(r.amount), rate: rate10(i.exchange_rate) }]
      } else
        cleared = (
          (
            await scope.trx.rawQuery(
              `select a.amount, i.exchange_rate from sales_receipt_allocations a join sales_invoices i on i.tenant_id = a.tenant_id and i.id = a.invoice_id
                where a.tenant_id = ? and a.receipt_id = ?`,
              [t, x.document_id]
            )
          ).rows as any[]
        ).map((a) => ({ amount: cents(a.amount), rate: rate10(a.exchange_rate) }))
      return receiptAmounts({
        amount: cents(r.amount),
        method: r.method,
        dayRate: await dayRate(scope, r.legal_entity_id, r.currency, r.rd),
        cleared,
        advance: cents(r.advance_total),
      })
    }
    case 'ADVANCE': {
      const a = (
        await scope.trx.rawQuery(
          `select x.amount, r.legal_entity_id, r.currency, r.received_date::text as rd, i.exchange_rate
             from sales_advance_applications x join sales_receipts r on r.tenant_id = x.tenant_id and r.id = x.receipt_id
             join sales_invoices i on i.tenant_id = x.tenant_id and i.id = x.invoice_id
            where x.tenant_id = ? and x.id = ?`,
          [t, x.document_id]
        )
      ).rows[0] as any
      return advanceAmounts(
        cents(a.amount),
        await dayRate(scope, a.legal_entity_id, a.currency, a.rd),
        rate10(a.exchange_rate)
      )
    }
    case 'REFUND': {
      const f = (
        await scope.trx.rawQuery(
          `select f.*, f.refund_date::text as fd, n.exchange_rate, r.received_date::text as rd from sales_refunds f
             left join sales_notes n on n.tenant_id = f.tenant_id and n.id = f.note_id
             left join sales_receipts r on r.tenant_id = f.tenant_id and r.id = f.receipt_id
            where f.tenant_id = ? and f.id = ?`,
          [t, x.document_id]
        )
      ).rows[0] as any
      // Crédito de nota ao câmbio da nota; adiantamento ao câmbio do dia em que foi recebido (11.7b).
      return refundAmounts(
        cents(f.amount),
        f.method,
        f.note_id
          ? rate10(f.exchange_rate)
          : await dayRate(scope, f.legal_entity_id, f.currency, f.rd),
        await dayRate(scope, f.legal_entity_id, f.currency, f.fd)
      )
    }
  }
}

/** Envia um evento ao motor num savepoint; falhar não desfaz o documento (fica FAILED com o motivo). */
async function send(scope: TenantScope, id: string) {
  const t = scope.context.tenantId
  const x = (
    await scope.trx.rawQuery(
      `select *, occurred_on::text as d from sales_accounting_events where tenant_id = ? and id = ? for update`,
      [t, id]
    )
  ).rows[0] as any
  if (!x || x.status === 'POSTED' || x.status === 'DRAFTED') return (x?.status as string) ?? null
  await scope.trx.rawQuery('savepoint sales_accounting')
  try {
    const a = await amountsOf(scope, x)
    const res = await postAccountingEvent(scope, {
      legalEntityId: x.legal_entity_id,
      source: ACCOUNTING_SOURCE,
      event: x.event,
      sourceRef: x.source_ref,
      occurredOn: x.d,
      amounts: a!.amounts,
      thirdPartyRef: x.third_party_ref,
      description: `Vendas ${x.event} ${x.source_ref}`,
      idempotencyKey: `sales:${x.idempotency_key}`,
    })
    await scope.trx.rawQuery('release savepoint sales_accounting')
    const status = (res.event as any).status === 'POSTED' ? 'POSTED' : 'DRAFTED'
    await scope.trx.rawQuery(
      `update sales_accounting_events set status = ?, posting_event_id = ?, amounts = ?::jsonb, total = ?, error = null,
          attempts = attempts + 1, updated_at = now(), updated_by = ?, version = version + 1 where tenant_id = ? and id = ?`,
      [
        status,
        (res.event as any).id,
        JSON.stringify(a!.amounts),
        scaledText(a!.total, 2),
        scope.context.userId,
        t,
        id,
      ] as never[]
    )
    return status
  } catch (error) {
    await scope.trx.rawQuery('rollback to savepoint sales_accounting')
    const msg = failureReason(error, 'contabilização das vendas', {
      requestId: scope.context.requestId,
      tenantId: t,
      subjectId: id,
    }).message
    await scope.trx.rawQuery(
      `update sales_accounting_events set status = 'FAILED', error = ?, attempts = attempts + 1, updated_at = now(),
          updated_by = ?, version = version + 1 where tenant_id = ? and id = ?`,
      [String(msg).slice(0, 500), scope.context.userId, t, id] as never[]
    )
    return 'FAILED'
  }
}

/**
 * Regista o evento de um facto de vendas (idempotente pela chave: repetir não cria outro) e envia-o já. Chamado na
 * transacção do documento.
 */
export async function recordSalesEvent(
  scope: TenantScope,
  e: {
    documentType: DocType
    documentId: string
    legalEntityId: string
    ref: string
    occurredOn: string
    customerId: string
    /** Estorno do documento (11.7): o mesmo documento e montantes com o evento `<tipo>_REVERSAL`. */
    reversal?: boolean
  }
) {
  const t = scope.context.tenantId
  const cus = (
    await scope.trx.rawQuery(
      `select bp.code from customers c join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
        where c.tenant_id = ? and c.id = ?`,
      [t, e.customerId]
    )
  ).rows[0] as any
  const key = `${e.documentType.toLowerCase()}${e.reversal ? '-reversal' : ''}:${e.documentId}`
  const eventName = e.reversal ? `${e.documentType}_REVERSAL` : e.documentType
  const ins = await scope.trx.rawQuery(
    `insert into sales_accounting_events (tenant_id, legal_entity_id, document_type, document_id, event, source_ref, occurred_on,
        third_party_ref, idempotency_key, created_by, updated_by)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (tenant_id, idempotency_key) do nothing returning id`,
    [
      t,
      e.legalEntityId,
      e.documentType,
      e.documentId,
      eventName,
      e.ref.slice(0, 120),
      day(e.occurredOn),
      (cus?.code as string)?.slice(0, 80) ?? null,
      key,
      scope.context.userId,
      scope.context.userId,
    ] as never[]
  )
  const id = (ins.rows[0] as any)?.id as string | undefined
  if (id) await send(scope, id)
  return id ?? null
}

/** Eventos de um documento (para as fichas): estado, lançamento e erro. */
export async function salesAccountingOf(scope: TenantScope, documentIds: string[]) {
  if (!documentIds.length) return []
  const rows = (
    await scope.trx.rawQuery(
      `select e.*, je.number as entry_number, pe.entry_id from sales_accounting_events e
         left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
         left join journal_entries je on je.tenant_id = e.tenant_id and je.id = pe.entry_id
        where e.tenant_id = ? and e.document_id = any(?::uuid[]) order by e.created_at`,
      [scope.context.tenantId, documentIds] as never[]
    )
  ).rows as any[]
  return rows.map(view)
}

const view = (e: any) => ({
  id: e.id as string,
  version: Number(e.version),
  documentType: e.document_type as string,
  documentId: e.document_id as string,
  event: e.event as string,
  sourceRef: e.source_ref as string,
  occurredOn: day(e.occurred_on),
  total: e.total === null ? null : scaledText(dbScaled(e.total, 2), 2),
  amounts: (e.amounts as Record<string, string>) ?? null,
  status: e.status as string,
  error: (e.error as string) ?? null,
  attempts: Number(e.attempts),
  entry: e.entry_id
    ? { id: e.entry_id as string, number: (e.entry_number as string) ?? null }
    : null,
  legalEntityId: e.legal_entity_id as string,
})

/**
 * CONTRATO para o módulo Finanças (Prompt 11): liquidações confirmadas de clientes (recebimentos e reembolsos) de uma
 * entidade num período, com conta bancária, meio, referência e moeda — para a tesouraria e a conciliação bancária.
 */
export async function salesSettlements(
  scope: TenantScope,
  f: { legalEntityId: string; from: string; to: string }
) {
  const t = scope.context.tenantId
  const rows = (
    await scope.trx.rawQuery(
      `select 'RECEIPT' as kind, r.id, coalesce(r.number, i.number) as number, r.received_date::text as d, r.currency, r.amount,
              r.method, r.bank_account_id, r.reference, r.confirmed_at
         from sales_receipts r left join sales_invoices i on i.tenant_id = r.tenant_id and i.id = r.invoice_id
        where r.tenant_id = ? and r.legal_entity_id = ? and r.status = 'CONFIRMED' and r.received_date between ?::date and ?::date
       union all
       select 'REFUND' as kind, f.id, n.number, f.refund_date::text as d, f.currency, f.amount, f.method, f.bank_account_id,
              f.reference, f.confirmed_at
         from sales_refunds f join sales_notes n on n.tenant_id = f.tenant_id and n.id = f.note_id
        where f.tenant_id = ? and f.legal_entity_id = ? and f.status = 'CONFIRMED' and f.refund_date between ?::date and ?::date
       order by d, kind`,
      [t, f.legalEntityId, f.from, f.to, t, f.legalEntityId, f.from, f.to]
    )
  ).rows as any[]
  return rows.map((r) => ({
    kind: r.kind as 'RECEIPT' | 'REFUND',
    id: r.id as string,
    number: (r.number as string) ?? null,
    date: r.d as string,
    currency: String(r.currency).trim(),
    amount: scaledText(cents(r.amount), 2),
    direction: r.kind === 'RECEIPT' ? 'IN' : 'OUT',
    method: r.method as string,
    bankAccountId: (r.bank_account_id as string) ?? null,
    reference: (r.reference as string) ?? null,
    confirmedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
  }))
}

export class SalesIntegrationService {
  list(
    context: TenantContext,
    f: { status?: string; documentType?: string; q?: string; limit: number; offset: number }
  ) {
    return runInTenant(context, async (scope) => {
      const g = await scopesOf(scope)
      const where = ['e.tenant_id = ?']
      const params: unknown[] = [context.tenantId]
      if (!g.read.tenant && !g.manage.tenant) {
        const les = [...new Set([...g.read.legalEntityIds, ...g.manage.legalEntityIds])]
        if (!les.length)
          throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar a integração de vendas.')
        where.push(`e.legal_entity_id in (${les.map(() => '?').join(', ')})`)
        params.push(...les)
      }
      const baseWhere = [...where]
      const baseParams = [...params]
      if (f.status) (where.push('e.status = ?'), params.push(f.status))
      if (f.documentType) (where.push('e.document_type = ?'), params.push(f.documentType))
      if (f.q) {
        where.push('lower(e.source_ref) like ?')
        params.push(`%${f.q.toLowerCase().replace(/[\\%_]/g, (x) => `\\${x}`)}%`)
      }
      const from = `from sales_accounting_events e left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
        left join journal_entries je on je.tenant_id = e.tenant_id and je.id = pe.entry_id where ${where.join(' and ')}`
      const rows = (
        await scope.trx.rawQuery(
          `select e.*, je.number as entry_number, pe.entry_id ${from} order by e.created_at desc, e.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      const total = Number(
        (
          (await scope.trx.rawQuery(`select count(*)::int as n ${from}`, params as never[]))
            .rows[0] as any
        ).n
      )
      const counts = (
        await scope.trx.rawQuery(
          `select e.status, count(*)::int as n from sales_accounting_events e where ${baseWhere.join(' and ')} group by 1`,
          baseParams as never[]
        )
      ).rows as any[]
      return {
        items: rows.map((e) => ({
          ...view(e),
          canRetry: e.status === 'FAILED' && covers(g.manage, e.legal_entity_id),
        })),
        total,
        counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
      }
    })
  }

  forDocument(context: TenantContext, documentId: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(documentId)) throw ApiError.notFound()
      const g = await scopesOf(scope)
      return (await salesAccountingOf(scope, [documentId])).filter(
        (e) => covers(g.read, e.legalEntityId) || covers(g.manage, e.legalEntityId)
      )
    })
  }

  /** Repetir um evento falhado (depois de configurar a regra ou o câmbio). Idempotente. */
  retry(context: TenantContext, id: string, input: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const e = (
        await scope.trx.rawQuery(
          `select * from sales_accounting_events where tenant_id = ? and id = ? for update`,
          [context.tenantId, id]
        )
      ).rows[0] as any
      if (!e) throw ApiError.notFound()
      const g = await scopesOf(scope)
      if (!covers(g.read, e.legal_entity_id) && !covers(g.manage, e.legal_entity_id))
        throw ApiError.notFound()
      if (!covers(g.manage, e.legal_entity_id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não gere a integração de vendas desta entidade.')
      if (Number(input.expectedVersion) !== Number(e.version))
        throw ApiError.versionConflict(Number(e.version))
      if (e.status !== 'FAILED' && e.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'Só se repete um evento falhado ou pendente.')
      const status = await send(scope, id)
      await audit(scope, {
        action: 'sales_integration.retried',
        entityType: 'sales_accounting_event',
        entityId: id,
        metadata: { event: e.event, ref: e.source_ref, status },
      })
      return view(
        (
          await scope.trx.rawQuery(
            `select e.*, je.number as entry_number, pe.entry_id from sales_accounting_events e
               left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
               left join journal_entries je on je.tenant_id = e.tenant_id and je.id = pe.entry_id
              where e.tenant_id = ? and e.id = ?`,
            [context.tenantId, id]
          )
        ).rows[0]
      )
    })
  }

  /** Repetir todos os falhados das entidades que gere (até 100 por chamada). */
  retryFailed(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const g = await scopesOf(scope)
      if (!g.manage.tenant && !g.manage.legalEntityIds.size)
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não gere a integração de vendas.')
      const rows = (
        (
          await scope.trx.rawQuery(
            `select id, legal_entity_id from sales_accounting_events where tenant_id = ? and status in ('FAILED','PENDING')
              order by created_at limit 100`,
            [context.tenantId]
          )
        ).rows as any[]
      ).filter((r) => covers(g.manage, r.legal_entity_id))
      const out: Record<string, number> = {}
      for (const r of rows) {
        const s = (await send(scope, r.id)) ?? 'SKIPPED'
        out[s] = (out[s] ?? 0) + 1
      }
      await audit(scope, {
        action: 'sales_integration.retried_failed',
        entityType: 'sales_accounting_event',
        entityId: null,
        metadata: { attempted: rows.length, ...out },
      })
      return { attempted: rows.length, results: out }
    })
  }

  settlements(context: TenantContext, f: { legalEntityId: string; from: string; to: string }) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(f.legalEntityId)) throw ApiError.notFound()
      const exists = (
        await scope.trx.rawQuery(`select 1 from legal_entities where tenant_id = ? and id = ?`, [
          context.tenantId,
          f.legalEntityId,
        ])
      ).rows[0]
      if (!exists) throw ApiError.notFound()
      const g = await scopesOf(scope)
      if (!covers(g.read, f.legalEntityId) && !covers(g.manage, f.legalEntityId))
        throw ApiError.forbidden(
          'OUT_OF_SCOPE',
          'Não pode consultar a integração de vendas desta entidade.'
        )
      return salesSettlements(scope, f)
    })
  }
}
