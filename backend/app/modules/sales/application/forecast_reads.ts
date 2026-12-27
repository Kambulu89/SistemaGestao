import type { TenantScope } from '#modules/tenancy/index'
import { parseScaled, scaledText } from '#modules/sales/domain/pricing'
import {
  effectiveVersion,
  period,
  withinContract,
  type Frequency,
} from '#modules/sales/domain/recurring'

/*
 * Leituras das Vendas para a previsão de tesouraria das Finanças (11.10a, D-089). Só leitura; valores em cêntimos
 * (texto) na moeda do documento.
 *
 * - Promessas de pagamento válidas (não canceladas, com data ≥ data de referência): para levar os títulos vencidos
 *   dessas facturas para a data prometida.
 * - Encomendas confirmadas por facturar: só a parte ainda por facturar (quantidade − facturada − fechada) de cada
 *   linha, com imposto; data = data pedida (ou da encomenda) + prazo do cliente.
 * - Facturação recorrente activa: os períodos ainda não gerados até ao horizonte, pela versão aprovada em vigor;
 *   valor líquido (quantidade × preço fixo da versão), sem imposto, que só se calcula na emissão. Contratos com linhas
 *   sem preço fixo (preço pelo motor de preços) não se estimam: vêm à parte, com o motivo.
 */

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
const c2 = (v: unknown) => parseScaled(String(v ?? '0'), 2) ?? 0n
const q6 = (v: unknown) => parseScaled(String(v ?? '0'), 6) ?? 0n
const p4 = (v: unknown) => parseScaled(String(v ?? '0'), 4) ?? 0n
const div = (n: bigint, d: bigint) => {
  if (d === 0n) return 0n
  const q = n / d
  const r = n % d
  return 2n * (r < 0n ? -r : r) >= d ? q + (n < 0n ? -1n : 1n) : q
}

export interface SalesForecastPromise {
  invoiceIds: string[]
  promisedDate: string
}
export interface SalesForecastItem {
  kind: 'SALES_ORDER' | 'RECURRING'
  sourceId: string
  ref: string
  party: string
  currency: string
  /** Cêntimos (texto) na moeda do documento. */
  amount: string
  date: string
  netOfTax: boolean
}

/** Promessas válidas à data de referência, por factura. */
export async function salesForecastPromises(
  scope: TenantScope,
  legalEntityId: string,
  asOf: string
): Promise<SalesForecastPromise[]> {
  return (
    (
      await scope.trx.rawQuery(
        `select invoice_ids, promised_date::text as d from collection_promises
          where tenant_id = ? and legal_entity_id = ? and not cancelled and promised_date >= ?::date
          order by promised_date`,
        [scope.context.tenantId, legalEntityId, asOf]
      )
    ).rows as any[]
  ).map((r) => ({ invoiceIds: (r.invoice_ids as string[]) ?? [], promisedDate: r.d }))
}

/** Encomendas confirmadas e recorrência ainda por facturar, até `until` (inclusive). */
export async function salesForecastItems(
  scope: TenantScope,
  legalEntityId: string,
  asOf: string,
  until: string
) {
  const t = scope.context.tenantId
  const items: SalesForecastItem[] = []
  const unpriced: { sourceId: string; ref: string; party: string; reason: string }[] = []

  const orders = (
    await scope.trx.rawQuery(
      `select o.id, o.number, o.currency, coalesce(o.requested_date, o.order_date)::text as d, o.payment_terms_days,
              bp.name as party, l.quantity, l.invoiced_qty, l.closed_qty, l.gross_amount
         from sales_orders o
         join sales_order_lines l on l.tenant_id = o.tenant_id and l.order_id = o.id
         join customers c on c.tenant_id = o.tenant_id and c.id = o.customer_id
         join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
        where o.tenant_id = ? and o.legal_entity_id = ? and o.status = 'CONFIRMED'
          and o.approval_status in ('NOT_REQUIRED','APPROVED') and o.invoicing_status <> 'FULL'`,
      [t, legalEntityId]
    )
  ).rows as any[]
  const byOrder = new Map<string, { row: any; amount: bigint }>()
  for (const r of orders) {
    const qty = q6(r.quantity)
    const open = qty - q6(r.invoiced_qty) - q6(r.closed_qty)
    if (open <= 0n || qty <= 0n) continue
    const share = div(c2(r.gross_amount) * open, qty)
    const acc = byOrder.get(r.id) ?? { row: r, amount: 0n }
    acc.amount += share
    byOrder.set(r.id, acc)
  }
  for (const { row, amount } of byOrder.values()) {
    if (amount <= 0n) continue
    items.push({
      kind: 'SALES_ORDER',
      sourceId: row.id,
      ref: row.number ?? '',
      party: row.party,
      currency: String(row.currency).trim(),
      amount: scaledText(amount, 2),
      date: addDays(row.d, Number(row.payment_terms_days ?? 0)),
      netOfTax: false,
    })
  }

  const contracts = (
    await scope.trx.rawQuery(
      `select k.id, k.reference, k.currency, k.frequency, k.billing_timing, k.start_date::text as s,
              k.end_date::text as e, k.payment_terms_days, k.periods_generated, bp.name as party
         from sales_recurring_contracts k
         join customers c on c.tenant_id = k.tenant_id and c.id = k.customer_id
         join business_partners bp on bp.tenant_id = c.tenant_id and bp.id = c.partner_id
        where k.tenant_id = ? and k.legal_entity_id = ? and k.status = 'ACTIVE'`,
      [t, legalEntityId]
    )
  ).rows as any[]
  if (contracts.length) {
    const versions = (
      await scope.trx.rawQuery(
        `select v.id, v.contract_id, v.valid_from::text as vf, v.status, l.quantity, l.unit_price
           from sales_recurring_versions v
           left join sales_recurring_version_lines l on l.tenant_id = v.tenant_id and l.version_id = v.id
          where v.tenant_id = ? and v.contract_id = any(?::uuid[])`,
        [t, contracts.map((k) => k.id)]
      )
    ).rows as any[]
    for (const k of contracts) {
      const mine = new Map<string, { validFrom: string; status: string; lines: any[] }>()
      for (const v of versions.filter((x) => x.contract_id === k.id)) {
        const cur = mine.get(v.id) ?? { validFrom: v.vf, status: v.status, lines: [] as any[] }
        if (v.quantity !== null) cur.lines.push(v)
        mine.set(v.id, cur)
      }
      for (let i = Number(k.periods_generated); i < Number(k.periods_generated) + 120; i++) {
        const p = period(k.s, k.frequency as Frequency, i, k.billing_timing)
        if (!withinContract(p, k.e ?? null) || p.invoiceDate > until) break
        const v = effectiveVersion([...mine.values()], p.periodStart)
        if (!v) continue
        if (v.lines.some((l: any) => l.unit_price === null)) {
          unpriced.push({
            sourceId: k.id,
            ref: k.reference,
            party: k.party,
            reason: 'Linhas com preço pelo motor de preços: o valor só se conhece na emissão.',
          })
          break
        }
        // quantidade (6 casas) × preço (4 casas) → cêntimos
        const net = v.lines.reduce(
          (s: bigint, l: any) => s + div(q6(l.quantity) * p4(l.unit_price), 10n ** 8n),
          0n
        )
        if (net <= 0n) continue
        const due = addDays(p.invoiceDate, Number(k.payment_terms_days ?? 0))
        items.push({
          kind: 'RECURRING',
          sourceId: k.id,
          ref: `${k.reference} · ${p.periodStart}`,
          party: k.party,
          currency: String(k.currency).trim(),
          amount: scaledText(net, 2),
          date: due < asOf ? asOf : due,
          netOfTax: true,
        })
      }
    }
  }
  return { items, unpriced }
}
