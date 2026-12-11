import { ApiError } from '#shared/http/api_error'
import { decodeImage } from '#shared/pdf/images'
import type { TenantScope } from '#modules/tenancy/index'
import { companyLogo } from '#modules/settings/index'
import {
  pdfDate,
  pdfMoney,
  pdfQty,
  renderDocumentPdf,
  type DocumentPdfData,
} from '#modules/sales/domain/document_pdf'
import type { InvoiceView } from '#modules/sales/application/invoice_service'
import type { NoteView } from '#modules/sales/application/note_service'
import type { ReceiptView } from '#modules/sales/application/receipt_service'

/*
 * Dados impressos dos documentos de venda (10.13). Só documentos finalizados (factura emitida/corrigida, nota emitida,
 * recibo confirmado): um rascunho não é um documento e não se imprime como tal. O emitente vem da entidade legal; o
 * cliente vem da fotografia gravada na emissão (nunca dos dados actuais) — o recibo, que não fotografa o cliente, usa os
 * dados fiscais do terceiro à data da impressão e di-lo.
 */

export interface PdfFile {
  buffer: Buffer
  fileName: string
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(', ')

async function issuer(scope: TenantScope, legalEntityId: string) {
  const le = (
    await scope.trx.rawQuery(
      `select legal_name, trade_name, tax_id, address_line, neighbourhood, commune, municipality, province, postal_code,
              email, phone, functional_currency from legal_entities where tenant_id = ? and id = ?`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows[0] as any
  if (!le) throw ApiError.notFound()
  const logo = await companyLogo(scope)
  return {
    issuer: {
      name: le.legal_name as string,
      tradeName:
        le.trade_name && le.trade_name !== le.legal_name ? (le.trade_name as string) : null,
      taxId: (le.tax_id as string) ?? null,
      address: [
        join(le.address_line, le.neighbourhood),
        join(le.commune, le.municipality, le.province, le.postal_code),
      ].filter(Boolean),
      contact: join(le.phone, le.email) || null,
    },
    logo: logo ? decodeImage(logo.content) : null,
    functional: String(le.functional_currency).trim(),
  }
}

function customerOf(snapshot: Record<string, any> | null, fallbackName: string) {
  const a = (snapshot?.billingAddress ?? null) as Record<string, string | null> | null
  return {
    name: (snapshot?.name as string) ?? fallbackName,
    taxId: (snapshot?.taxId as string) ?? null,
    address: a
      ? [
          a.addressLine,
          join(a.city, a.municipality, a.province, a.postalCode, a.countryCode),
        ].filter((x): x is string => !!x)
      : [],
  }
}

/** Resumo de impostos do documento e textos das isenções aplicadas (código + descrição + fonte legal confirmada). */
async function taxBlocks(scope: TenantScope, summary: any[]) {
  const taxes = summary.map((t) => ({
    label: `${t.code}${t.rate !== null && t.rate !== undefined ? ` ${pdfQty(String(t.rate))}%` : ''}${
      t.kind && t.kind !== 'TAX' ? ` (${t.kind === 'WITHHOLDING' ? 'retenção' : t.kind})` : ''
    }${t.exemptionCode ? ` — isento ${t.exemptionCode}` : ''}`,
    base: pdfMoney(String(t.base)),
    amount: pdfMoney(String(t.amount)),
  }))
  const codes = [...new Set(summary.map((t) => t.exemptionCode).filter(Boolean))] as string[]
  const exemptions = codes.length
    ? (
        (
          await scope.trx.rawQuery(
            `select distinct on (code) code, description, legal_source from tax_exemptions
              where tenant_id = ? and code = any(?) order by code, confirmed_at desc nulls last`,
            [scope.context.tenantId, codes]
          )
        ).rows as any[]
      ).map(
        (e) => `Isenção ${e.code}: ${e.description}${e.legal_source ? ` (${e.legal_source})` : ''}`
      )
    : []
  return { taxes, exemptions }
}

const exchangeText = (currency: string, functional: string | null, rate: string | null) =>
  functional && currency !== functional && rate
    ? `Câmbio 1 ${currency} = ${pdfQty(rate)} ${functional}`
    : null
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
const fileOf = (number: string) => `${number.replace(/[^A-Za-z0-9_-]+/g, '_')}.pdf`

const LINE_TAX = (taxes: any[]) =>
  taxes
    .filter((t) => (t.kind ?? 'TAX') === 'TAX')
    .map((t) => (t.exemptionCode ? `${t.code} isento` : `${t.code} ${pdfQty(String(t.rate))}%`))
    .join(' + ') || '—'

export async function invoicePdf(scope: TenantScope, v: InvoiceView): Promise<PdfFile> {
  if (v.status !== 'ISSUED' && v.status !== 'CORRECTED')
    throw ApiError.conflict('NOT_ISSUED', 'Só uma factura emitida tem documento para imprimir.')
  const e = await issuer(scope, v.legalEntity.id)
  const summary = ((v.taxSummary as any)?.summary ?? []) as any[]
  const { taxes, exemptions } = await taxBlocks(scope, summary)
  const fr = v.documentKind === 'INVOICE_RECEIPT'
  const totals: DocumentPdfData['totals'] = [
    { label: 'Total líquido', value: pdfMoney(v.netTotal) },
    { label: 'Impostos', value: pdfMoney(v.taxTotal) },
    { label: 'Total', value: pdfMoney(v.grossTotal) },
  ]
  if (v.withholdingTotal !== '0.00')
    totals.push({ label: 'Retenção na fonte', value: `-${pdfMoney(v.withholdingTotal)}` })
  totals.push({
    label: `${fr ? 'Pago' : 'A pagar'} (${v.currency})`,
    value: pdfMoney(v.payableTotal),
    strong: true,
  })
  const data: DocumentPdfData = {
    title: fr ? 'Factura-recibo' : 'Factura',
    number: v.number,
    draft: false,
    simulation: v.simulation,
    series: v.series
      ? `${v.series.code}${v.series.fiscalCode ? ` (${v.series.fiscalCode})` : ''}`
      : null,
    issueDate: v.invoiceDate,
    dueDate: fr ? null : v.dueDate,
    ...e,
    customer: customerOf(v.customerSnapshot as any, v.customer.name),
    currency: v.currency,
    exchange: exchangeText(v.currency, v.functionalCurrency, v.exchangeRate),
    reference:
      [
        v.order ? `encomenda ${v.order.number}` : null,
        v.customerReference ? `ref. do cliente ${v.customerReference}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    reason: null,
    terms: fr ? null : `Condições: ${v.paymentTermsDays} dias`,
    lines: v.lines.map((l) => ({
      description: `${l.product.sku} ${l.description}`,
      quantity: `${pdfQty(l.quantity)} ${l.uom}`,
      unitPrice: pdfMoney(l.netUnitPrice ?? l.basePrice ?? '0'),
      discount: l.discountPct && Number(l.discountPct) ? `${pdfQty(l.discountPct)}%` : '—',
      tax: LINE_TAX(l.taxes),
      net: pdfMoney(l.netAmount),
    })),
    taxes,
    exemptions,
    totals,
    extra: v.notes ? [`Observações: ${v.notes}`] : [],
    documentHash: v.documentHash,
    generatedAt: stamp(),
  }
  return { buffer: renderDocumentPdf(data), fileName: fileOf(v.number ?? v.id) }
}

export async function notePdf(scope: TenantScope, v: NoteView): Promise<PdfFile> {
  if (v.status !== 'ISSUED')
    throw ApiError.conflict('NOT_ISSUED', 'Só uma nota emitida tem documento para imprimir.')
  const e = await issuer(scope, v.legalEntity.id)
  const { taxes, exemptions } = await taxBlocks(scope, v.taxSummary)
  const credit = v.kind === 'CREDIT'
  const totals: DocumentPdfData['totals'] = [
    { label: 'Total líquido', value: pdfMoney(v.netTotal) },
    { label: 'Impostos', value: pdfMoney(v.taxTotal) },
    { label: 'Total', value: pdfMoney(v.grossTotal) },
  ]
  if (v.withholdingTotal !== '0.00')
    totals.push({ label: 'Retenção na fonte', value: `-${pdfMoney(v.withholdingTotal)}` })
  totals.push({
    label: `${credit ? 'A creditar' : 'A debitar'} (${v.currency})`,
    value: pdfMoney(v.payableTotal),
    strong: true,
  })
  const data: DocumentPdfData = {
    title: credit ? 'Nota de crédito' : 'Nota de débito',
    number: v.number,
    draft: false,
    simulation: v.simulation,
    series: v.series?.code ?? null,
    issueDate: v.noteDate,
    dueDate: null,
    ...e,
    customer: customerOf(v.customerSnapshot as any, v.customer.name),
    currency: v.currency,
    exchange: exchangeText(v.currency, e.functional, v.exchangeRate),
    reference: `factura ${v.invoice.number} de ${pdfDate(v.invoice.date)}`,
    reason: `${v.reasonCode} — ${v.reason}`,
    terms: null,
    lines: v.lines.map((l) => ({
      description: `${l.sku} ${l.description} (linha ${l.invoiceLineNo} da factura)`,
      quantity: l.quantity === null ? '—' : `${pdfQty(l.quantity)} ${l.uom}`,
      unitPrice: '—',
      discount: '—',
      tax: LINE_TAX(l.taxes),
      net: pdfMoney(l.netAmount),
    })),
    taxes,
    exemptions,
    totals,
    extra: [],
    documentHash: v.documentHash,
    generatedAt: stamp(),
  }
  return { buffer: renderDocumentPdf(data), fileName: fileOf(v.number ?? v.id) }
}

const METHOD: Record<string, string> = {
  CASH: 'numerário',
  TRANSFER: 'transferência bancária',
  CARD: 'cartão',
  CHEQUE: 'cheque',
  OTHER: 'outro',
}

export async function receiptPdf(scope: TenantScope, v: ReceiptView): Promise<PdfFile> {
  if (v.status !== 'CONFIRMED' || !v.number)
    throw ApiError.conflict('NOT_ISSUED', 'Só um recibo confirmado tem documento para imprimir.')
  const t = scope.context.tenantId
  const r = (
    await scope.trx.rawQuery(
      `select s.code, s.fiscal_code, s.mode, bp.tax_id from sales_receipts r
         join customers c on c.tenant_id = r.tenant_id and c.id = r.customer_id
         join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
         left join fiscal_series s on s.tenant_id = r.tenant_id and s.id = r.series_id
        where r.tenant_id = ? and r.id = ?`,
      [t, v.id]
    )
  ).rows[0] as any
  const e = await issuer(scope, v.legalEntity.id)
  const lines = v.allocations.map((a) => ({
    description: `Liquidação da factura ${a.number}`,
    quantity: '—',
    unitPrice: '—',
    discount: '—',
    tax: '—',
    net: pdfMoney(a.amount),
  }))
  if (v.advanceTotal !== '0.00')
    lines.push({
      description: 'Adiantamento por conta de fornecimentos futuros',
      quantity: '—',
      unitPrice: '—',
      discount: '—',
      tax: '—',
      net: pdfMoney(v.advanceTotal),
    })
  const data: DocumentPdfData = {
    title: v.purpose === 'INVOICE_RECEIPT' ? 'Recibo (factura-recibo)' : 'Recibo',
    number: v.number,
    draft: false,
    simulation: r?.mode ? r.mode === 'SIMULATION' : true,
    series: r?.code ? `${r.code}${r.fiscal_code ? ` (${r.fiscal_code})` : ''}` : null,
    issueDate: v.receivedDate,
    dueDate: null,
    ...e,
    customer: {
      name: v.customer.name,
      taxId: (r?.tax_id as string) ?? null,
      address: ['Dados do cliente à data da impressão (o recibo não fotografa o cliente).'],
    },
    currency: v.currency,
    exchange: null,
    reference: v.invoice ? `factura-recibo ${v.invoice.number ?? ''}`.trim() : null,
    reason: null,
    terms: `Meio de pagamento: ${METHOD[v.method] ?? v.method}${v.reference ? ` · referência ${v.reference}` : ''}${
      v.bankAccount ? ` · conta ${v.bankAccount.label}` : ''
    }`,
    lines,
    taxes: [],
    exemptions: [],
    totals: [{ label: `Recebido (${v.currency})`, value: pdfMoney(v.amount), strong: true }],
    extra: [
      ...(v.confirmedAt
        ? [`Recebimento confirmado em ${pdfDate(v.confirmedAt.slice(0, 10))}.`]
        : []),
      ...(v.notes ? [`Observações: ${v.notes}`] : []),
    ],
    documentHash: null,
    generatedAt: stamp(),
  }
  return { buffer: renderDocumentPdf(data), fileName: fileOf(v.number) }
}
