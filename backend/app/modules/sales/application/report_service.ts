import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { toCsv, toXlsx, type ExportRow } from '#shared/export/tabular'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope } from '#modules/rbac/index'
import { dbScaled, scaledText } from '#modules/sales/domain/pricing'
import { agingBucket, daysOverdue } from '#modules/sales/domain/collections'
import {
  BUCKET_LABELS,
  daysBetween,
  REPORT_DEFS,
  REPORT_MAX_DAYS,
  REPORT_ROW_LIMIT,
  type ReportKind,
} from '#modules/sales/domain/reports'

/*
 * Relatórios de vendas (10.13): permissão `sales.reports.read` no âmbito da entidade legal. Lêem só documentos
 * finalizados (facturas emitidas/corrigidas, notas emitidas, recibos e reembolsos confirmados); nada é guardado nem
 * alterado. As exportações (CSV/Excel) ficam na auditoria, sem o conteúdo.
 */

export interface ReportFilter {
  kind: ReportKind
  from?: string
  to?: string
  legalEntityId?: string
}

const today = () => new Date().toISOString().slice(0, 10)
const money = (v: unknown) => scaledText(dbScaled(v ?? '0', 2), 2)
const rate = (v: unknown) => scaledText(dbScaled(v ?? '0', 4), 4)
const KIND_LABEL: Record<string, string> = {
  INVOICE: 'Factura',
  INVOICE_RECEIPT: 'Factura-recibo',
  CREDIT: 'Nota de crédito',
  DEBIT: 'Nota de débito',
  RECEIPT: 'Recibo',
  ADVANCE: 'Adiantamento',
  REFUND: 'Reembolso',
  TAX: 'Imposto',
  WITHHOLDING: 'Retenção',
}
const label = (k: unknown) => KIND_LABEL[String(k)] ?? String(k ?? '')

async function entities(scope: TenantScope, wanted?: string) {
  const g = await permissionScope(scope, 'sales.reports.read')
  if (!g.tenant && !g.legalEntityIds.size)
    throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar relatórios de vendas.')
  if (wanted) {
    if (!isUuid(wanted)) throw ApiError.notFound()
    const le = (
      await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ? and id = ?`, [
        scope.context.tenantId,
        wanted,
      ])
    ).rows[0]
    if (!le || (!g.tenant && !g.legalEntityIds.has(wanted))) throw ApiError.notFound()
    return [wanted]
  }
  return g.tenant ? null : [...g.legalEntityIds]
}

function period(f: ReportFilter) {
  const to = f.to ?? today()
  const from = f.from ?? `${to.slice(0, 7)}-01`
  if (from > to)
    throw ApiError.validation([
      { path: 'from', code: 'INVALID_PERIOD', message: 'O início não pode ser depois do fim.' },
    ])
  if (daysBetween(from, to) > REPORT_MAX_DAYS)
    throw ApiError.validation([
      {
        path: 'from',
        code: 'PERIOD_TOO_LONG',
        message: `O período não pode passar de ${REPORT_MAX_DAYS} dias.`,
      },
    ])
  return { from, to }
}

/** Filtro da entidade legal (`null` = todas as do tenant). */
function leWhere(col: string, les: string[] | null, params: unknown[]) {
  if (les === null) return ''
  if (!les.length) return ' and false'
  params.push(...les)
  return ` and ${col} in (${les.map(() => '?').join(', ')})`
}

async function rowsOf(
  scope: TenantScope,
  kind: ReportKind,
  les: string[] | null,
  from: string,
  to: string
): Promise<ExportRow[]> {
  const t = scope.context.tenantId
  const p: any[] = []
  const q = async (sql: string) => (await scope.trx.rawQuery(sql, p)).rows as any[]
  const lim = ` limit ${REPORT_ROW_LIMIT + 1}`
  switch (kind) {
    case 'sales': {
      p.push(t, from, to)
      const w = leWhere('i.legal_entity_id', les, p)
      return (
        await q(
          `select i.number, i.document_kind, i.invoice_date::text as d, le.code as le, bp.name as customer,
                  i.customer_snapshot->>'taxId' as tax_id, i.currency, i.net_total, i.tax_total, i.gross_total,
                  i.withholding_total, i.payable_total, round(i.gross_total * coalesce(i.exchange_rate, 1), 2) as fgross,
                  i.status, i.fiscal_status, s.mode
             from sales_invoices i
             join legal_entities le on le.tenant_id = i.tenant_id and le.id = i.legal_entity_id
             join customers c on c.tenant_id = i.tenant_id and c.id = i.customer_id
             join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
             left join fiscal_series s on s.tenant_id = i.tenant_id and s.id = i.series_id
            where i.tenant_id = ? and i.status in ('ISSUED', 'CORRECTED') and i.invoice_date between ? and ?${w}
            order by i.invoice_date, i.number${lim}`
        )
      ).map((r) => ({
        number: r.number,
        kind: label(r.document_kind),
        date: r.d,
        legalEntity: r.le,
        customer: r.customer,
        customerTaxId: r.tax_id,
        currency: String(r.currency).trim(),
        net: money(r.net_total),
        tax: money(r.tax_total),
        gross: money(r.gross_total),
        withholding: money(r.withholding_total),
        payable: money(r.payable_total),
        functionalGross: money(r.fgross),
        status: r.status === 'CORRECTED' ? 'Corrigida' : 'Emitida',
        fiscalStatus: r.fiscal_status,
        mode: r.mode === 'SIMULATION' || !r.mode ? 'Simulação' : r.mode,
      }))
    }
    case 'debts': {
      // Saldo actual das facturas emitidas até ao fim do período (antiguidade à data de fim).
      p.push(t, to)
      const w = leWhere('i.legal_entity_id', les, p)
      return (
        await q(
          `select i.number, i.invoice_date::text as d, i.due_date::text as dd, le.code as le, bp.name as customer, i.currency,
                  i.payable_total + i.debited_total as payable, i.paid_total + i.credited_total as settled,
                  i.payable_total + i.debited_total - i.credited_total - i.paid_total as open,
                  round((i.payable_total + i.debited_total - i.credited_total - i.paid_total) * coalesce(i.exchange_rate, 1), 2) as fopen
             from sales_invoices i
             join legal_entities le on le.tenant_id = i.tenant_id and le.id = i.legal_entity_id
             join customers c on c.tenant_id = i.tenant_id and c.id = i.customer_id
             join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
            where i.tenant_id = ? and i.status in ('ISSUED', 'CORRECTED') and i.invoice_date <= ?
              and i.paid_total + i.credited_total < i.payable_total + i.debited_total${w}
            order by i.due_date, i.number${lim}`
        )
      ).map((r) => {
        const due = r.dd ?? r.d
        return {
          number: r.number,
          date: r.d,
          dueDate: due,
          legalEntity: r.le,
          customer: r.customer,
          currency: String(r.currency).trim(),
          payable: money(r.payable),
          settled: money(r.settled),
          open: money(r.open),
          daysOverdue: String(daysOverdue(due, to)),
          bucket: BUCKET_LABELS[agingBucket(due, to)],
          functionalOpen: money(r.fopen),
        }
      })
    }
    case 'vat': {
      // Cada linha do resumo de impostos de cada documento, à moeda funcional pelo câmbio do documento; notas de
      // crédito a subtrair, notas de débito a somar.
      p.push(t, from, to)
      const wi = leWhere('i.legal_entity_id', les, p)
      p.push(t, from, to)
      const wn = leWhere('n.legal_entity_id', les, p)
      return (
        await q(
          `with items as (
             select i.legal_entity_id as le_id, i.id as doc, 1 as sign, coalesce(i.exchange_rate, 1) as fx, x
               from sales_invoices i cross join jsonb_array_elements(coalesce(i.tax_summary->'summary', '[]'::jsonb)) x
              where i.tenant_id = ? and i.status in ('ISSUED', 'CORRECTED') and i.invoice_date between ? and ?${wi}
             union all
             select n.legal_entity_id, n.id, case when n.kind = 'CREDIT' then -1 else 1 end, coalesce(n.exchange_rate, 1), x
               from sales_notes n cross join jsonb_array_elements(coalesce(n.tax_summary, '[]'::jsonb)) x
              where n.tenant_id = ? and n.status = 'ISSUED' and n.note_date between ? and ?${wn}
           )
           select le.code as le, le.functional_currency as cur, x->>'code' as code, coalesce(x->>'kind', 'TAX') as kind,
                  (x->>'rate')::numeric as rate, x->>'exemptionCode' as exemption, count(distinct doc) as docs,
                  sum(sign * round((x->>'base')::numeric * fx, 2)) as base,
                  sum(sign * round((x->>'amount')::numeric * fx, 2)) as amount
             from items join legal_entities le on le.id = items.le_id
            group by le.code, le.functional_currency, x->>'code', coalesce(x->>'kind', 'TAX'), (x->>'rate')::numeric, x->>'exemptionCode'
            order by le.code, kind, code, rate${lim}`
        )
      ).map((r) => ({
        legalEntity: r.le,
        code: r.code,
        kind: label(r.kind),
        rate: r.rate === null ? null : rate(r.rate),
        exemptionCode: r.exemption,
        documents: String(r.docs),
        base: money(r.base),
        amount: money(r.amount),
        currency: String(r.cur).trim(),
      }))
    }
    case 'notes': {
      p.push(t, from, to)
      const w = leWhere('n.legal_entity_id', les, p)
      return (
        await q(
          `select n.number, n.kind, n.note_date::text as d, i.number as inv, le.code as le, bp.name as customer, n.reason_code,
                  n.currency, n.net_total, n.tax_total, n.payable_total, n.applied_total, n.refunded_total, s.mode
             from sales_notes n
             join sales_invoices i on i.tenant_id = n.tenant_id and i.id = n.invoice_id
             join legal_entities le on le.tenant_id = n.tenant_id and le.id = n.legal_entity_id
             join customers c on c.tenant_id = n.tenant_id and c.id = n.customer_id
             join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
             left join fiscal_series s on s.tenant_id = n.tenant_id and s.id = n.series_id
            where n.tenant_id = ? and n.status = 'ISSUED' and n.note_date between ? and ?${w}
            order by n.note_date, n.number${lim}`
        )
      ).map((r) => ({
        number: r.number,
        kind: label(r.kind),
        date: r.d,
        invoice: r.inv,
        legalEntity: r.le,
        customer: r.customer,
        reasonCode: r.reason_code,
        currency: String(r.currency).trim(),
        net: money(r.net_total),
        tax: money(r.tax_total),
        payable: money(r.payable_total),
        applied: money(r.applied_total),
        refunded: money(r.refunded_total),
        mode: r.mode === 'SIMULATION' || !r.mode ? 'Simulação' : r.mode,
      }))
    }
    case 'receipts': {
      p.push(t, from, to)
      const wr = leWhere('r.legal_entity_id', les, p)
      p.push(t, from, to)
      const wf = leWhere('f.legal_entity_id', les, p)
      return (
        await q(
          `select * from (
             select r.number, case when r.purpose = 'INVOICE_RECEIPT' then 'INVOICE_RECEIPT' when r.advance_total > 0 and r.allocated_total = 0 then 'ADVANCE' else 'RECEIPT' end as kind,
                    r.received_date::text as d, le.code as le, bp.name as customer, r.method, r.reference, r.currency,
                    r.amount, r.allocated_total as allocated, r.advance_total as advance
               from sales_receipts r
               join legal_entities le on le.tenant_id = r.tenant_id and le.id = r.legal_entity_id
               join customers c on c.tenant_id = r.tenant_id and c.id = r.customer_id
               join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
              where r.tenant_id = ? and r.status = 'CONFIRMED' and r.received_date between ? and ?${wr}
             union all
             select n.number, 'REFUND', f.refund_date::text, le.code, bp.name, f.method, f.reference, f.currency,
                    -f.amount, 0, 0
               from sales_refunds f
               join sales_notes n on n.tenant_id = f.tenant_id and n.id = f.note_id
               join legal_entities le on le.tenant_id = f.tenant_id and le.id = f.legal_entity_id
               join customers c on c.tenant_id = f.tenant_id and c.id = f.customer_id
               join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
              where f.tenant_id = ? and f.status = 'CONFIRMED' and f.refund_date between ? and ?${wf}
           ) x order by d, number${lim}`
        )
      ).map((r) => ({
        number: r.number,
        kind: label(r.kind),
        date: r.d,
        legalEntity: r.le,
        customer: r.customer,
        method: r.method,
        reference: r.reference,
        currency: String(r.currency).trim(),
        amount: money(r.amount),
        allocated: money(r.allocated),
        advance: money(r.advance),
      }))
    }
    case 'fiscal': {
      p.push(t, from, to)
      const w = leWhere('s.legal_entity_id', les, p)
      return (
        await q(
          `select s.document_number, s.document_type, le.code as le, s.provider, s.environment, s.status, s.attempts,
                  s.result_code, s.result_message, s.in_contingency, s.created_at, s.decided_at
             from fiscal_submissions s
             join legal_entities le on le.tenant_id = s.tenant_id and le.id = s.legal_entity_id
            where s.tenant_id = ? and s.created_at::date between ? and ?${w}
            order by s.created_at, s.document_number${lim}`
        )
      ).map((r) => ({
        document: r.document_number,
        documentType: r.document_type,
        legalEntity: r.le,
        provider: r.provider,
        environment: r.environment,
        status: r.status,
        attempts: String(r.attempts),
        resultCode: r.result_code,
        resultMessage: r.result_message,
        contingency: r.in_contingency ? 'Sim' : 'Não',
        createdAt: new Date(r.created_at).toISOString(),
        decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
      }))
    }
  }
}

function totalsOf(kind: ReportKind, rows: ExportRow[]) {
  const keys = REPORT_DEFS[kind].sum
  if (!keys.length) return null
  // Só soma montantes na mesma moeda (o IVA e os montantes "funcionais" podem misturar entidades com moedas distintas).
  const out: Record<string, Record<string, string>> = {}
  for (const r of rows) {
    const cur = String(kind === 'vat' ? r.currency : 'funcional')
    out[cur] ??= {}
    for (const k of keys)
      out[cur][k] = scaledText(
        dbScaled(out[cur][k] ?? '0', 2) + dbScaled(String(r[k] ?? '0'), 2),
        2
      )
  }
  return out
}

async function compute(scope: TenantScope, f: ReportFilter) {
  const les = await entities(scope, f.legalEntityId)
  const { from, to } = period(f)
  const all = await rowsOf(scope, f.kind, les, from, to)
  const truncated = all.length > REPORT_ROW_LIMIT
  const rows = truncated ? all.slice(0, REPORT_ROW_LIMIT) : all
  const def = REPORT_DEFS[f.kind]
  return {
    kind: f.kind,
    title: def.title,
    from,
    to,
    legalEntityId: f.legalEntityId ?? null,
    columns: def.columns,
    rows,
    totals: totalsOf(f.kind, rows),
    truncated,
    generatedAt: new Date().toISOString(),
  }
}

export class SalesReportService {
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const les = await entities(scope)
      const p: any[] = [context.tenantId]
      const w = leWhere('id', les, p)
      const rows = (
        await scope.trx.rawQuery(
          `select id, code, legal_name, functional_currency from legal_entities where tenant_id = ?${w} order by code`,
          p
        )
      ).rows as any[]
      return {
        legalEntities: rows.map((r) => ({
          id: r.id as string,
          code: r.code as string,
          name: r.legal_name as string,
          functionalCurrency: String(r.functional_currency).trim(),
        })),
        kinds: Object.entries(REPORT_DEFS).map(([kind, d]) => ({
          kind,
          title: d.title,
          columns: d.columns,
        })),
        rowLimit: REPORT_ROW_LIMIT,
      }
    })
  }

  run(context: TenantContext, f: ReportFilter) {
    return runInTenant(context, (scope) => compute(scope, f))
  }

  /** Ficheiro CSV/Excel do relatório; a exportação fica na auditoria (filtros e linhas, nunca o conteúdo). */
  export(context: TenantContext, f: ReportFilter, format: 'csv' | 'xlsx') {
    return runInTenant(context, async (scope) => {
      const r = await compute(scope, f)
      await audit(scope, {
        action: 'sales.report.exported',
        entityType: 'sales_report',
        entityId: null,
        metadata: {
          kind: r.kind,
          format,
          from: r.from,
          to: r.to,
          legalEntityId: r.legalEntityId,
          rows: r.rows.length,
          truncated: r.truncated,
        },
      })
      return {
        buffer: format === 'csv' ? toCsv(r.columns, r.rows) : toXlsx(r.title, r.columns, r.rows),
        fileName: `vendas-${r.kind}-${r.from}-${r.to}.${format}`,
        contentType:
          format === 'csv'
            ? 'text/csv; charset=utf-8'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }
    })
  }
}
