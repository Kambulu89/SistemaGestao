import { SimplePdf, textWidth } from '#shared/pdf/simple_pdf'
import type { PdfImage } from '#shared/pdf/images'

/*
 * Representação impressa dos documentos de venda (10.13): factura, factura-recibo, notas de crédito/débito e recibo.
 * Só o que ficou gravado no documento (fotografia do cliente, linhas, impostos e totais da emissão). Elementos fiscais
 * oficiais (assinatura/código da AGT, QR, menções do software certificado) NÃO são incluídos nem imitados: a
 * especificação oficial não foi verificada e a numeração está em simulação — o PDF di-lo em cada página.
 */

export interface DocumentPdfData {
  title: string // "Factura", "Nota de crédito", …
  number: string | null // null em rascunho
  draft: boolean
  simulation: boolean
  series: string | null
  issueDate: string
  dueDate: string | null
  issuer: {
    name: string
    tradeName: string | null
    taxId: string | null
    address: string[]
    contact: string | null
  }
  logo: PdfImage | null
  customer: { name: string; taxId: string | null; address: string[] }
  currency: string
  exchange: string | null // "1 USD = 900,0000 AOA" quando não é a moeda funcional
  reference: string | null // documento de origem
  reason: string | null
  terms: string | null
  lines: {
    description: string
    quantity: string
    unitPrice: string
    discount: string
    tax: string
    net: string
  }[]
  taxes: { label: string; base: string; amount: string }[]
  exemptions: string[]
  totals: { label: string; value: string; strong?: boolean }[]
  extra: string[] // pagamentos, afectações…
  documentHash: string | null
  generatedAt: string
}

/** Montante canónico ("1234.50") → "1 234,50". */
export function pdfMoney(v: string) {
  const neg = v.startsWith('-')
  const [int, frac = ''] = v.replace('-', '').split('.')
  return `${neg ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${frac.padEnd(2, '0').slice(0, 2)}`
}
/** Quantidade sem zeros à direita, vírgula decimal. */
export const pdfQty = (v: string) => v.replace(/\.?0+$/, '').replace('.', ',') || '0'
/** Data ISO → dd/mm/aaaa. */
export const pdfDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/** Parte um texto em linhas que cabem na largura. */
export function wrap(text: string, width: number, size: number, bold = false) {
  const out: string[] = []
  let cur = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word
    if (textWidth(next, size, bold) <= width) cur = next
    else {
      if (cur) out.push(cur)
      // palavra maior que a linha: corta
      let w = word
      while (textWidth(w, size, bold) > width && w.length > 1) {
        let k = w.length
        while (k > 1 && textWidth(w.slice(0, k), size, bold) > width) k--
        out.push(w.slice(0, k))
        w = w.slice(k)
      }
      cur = w
    }
  }
  if (cur) out.push(cur)
  return out.length ? out : ['']
}

const M = 40 // margem
const RIGHT = 555
const BOTTOM = 780

export function renderDocumentPdf(d: DocumentPdfData): Buffer {
  const pdf = new SimplePdf(`${d.title} ${d.number ?? 'rascunho'}`)
  let page = 1
  let y = 0
  const notice = d.draft
    ? 'RASCUNHO — sem número e sem validade: não foi emitido.'
    : d.simulation
      ? 'SIMULAÇÃO — documento sem validade fiscal; numeração de teste, não comunicado à AGT.'
      : null

  const footer = () => {
    pdf.line(M, 800, RIGHT, 800)
    const legal =
      d.simulation || d.draft
        ? 'Elementos fiscais oficiais (assinatura/código da AGT, QR, menções do software certificado) não incluídos: especificação oficial por verificar.'
        : 'Elementos fiscais oficiais conforme a especificação aplicável.'
    wrap(legal, RIGHT - M, 7).forEach((l, i) =>
      pdf.text(M, 810 + i * 9, l, { size: 7, gray: true })
    )
    pdf.text(RIGHT, 830, `${d.title} ${d.number ?? 'rascunho'} · página ${page}`, {
      size: 7,
      gray: true,
      align: 'right',
    })
  }
  const header = (first: boolean) => {
    y = M
    if (notice) {
      pdf.rect(M, y, RIGHT - M, 18, 0.85)
      pdf.text(M + 6, y + 12.5, notice, { size: 9, bold: true })
      y += 26
    }
    if (!first) {
      pdf.text(M, y + 10, `${d.title} ${d.number ?? 'rascunho'} (continuação)`, {
        size: 10,
        bold: true,
      })
      y += 24
      return
    }
    const top = y
    let lx = M
    if (d.logo) {
      const ratio = d.logo.width / d.logo.height
      const w = Math.min(140, ratio * 46)
      pdf.image(M, top, w, w / ratio, d.logo)
      lx = M + w + 12
    }
    pdf.text(lx, top + 12, d.issuer.name, { size: 11, bold: true })
    let iy = top + 25
    if (d.issuer.tradeName) (pdf.text(lx, iy, d.issuer.tradeName, { size: 8 }), (iy += 10))
    if (d.issuer.taxId) (pdf.text(lx, iy, `NIF ${d.issuer.taxId}`, { size: 8 }), (iy += 10))
    for (const a of d.issuer.address) (pdf.text(lx, iy, a, { size: 8, gray: true }), (iy += 10))
    if (d.issuer.contact) (pdf.text(lx, iy, d.issuer.contact, { size: 8, gray: true }), (iy += 10))
    pdf.text(RIGHT, top + 14, d.title, { size: 16, bold: true, align: 'right' })
    pdf.text(RIGHT, top + 32, d.number ?? 'Rascunho', { size: 12, bold: true, align: 'right' })
    let ry = top + 46
    if (d.series)
      (pdf.text(RIGHT, ry, `Série ${d.series}`, { size: 8, align: 'right' }), (ry += 11))
    pdf.text(RIGHT, ry, `Data ${pdfDate(d.issueDate)}`, { size: 8, align: 'right' })
    ry += 11
    if (d.dueDate)
      (pdf.text(RIGHT, ry, `Vencimento ${pdfDate(d.dueDate)}`, { size: 8, align: 'right' }),
        (ry += 11))
    y = Math.max(iy, ry) + 8
    // Cliente
    pdf.rect(
      M,
      y,
      RIGHT - M,
      14 + 10 * (1 + d.customer.address.length + (d.customer.taxId ? 1 : 0)),
      0.96
    )
    pdf.text(M + 6, y + 11, 'Cliente', { size: 7, gray: true })
    let cy = y + 23
    pdf.text(M + 6, cy, d.customer.name, { size: 10, bold: true })
    cy += 10
    if (d.customer.taxId) (pdf.text(M + 6, cy, `NIF ${d.customer.taxId}`, { size: 8 }), (cy += 10))
    for (const a of d.customer.address) (pdf.text(M + 6, cy, a, { size: 8 }), (cy += 10))
    y = cy + 8
    const meta = [
      `Moeda ${d.currency}${d.exchange ? ` · ${d.exchange}` : ''}`,
      d.reference ? `Referência: ${d.reference}` : null,
      d.reason ? `Motivo: ${d.reason}` : null,
      d.terms,
    ].filter(Boolean) as string[]
    for (const m of meta)
      for (const l of wrap(m, RIGHT - M, 8)) (pdf.text(M, y + 8, l, { size: 8 }), (y += 11))
    y += 6
  }
  const ensure = (h: number) => {
    if (y + h <= BOTTOM) return
    footer()
    pdf.addPage()
    page++
    header(false)
    tableHead()
  }
  // Colunas: descrição | qtd | preço | desc. | imposto | líquido
  const cols = { desc: M + 4, qty: 330, price: 395, disc: 440, tax: 495, net: RIGHT - 4 }
  const tableHead = () => {
    pdf.rect(M, y, RIGHT - M, 16)
    pdf.text(cols.desc, y + 11, 'Descrição', { size: 8, bold: true })
    pdf.text(cols.qty, y + 11, 'Qtd.', { size: 8, bold: true, align: 'right' })
    pdf.text(cols.price, y + 11, 'Preço', { size: 8, bold: true, align: 'right' })
    pdf.text(cols.disc, y + 11, 'Desc.', { size: 8, bold: true, align: 'right' })
    pdf.text(cols.tax, y + 11, 'Imposto', { size: 8, bold: true, align: 'right' })
    pdf.text(cols.net, y + 11, 'Líquido', { size: 8, bold: true, align: 'right' })
    y += 20
  }

  header(true)
  if (d.lines.length) {
    tableHead()
    for (const l of d.lines) {
      const desc = wrap(l.description, 270, 8)
      ensure(desc.length * 10 + 4)
      desc.forEach((t, i) => pdf.text(cols.desc, y + 8 + i * 10, t, { size: 8 }))
      pdf.text(cols.qty, y + 8, l.quantity, { size: 8, align: 'right' })
      pdf.text(cols.price, y + 8, l.unitPrice, { size: 8, align: 'right' })
      pdf.text(cols.disc, y + 8, l.discount, { size: 8, align: 'right' })
      pdf.text(cols.tax, y + 8, l.tax, { size: 8, align: 'right' })
      pdf.text(cols.net, y + 8, l.net, { size: 8, align: 'right' })
      y += desc.length * 10 + 4
      pdf.line(M, y, RIGHT, y, 0.2)
    }
    y += 8
  }
  if (d.taxes.length) {
    ensure(24 + d.taxes.length * 11)
    pdf.text(M, y + 8, 'Resumo dos impostos', { size: 9, bold: true })
    pdf.text(330, y + 8, 'Base', { size: 8, bold: true, align: 'right' })
    pdf.text(420, y + 8, 'Imposto', { size: 8, bold: true, align: 'right' })
    y += 14
    for (const t of d.taxes) {
      pdf.text(M, y + 8, t.label, { size: 8 })
      pdf.text(330, y + 8, t.base, { size: 8, align: 'right' })
      pdf.text(420, y + 8, t.amount, { size: 8, align: 'right' })
      y += 11
    }
    y += 6
  }
  for (const e of d.exemptions)
    for (const l of wrap(e, RIGHT - M, 8))
      (ensure(11), pdf.text(M, y + 8, l, { size: 8 }), (y += 11))
  ensure(14 * d.totals.length + 10)
  y += 4
  for (const t of d.totals) {
    pdf.text(430, y + 9, t.label, { size: t.strong ? 10 : 9, bold: !!t.strong, align: 'right' })
    pdf.text(RIGHT, y + 9, t.value, { size: t.strong ? 10 : 9, bold: !!t.strong, align: 'right' })
    y += 14
  }
  y += 6
  for (const e of d.extra)
    for (const l of wrap(e, RIGHT - M, 8))
      (ensure(11), pdf.text(M, y + 8, l, { size: 8 }), (y += 11))
  ensure(30)
  if (d.documentHash)
    (pdf.text(
      M,
      y + 12,
      `Impressão digital interna (não é a assinatura fiscal): ${d.documentHash}`,
      { size: 6.5, gray: true }
    ),
      (y += 12))
  pdf.text(M, y + 12, `Gerado em ${d.generatedAt}`, { size: 6.5, gray: true })
  footer()
  return pdf.toBuffer()
}
