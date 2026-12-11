import type { ExportColumn } from '#shared/export/tabular'
import type { AgingBucket } from '#modules/sales/domain/collections'

/*
 * Relatórios de vendas (10.13): calculados na hora a partir dos documentos (nunca guardados), no âmbito da entidade
 * legal. Montantes em texto decimal; o IVA é convertido à moeda funcional com o câmbio fixado em cada documento.
 */

export const REPORT_KINDS = ['sales', 'debts', 'vat', 'notes', 'receipts', 'fiscal'] as const
export type ReportKind = (typeof REPORT_KINDS)[number]
export const REPORT_FORMATS = ['json', 'csv', 'xlsx'] as const

/** Linhas máximas por relatório: acima disso o resultado diz que foi cortado (filtrar o período). */
export const REPORT_ROW_LIMIT = 5000
/** Período máximo de um relatório. */
export const REPORT_MAX_DAYS = 1096

const n = (key: string, label: string): ExportColumn => ({ key, label, type: 'number' })
const t = (key: string, label: string): ExportColumn => ({ key, label })

export const REPORT_DEFS: Record<
  ReportKind,
  { title: string; columns: ExportColumn[]; sum: string[] }
> = {
  sales: {
    title: 'Vendas (facturas emitidas)',
    columns: [
      t('number', 'Número'),
      t('kind', 'Tipo'),
      t('date', 'Data'),
      t('legalEntity', 'Entidade'),
      t('customer', 'Cliente'),
      t('customerTaxId', 'NIF do cliente'),
      t('currency', 'Moeda'),
      n('net', 'Líquido'),
      n('tax', 'Impostos'),
      n('gross', 'Total'),
      n('withholding', 'Retenção'),
      n('payable', 'A pagar'),
      n('functionalGross', 'Total (moeda funcional)'),
      t('status', 'Estado'),
      t('fiscalStatus', 'Estado fiscal'),
      t('mode', 'Série'),
    ],
    sum: ['functionalGross'],
  },
  debts: {
    title: 'Dívidas de clientes (saldo actual)',
    columns: [
      t('number', 'Factura'),
      t('date', 'Data'),
      t('dueDate', 'Vencimento'),
      t('legalEntity', 'Entidade'),
      t('customer', 'Cliente'),
      t('currency', 'Moeda'),
      n('payable', 'A pagar'),
      n('settled', 'Pago e creditado'),
      n('open', 'Em dívida'),
      n('daysOverdue', 'Dias de atraso'),
      t('bucket', 'Antiguidade'),
      n('functionalOpen', 'Em dívida (moeda funcional)'),
    ],
    sum: ['functionalOpen'],
  },
  vat: {
    title: 'Impostos por código (facturas menos notas)',
    columns: [
      t('legalEntity', 'Entidade'),
      t('code', 'Código'),
      t('kind', 'Natureza'),
      n('rate', 'Taxa %'),
      t('exemptionCode', 'Isenção'),
      n('documents', 'Documentos'),
      n('base', 'Base'),
      n('amount', 'Imposto'),
      t('currency', 'Moeda funcional'),
    ],
    sum: ['base', 'amount'],
  },
  notes: {
    title: 'Notas de crédito e débito emitidas',
    columns: [
      t('number', 'Número'),
      t('kind', 'Tipo'),
      t('date', 'Data'),
      t('invoice', 'Factura'),
      t('legalEntity', 'Entidade'),
      t('customer', 'Cliente'),
      t('reasonCode', 'Motivo'),
      t('currency', 'Moeda'),
      n('net', 'Líquido'),
      n('tax', 'Impostos'),
      n('payable', 'Total'),
      n('applied', 'Usado em facturas'),
      n('refunded', 'Reembolsado'),
      t('mode', 'Série'),
    ],
    sum: [],
  },
  receipts: {
    title: 'Recebimentos e reembolsos confirmados',
    columns: [
      t('number', 'Número'),
      t('kind', 'Tipo'),
      t('date', 'Data'),
      t('legalEntity', 'Entidade'),
      t('customer', 'Cliente'),
      t('method', 'Meio'),
      t('reference', 'Referência'),
      t('currency', 'Moeda'),
      n('amount', 'Montante'),
      n('allocated', 'Afectado a facturas'),
      n('advance', 'Adiantamento'),
    ],
    sum: [],
  },
  fiscal: {
    title: 'Comunicação fiscal (simulação)',
    columns: [
      t('document', 'Documento'),
      t('documentType', 'Tipo'),
      t('legalEntity', 'Entidade'),
      t('provider', 'Fornecedor'),
      t('environment', 'Ambiente'),
      t('status', 'Estado'),
      n('attempts', 'Tentativas'),
      t('resultCode', 'Código do resultado'),
      t('resultMessage', 'Mensagem'),
      t('contingency', 'Contingência'),
      t('createdAt', 'Criado'),
      t('decidedAt', 'Decidido'),
    ],
    sum: [],
  },
}

/** Rótulos dos escalões de antiguidade das cobranças (10.10). */
export const BUCKET_LABELS: Record<AgingBucket, string> = {
  CURRENT: 'Não vencido',
  D1_30: '1–30 dias',
  D31_60: '31–60 dias',
  D61_90: '61–90 dias',
  D90_PLUS: 'Mais de 90 dias',
}

export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}
