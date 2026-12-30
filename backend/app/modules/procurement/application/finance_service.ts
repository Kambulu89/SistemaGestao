import { failureReason } from '#shared/failure_reason'
import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { assertDirectSettlement } from '#shared/settlement_guard'
import { budgetGate } from '#shared/budget_gate'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { costCenterFacts, legalEntityFacts } from '#modules/organization/index'
import { rateOn } from '#modules/settings/index'
import { postAccountingEvent } from '#modules/accounting/index'
import {
  money,
  parseScaled,
  scaledText,
  toFunctional,
} from '#modules/procurement/domain/requisitions'
import {
  ACCOUNTING_SOURCE,
  type ACCOUNTING_STATUSES,
  type AccountingLine,
  budgetState,
  documentAmounts,
  normalizePayment,
  orderCommitment,
  orderValueFor,
  PAYABLE_STATUSES,
  payableStatus,
  paymentAmounts,
  requisitionCommitment,
} from '#modules/procurement/domain/finance'

/*
 * Compras ↔ orçamento, obrigações a pagar e contabilidade (9.10).
 *
 *  - Compromissos: `syncCommitments` recalcula o valor em aberto de requisições e ordens e grava só a diferença no
 *    livro (só acréscimo); com controlo BLOCK, um aumento que passe a verba do centro de custo/ano é recusado
 *    (`BUDGET_EXCEEDED`). O realizado entra na validação de facturas e notas de crédito.
 *  - Obrigação a pagar: uma por factura validada (índice único), abatida pelas notas de crédito; pagamentos com
 *    `procurement.payables.pay` (tesouraria) — enquanto não houver módulo de Finanças/Tesouraria (Prompt 11), ficam
 *    aqui e publicam-se pelo contrato `procurementPayables`.
 *  - Contabilidade: um evento por factura, nota de crédito e pagamento (origem `PROCUREMENT`), enviado ao motor num
 *    savepoint; sem regra ou com erro fica FALHADO e repete-se (`retry`) sem bloquear o documento.
 */

const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const q6 = (v: unknown) => parseScaled(String(v ?? '0'), 6) ?? 0n
const c2 = (v: unknown) => {
  const s = String(v ?? '0')
  const neg = s.startsWith('-')
  const x = parseScaled(neg ? s.slice(1) : s, 2) ?? 0n
  return neg ? -x : x
}
const r10 = (v: unknown) =>
  v === null || v === undefined ? 10n ** 10n : (parseScaled(String(v), 10) ?? 10n ** 10n)
const today = () => new Date().toISOString().slice(0, 10)
const isoDate = (v: unknown) => {
  if (!v) return null
  if (typeof v === 'string') return v.slice(0, 10)
  const d = v as Date
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const yearOf = (v: unknown) => Number((isoDate(v) ?? today()).slice(0, 4))
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const anyLe = (...ss: PermissionScope[]) =>
  ss.some((s) => s.tenant) ? 'ALL' : [...new Set(ss.flatMap((s) => [...s.legalEntityIds]))]

/* ------------------------------------------------------------------ compromissos */

interface Target {
  le: string
  cc: string | null
  year: number
  /** Data do documento (AAAA-MM-DD), gravada em cada movimento novo do livro (11.9b, D-087). */
  date: string
  ref: string | null
  amount: bigint
  skip?: boolean
}

async function requisitionTarget(scope: TenantScope, id: string): Promise<Target> {
  const t = scope.context.tenantId
  const r = (
    await scope.trx.rawQuery(
      `select legal_entity_id, cost_center_id, status, exchange_rate, number, coalesce(approved_at, created_at) as at
         from purchase_requisitions where tenant_id = ? and id = ?`,
      [t, id]
    )
  ).rows[0] as any
  const lines = (
    await scope.trx.rawQuery(
      `select net_amount, quantity, ordered_quantity, closed_quantity from purchase_requisition_lines
        where tenant_id = ? and requisition_id = ?`,
      [t, id]
    )
  ).rows as any[]
  return {
    le: r.legal_entity_id,
    cc: r.cost_center_id ?? null,
    year: yearOf(r.at),
    date: isoDate(r.at) ?? today(),
    ref: r.number ?? null,
    amount: requisitionCommitment(
      ['APPROVED', 'PARTIALLY_ORDERED'].includes(r.status),
      r10(r.exchange_rate),
      lines.map((l) => ({
        net: c2(l.net_amount),
        quantity: q6(l.quantity),
        ordered: q6(l.ordered_quantity),
        closed: q6(l.closed_quantity),
      }))
    ),
  }
}

async function orderTarget(scope: TenantScope, id: string): Promise<Target> {
  const t = scope.context.tenantId
  const o = (
    await scope.trx.rawQuery(
      `select legal_entity_id, cost_center_id, approval_status, issued_revision, revision, exchange_rate, number, order_date
         from purchase_orders where tenant_id = ? and id = ?`,
      [t, id]
    )
  ).rows[0] as any
  const lines = (
    await scope.trx.rawQuery(
      `select net_amount, quantity, cancelled_quantity, invoiced_quantity from purchase_order_lines
        where tenant_id = ? and order_id = ?`,
      [t, id]
    )
  ).rows as any[]
  const issued = o.issued_revision !== null
  // Em revisão, o compromisso fica o da versão emitida até à reemissão.
  const inRevision =
    issued && Number(o.issued_revision) !== Number(o.revision) && o.approval_status !== 'CANCELLED'
  return {
    le: o.legal_entity_id,
    cc: o.cost_center_id ?? null,
    year: yearOf(o.order_date),
    date: isoDate(o.order_date) ?? today(),
    ref: o.number ?? null,
    skip: inRevision,
    amount: orderCommitment(
      issued && o.approval_status === 'APPROVED',
      r10(o.exchange_rate),
      lines.map((l) => ({
        net: c2(l.net_amount),
        quantity: q6(l.quantity),
        cancelled: q6(l.cancelled_quantity),
        invoiced: q6(l.invoiced_quantity),
      }))
    ),
  }
}

const budgetKey = (t: string, cc: string, year: number) => `budget:${t}:${cc}:${year}`

/** Comprometido e realizado de um centro de custo/ano (cêntimos). */
async function ccTotals(scope: TenantScope, cc: string, year: number) {
  const r = (
    await scope.trx.rawQuery(
      `select coalesce(sum(amount) filter (where kind = 'COMMITMENT'), 0)::text as c,
              coalesce(sum(amount) filter (where kind = 'COMMITMENT' and source_type = 'REQUISITION'), 0)::text as cr,
              coalesce(sum(amount) filter (where kind = 'ACTUAL'), 0)::text as a
         from procurement_commitments where tenant_id = ? and cost_center_id = ? and fiscal_year = ?`,
      [scope.context.tenantId, cc, year]
    )
  ).rows[0] as any
  return { committed: c2(r.c), requisitions: c2(r.cr), actual: c2(r.a) }
}

/**
 * Comprometido gravado na transacção corrente, por centro de custo (soma com sinal). Uma ordem que encomenda o que a
 * requisição aprovada já comprometia grava −x na requisição e +x na ordem: o aumento líquido é zero, não é compromisso
 * novo (11.9c). Fica preso ao objecto da transacção e desaparece com ela.
 */
const committedInTransaction = new WeakMap<object, Map<string, bigint>>()

async function insertMovement(
  scope: TenantScope,
  m: {
    le: string
    cc: string
    year: number
    date: string
    kind: 'COMMITMENT' | 'ACTUAL'
    sourceType: string
    sourceId: string
    ref: string | null
    amount: bigint
  }
) {
  if (m.kind === 'COMMITMENT') {
    let net = committedInTransaction.get(scope.trx)
    if (!net) committedInTransaction.set(scope.trx, (net = new Map()))
    net.set(m.cc, (net.get(m.cc) ?? 0n) + m.amount)
  }
  await scope.trx.rawQuery(
    `insert into procurement_commitments (tenant_id, legal_entity_id, cost_center_id, fiscal_year, document_date, kind,
        source_type, source_id, source_ref, amount, created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      scope.context.tenantId,
      m.le,
      m.cc,
      m.year,
      m.date,
      m.kind,
      m.sourceType,
      m.sourceId,
      m.ref?.slice(0, 60) ?? null,
      money(m.amount),
      scope.context.userId,
      scope.context.userId,
    ] as never[]
  )
}

/**
 * Recalcula o compromisso em aberto de requisições e ordens e grava as diferenças. Com `check`, um centro de
 * custo/ano cujo comprometido aumentou e passou a verba com controlo BLOCK é recusado (a transacção desfaz-se).
 */
export async function syncCommitments(
  scope: TenantScope,
  docs: { requisitionIds?: string[]; orderIds?: string[] },
  opts: { check?: boolean } = {}
) {
  const t = scope.context.tenantId
  const delta = new Map<string, { le: string; cc: string; year: number; date: string; d: bigint }>()
  const work: [string, string][] = [
    ...[...new Set(docs.requisitionIds ?? [])].map((id) => ['REQUISITION', id] as [string, string]),
    ...[...new Set(docs.orderIds ?? [])].map((id) => ['ORDER', id] as [string, string]),
  ]
  for (const [type, id] of work) {
    const target =
      type === 'REQUISITION' ? await requisitionTarget(scope, id) : await orderTarget(scope, id)
    if (target.skip) continue
    // O que já está no livro deste documento, por centro de custo/ano (o centro de custo pode ter sido outro).
    const rows = (
      await scope.trx.rawQuery(
        `select cost_center_id, fiscal_year, legal_entity_id, sum(amount)::text as s,
                max(coalesce(document_date, make_date(fiscal_year, 1, 1)))::text as dd from procurement_commitments
          where tenant_id = ? and source_type = ? and source_id = ? and kind = 'COMMITMENT'
          group by 1, 2, 3 having sum(amount) <> 0`,
        [t, type, id]
      )
    ).rows as any[]
    const wanted = new Map<string, { le: string; cc: string; year: number; amount: bigint }>()
    if (target.cc && target.amount !== 0n)
      wanted.set(`${target.cc}|${target.year}`, {
        le: target.le,
        cc: target.cc,
        year: target.year,
        amount: target.amount,
      })
    const keys = new Set([
      ...wanted.keys(),
      ...rows.map((x) => `${x.cost_center_id}|${x.fiscal_year}`),
    ])
    for (const k of keys) {
      const have = rows.find((x) => `${x.cost_center_id}|${x.fiscal_year}` === k)
      const want = wanted.get(k)
      const d = (want?.amount ?? 0n) - (have ? c2(have.s) : 0n)
      if (d === 0n) continue
      const [cc, year] = k.split('|')
      const le = want?.le ?? have.legal_entity_id
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        budgetKey(t, cc, Number(year)),
      ])
      await insertMovement(scope, {
        le,
        cc,
        year: Number(year),
        // Libertar o que ficou noutro centro de custo/ano usa a data com que lá entrou (o ano não muda).
        date: want ? target.date : String(have.dd),
        kind: 'COMMITMENT',
        sourceType: type,
        sourceId: id,
        ref: target.ref,
        amount: d,
      })
      const acc = delta.get(k) ?? { le, cc, year: Number(year), date: target.date, d: 0n }
      acc.d += d
      delta.set(k, acc)
    }
  }
  if (!opts.check) return
  for (const x of delta.values()) if (x.d > 0n) await checkIncrease(scope, x)
}

/**
 * Controlo de um aumento de compromisso (aprovação da requisição, emissão da ordem), já gravado no livro (11.9c,
 * D-088). Precedência:
 * 1. orçamento das Finanças do exercício (pela porta `BudgetGate`): fechado → `BUDGET_CLOSED` (mesmo com WARN);
 *    activo → disponível anual do centro de custo, `BUDGET_EXCEEDED` se ficar negativo com BLOCK;
 * 2. sem ele, a verba antiga do 9.10 do centro de custo e ano, como antes (D5a);
 * 3. sem nenhuma, a política da entidade (ALLOW por omissão; BLOCK → `NO_BUDGET`; WARN deixa passar).
 * As libertações (cancelar, fechar, facturar, devolver) nunca passam por aqui.
 */
async function checkIncrease(
  scope: TenantScope,
  x: { le: string; cc: string; year: number; date: string; d: bigint }
) {
  const cc = async () => (await costCenterFacts(scope, [x.cc])).get(x.cc)?.code ?? ''
  // Aumento líquido do centro de custo nesta transacção (converter uma requisição aprovada em ordem não é aumento).
  const net = committedInTransaction.get(scope.trx)?.get(x.cc) ?? x.d
  const g = budgetGate()
  const r = g
    ? await g.evaluate(scope, { legalEntityId: x.le, costCenterId: x.cc, date: x.date })
    : null
  if (r?.mode === 'CLOSED' && net > 0n)
    throw new ApiError(
      409,
      'BUDGET_CLOSED',
      `O orçamento ${r.budgetCode} das Finanças está fechado: não aceita novos compromissos do centro de custo ${await cc()}.`,
      [{ path: 'costCenterId', code: 'BUDGET_CLOSED', message: x.cc }]
    )
  // Fechado e sem aumento líquido (conversão ou libertação): nada a controlar, nem a verba antiga.
  if (r?.mode === 'CLOSED') return
  if (r?.mode === 'ACTIVE') {
    if (net <= 0n) return
    if (r.control === 'BLOCK' && r.available < 0n)
      throw new ApiError(
        409,
        'BUDGET_EXCEEDED',
        `Passa o orçamento ${r.budgetCode} do centro de custo ${await cc()} em ${money(-r.available)}.`,
        [
          { path: 'budget', code: 'BUDGET_EXCEEDED', message: money(-r.available) },
          { path: 'costCenterId', code: 'COST_CENTER', message: x.cc },
        ]
      )
    // Com WARN passa, mas o excesso fica registado.
    if (r.available < 0n)
      await audit(scope, {
        action: 'procurement_commitment.budget_warning',
        entityType: 'cost_center',
        entityId: x.cc,
        metadata: { budgetId: r.budgetId, overBy: money(-r.available), increase: money(x.d) },
      })
    return
  }
  const t = scope.context.tenantId
  const b = (
    await scope.trx.rawQuery(
      `select amount, control from procurement_budgets where tenant_id = ? and cost_center_id = ? and fiscal_year = ?`,
      [t, x.cc, x.year]
    )
  ).rows[0] as any
  if (b) {
    if (b.control !== 'BLOCK') return
    const totals = await ccTotals(scope, x.cc, x.year)
    const st = budgetState({
      amount: c2(b.amount),
      committed: totals.committed,
      actual: totals.actual,
    })
    if (st.over)
      throw new ApiError(
        409,
        'BUDGET_EXCEEDED',
        `Passa a verba de compras de ${x.year} do centro de custo ${await cc()} em ${money(-st.available)}.`,
        [
          { path: 'budget', code: 'BUDGET_EXCEEDED', message: money(-st.available) },
          { path: 'costCenterId', code: 'COST_CENTER', message: x.cc },
        ]
      )
    return
  }
  if (net <= 0n) return
  if (r?.mode === 'NONE' && r.missingPolicy === 'WARN')
    await audit(scope, {
      action: 'procurement_commitment.no_budget_warning',
      entityType: 'cost_center',
      entityId: x.cc,
      metadata: { legalEntityId: x.le, date: x.date, increase: money(x.d) },
    })
  if (r?.mode === 'NONE' && r.missingPolicy === 'BLOCK')
    throw new ApiError(
      409,
      'NO_BUDGET',
      `O centro de custo ${await cc()} não tem orçamento activo nem verba para ${x.date.slice(0, 4)}, e a entidade não deixa comprometer sem orçamento.`,
      [{ path: 'costCenterId', code: 'NO_BUDGET', message: x.cc }]
    )
}

/** Realizado (facturas e notas de crédito validadas) no centro de custo da ordem. */
async function recordActual(
  scope: TenantScope,
  a: {
    orderId: string
    sourceType: 'INVOICE' | 'CREDIT_NOTE'
    sourceId: string
    ref: string
    date: unknown
    net: bigint
  }
) {
  const o = (
    await scope.trx.rawQuery(
      `select legal_entity_id, cost_center_id from purchase_orders where tenant_id = ? and id = ?`,
      [scope.context.tenantId, a.orderId]
    )
  ).rows[0] as any
  if (!o?.cost_center_id || a.net === 0n) return
  await insertMovement(scope, {
    le: o.legal_entity_id,
    cc: o.cost_center_id,
    year: yearOf(a.date),
    date: isoDate(a.date) ?? today(),
    kind: 'ACTUAL',
    sourceType: a.sourceType,
    sourceId: a.sourceId,
    ref: a.ref,
    amount: a.sourceType === 'INVOICE' ? a.net : -a.net,
  })
}

/* ------------------------------------------------------------------ contabilidade */

/** Linhas para a contabilização: líquido e imposto e, nos bens que entraram em stock, o valor da ordem. */
async function invoiceAccountingLines(
  scope: TenantScope,
  invoiceId: string
): Promise<AccountingLine[]> {
  const rows = (
    await scope.trx.rawQuery(
      `select l.net_amount, l.tax_amount, l.quantity, ol.net_amount as ol_net, ol.quantity as ol_qty,
          (p.product_type = 'STOCKABLE' and o.warehouse_id is not null) as stocked
         from purchase_invoice_lines l join purchase_invoices i on i.tenant_id = l.tenant_id and i.id = l.invoice_id
         join purchase_orders o on o.tenant_id = i.tenant_id and o.id = i.order_id
         left join purchase_order_lines ol on ol.tenant_id = l.tenant_id and ol.id = l.order_line_id
         left join products p on p.tenant_id = ol.tenant_id and p.id = ol.product_id
        where l.tenant_id = ? and l.invoice_id = ?`,
      [scope.context.tenantId, invoiceId]
    )
  ).rows as any[]
  return rows.map((x) => ({
    net: c2(x.net_amount),
    tax: c2(x.tax_amount),
    stockedOrderNet: x.stocked ? orderValueFor(c2(x.ol_net), q6(x.ol_qty), q6(x.quantity)) : null,
  }))
}

async function creditAccountingLines(
  scope: TenantScope,
  noteId: string
): Promise<AccountingLine[]> {
  const rows = (
    await scope.trx.rawQuery(
      `select x.kind, x.net_amount, x.tax_amount, x.quantity, ol.net_amount as ol_net, ol.quantity as ol_qty,
          (p.product_type = 'STOCKABLE' and o.warehouse_id is not null) as stocked
         from purchase_credit_note_lines x join purchase_credit_notes c on c.tenant_id = x.tenant_id and c.id = x.credit_note_id
         join purchase_orders o on o.tenant_id = c.tenant_id and o.id = c.order_id
         join purchase_invoice_lines il on il.tenant_id = x.tenant_id and il.id = x.invoice_line_id
         left join purchase_order_lines ol on ol.tenant_id = il.tenant_id and ol.id = il.order_line_id
         left join products p on p.tenant_id = ol.tenant_id and p.id = ol.product_id
        where x.tenant_id = ? and x.credit_note_id = ?`,
      [scope.context.tenantId, noteId]
    )
  ).rows as any[]
  return rows.map((x) => ({
    net: c2(x.net_amount),
    tax: c2(x.tax_amount),
    // Quantidade devolvida de um bem em stock: volta pelas recepções por facturar (a devolução já tirou o stock).
    // Ajuste de valor num bem em stock: é diferença de preço (nada a saldar nas recepções); sem stock: serviços.
    stockedOrderNet: !x.stocked
      ? null
      : x.kind === 'QUANTITY'
        ? orderValueFor(c2(x.ol_net), q6(x.ol_qty), q6(x.quantity))
        : 0n,
  }))
}

async function insertAccountingEvent(
  scope: TenantScope,
  e: {
    le: string
    documentType: 'INVOICE' | 'CREDIT_NOTE' | 'PAYMENT'
    documentId: string
    event: string
    ref: string
    occurredOn: string
    total: bigint
    amounts: Record<string, string>
    costCenterId: string | null
    thirdPartyRef: string | null
    key: string
  }
) {
  const r = await scope.trx.rawQuery(
    `insert into procurement_accounting_events (tenant_id, legal_entity_id, document_type, document_id, event, source_ref,
        occurred_on, total, amounts, cost_center_id, third_party_ref, idempotency_key, created_by, updated_by)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?)
     on conflict (tenant_id, idempotency_key) do nothing returning id`,
    [
      scope.context.tenantId,
      e.le,
      e.documentType,
      e.documentId,
      e.event,
      e.ref.slice(0, 120),
      e.occurredOn,
      money(e.total),
      JSON.stringify(e.amounts),
      e.costCenterId,
      e.thirdPartyRef?.slice(0, 80) ?? null,
      e.key,
      scope.context.userId,
      scope.context.userId,
    ] as never[]
  )
  return (r.rows[0] as { id: string } | undefined)?.id ?? null
}

/** Envia um evento ao motor num savepoint; falhar não desfaz o documento. */
async function send(scope: TenantScope, id: string) {
  const t = scope.context.tenantId
  const x = (
    await scope.trx.rawQuery(
      `select *, occurred_on::text as day from procurement_accounting_events where tenant_id = ? and id = ? for update`,
      [t, id]
    )
  ).rows[0] as any
  if (!x || x.status === 'POSTED' || x.status === 'DRAFTED') return x?.status as string
  await scope.trx.rawQuery('savepoint procurement_accounting')
  try {
    const res = await postAccountingEvent(scope, {
      legalEntityId: x.legal_entity_id,
      source: ACCOUNTING_SOURCE,
      event: x.event,
      sourceRef: x.source_ref,
      occurredOn: x.day,
      // Eventos anteriores à retenção não trazem o montante: uma regra nova que o peça recebe zero.
      amounts: x.event === 'PAYMENT' ? x.amounts : { withholding: '0.00', ...x.amounts },
      costCenterId: x.cost_center_id,
      thirdPartyRef: x.third_party_ref,
      description: `Compras ${x.event} ${x.source_ref}`,
      idempotencyKey: `proc:${x.idempotency_key}`,
    })
    await scope.trx.rawQuery('release savepoint procurement_accounting')
    const status = (res.event as any).status === 'POSTED' ? 'POSTED' : 'DRAFTED'
    await scope.trx.rawQuery(
      `update procurement_accounting_events set status = ?, posting_event_id = ?, error = null, attempts = attempts + 1,
          updated_at = now(), updated_by = ?, version = version + 1 where tenant_id = ? and id = ?`,
      [status, (res.event as any).id, scope.context.userId, t, id] as never[]
    )
    return status
  } catch (error) {
    await scope.trx.rawQuery('rollback to savepoint procurement_accounting')
    const msg = failureReason(error, 'contabilização das compras', {
      requestId: scope.context.requestId,
      tenantId: t,
      subjectId: id,
    }).message
    await scope.trx.rawQuery(
      `update procurement_accounting_events set status = 'FAILED', error = ?, attempts = attempts + 1, updated_at = now(),
          updated_by = ?, version = version + 1 where tenant_id = ? and id = ?`,
      [String(msg).slice(0, 500), scope.context.userId, t, id] as never[]
    )
    return 'FAILED'
  }
}

/* ------------------------------------------------------------------ contratos com facturas e notas de crédito */

/**
 * Factura validada: realizado no centro de custo, compromisso da ordem actualizado, **uma** obrigação a pagar e o
 * evento contabilístico `INVOICE`. Chamado na transacção da validação, depois de somado o facturado à ordem.
 */
export async function onInvoiceValidated(scope: TenantScope, invoiceId: string) {
  const t = scope.context.tenantId
  const i = (
    await scope.trx.rawQuery(
      `select i.*, o.exchange_rate as order_rate, o.cost_center_id, bp.code as sup_code
         from purchase_invoices i join purchase_orders o on o.tenant_id = i.tenant_id and o.id = i.order_id
         join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where i.tenant_id = ? and i.id = ?`,
      [t, invoiceId]
    )
  ).rows[0] as any
  const rate = r10(i.exchange_rate)
  await recordActual(scope, {
    orderId: i.order_id,
    sourceType: 'INVOICE',
    sourceId: i.id,
    ref: i.number,
    date: i.invoice_date,
    net: toFunctional(c2(i.total_net), rate),
  })
  await syncCommitments(scope, { orderIds: [i.order_id] })
  await scope.trx.rawQuery(
    `insert into procurement_payables (tenant_id, legal_entity_id, supplier_id, order_id, invoice_id, cost_center_id,
        currency, amount, exchange_rate, due_date, created_by, updated_by)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      t,
      i.legal_entity_id,
      i.supplier_id,
      i.order_id,
      i.id,
      i.cost_center_id,
      i.currency,
      money(c2(i.total_amount) - c2(i.withholding_total)),
      scaledText(rate, 10),
      isoDate(i.due_date),
      scope.context.userId,
      scope.context.userId,
    ] as never[]
  )
  const a = documentAmounts(
    await invoiceAccountingLines(scope, i.id),
    rate,
    r10(i.order_rate),
    c2(i.withholding_total)
  )
  const id = await insertAccountingEvent(scope, {
    le: i.legal_entity_id,
    documentType: 'INVOICE',
    documentId: i.id,
    event: 'INVOICE',
    ref: `${i.number} ${i.invoice_number}`,
    occurredOn: isoDate(i.invoice_date)!,
    total: a.total,
    amounts: a.amounts,
    costCenterId: i.cost_center_id,
    thirdPartyRef: i.sup_code,
    key: `invoice:${i.id}`,
  })
  if (id) await send(scope, id)
}

/** Nota de crédito validada: abate a obrigação, realizado negativo, compromisso da ordem e evento `CREDIT_NOTE`. */
export async function onCreditNoteValidated(scope: TenantScope, noteId: string) {
  const t = scope.context.tenantId
  const c = (
    await scope.trx.rawQuery(
      `select c.*, o.exchange_rate as order_rate, o.cost_center_id, bp.code as sup_code
         from purchase_credit_notes c join purchase_orders o on o.tenant_id = c.tenant_id and o.id = c.order_id
         join suppliers s on s.tenant_id = c.tenant_id and s.id = c.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where c.tenant_id = ? and c.id = ?`,
      [t, noteId]
    )
  ).rows[0] as any
  const rate = r10(c.exchange_rate)
  const p = (
    await scope.trx.rawQuery(
      `select * from procurement_payables where tenant_id = ? and invoice_id = ? for update`,
      [t, c.invoice_id]
    )
  ).rows[0] as any
  if (p) {
    // A obrigação é líquida: a nota abate o total menos a retenção que reverte.
    const credited = c2(p.credited_amount) + c2(c.total_amount) - c2(c.withholding_total)
    const status = payableStatus({ amount: c2(p.amount), credited, paid: c2(p.paid_amount) })
    await scope.trx.rawQuery(
      `update procurement_payables set credited_amount = ?, status = ?, updated_by = ?, updated_at = now(),
          version = version + 1 where tenant_id = ? and id = ?`,
      [money(credited), status, scope.context.userId, t, p.id] as never[]
    )
  }
  await recordActual(scope, {
    orderId: c.order_id,
    sourceType: 'CREDIT_NOTE',
    sourceId: c.id,
    ref: c.number,
    date: c.credit_note_date,
    net: toFunctional(c2(c.total_net), rate),
  })
  await syncCommitments(scope, { orderIds: [c.order_id] })
  const a = documentAmounts(
    await creditAccountingLines(scope, c.id),
    rate,
    r10(c.order_rate),
    c2(c.withholding_total)
  )
  const id = await insertAccountingEvent(scope, {
    le: c.legal_entity_id,
    documentType: 'CREDIT_NOTE',
    documentId: c.id,
    event: 'CREDIT_NOTE',
    ref: `${c.number} ${c.credit_note_number}`,
    occurredOn: isoDate(c.credit_note_date)!,
    total: a.total,
    amounts: a.amounts,
    costCenterId: c.cost_center_id,
    thirdPartyRef: c.sup_code,
    key: `credit-note:${c.id}`,
  })
  if (id) await send(scope, id)
}

/* ------------------------------------------------------------------ serviços */

async function accountingOf(scope: TenantScope, docs: { type: string; id: string }[]) {
  if (!docs.length) return []
  const rows = (
    await scope.trx.rawQuery(
      `select e.*, pe.entry_id, je.number as entry_number from procurement_accounting_events e
         left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
         left join journal_entries je on je.tenant_id = pe.tenant_id and je.id = pe.entry_id
        where e.tenant_id = ? and (e.document_type, e.document_id) in (${docs.map(() => '(?, ?::uuid)').join(', ')})
        order by e.created_at`,
      [scope.context.tenantId, ...docs.flatMap((d) => [d.type, d.id])] as never[]
    )
  ).rows as any[]
  return rows.map(eventView)
}

const eventView = (e: any) => ({
  id: e.id as string,
  documentType: e.document_type as string,
  documentId: e.document_id as string,
  event: e.event as string,
  sourceRef: e.source_ref as string,
  occurredOn: isoDate(e.occurred_on)!,
  total: money(c2(e.total)),
  amounts: e.amounts as Record<string, string>,
  status: e.status as (typeof ACCOUNTING_STATUSES)[number],
  error: (e.error as string) ?? null,
  attempts: Number(e.attempts),
  entryNumber: (e.entry_number as string) ?? null,
})

async function payableDetail(scope: TenantScope, id: string) {
  const t = scope.context.tenantId
  if (!isUuid(id)) throw ApiError.notFound()
  const p = (
    await scope.trx.rawQuery(
      `select p.*, i.number as invoice_internal, i.invoice_number, i.invoice_date, o.number as order_number,
          bp.code as sup_code, bp.name as sup_name, le.code as le_code, cc.code as cc_code
         from procurement_payables p join purchase_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
         join purchase_orders o on o.tenant_id = p.tenant_id and o.id = p.order_id
         join suppliers s on s.tenant_id = p.tenant_id and s.id = p.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
         join legal_entities le on le.tenant_id = p.tenant_id and le.id = p.legal_entity_id
         left join cost_centers cc on cc.tenant_id = p.tenant_id and cc.id = p.cost_center_id
        where p.tenant_id = ? and p.id = ?`,
      [t, id]
    )
  ).rows[0] as any
  if (!p) throw ApiError.notFound()
  const read = await permissionScope(scope, 'procurement.payables.read')
  const pay = await permissionScope(scope, 'procurement.payables.pay')
  if (!covers(read, p.legal_entity_id) && !covers(pay, p.legal_entity_id)) throw ApiError.notFound()
  const payments = (
    await scope.trx.rawQuery(
      `select x.*, b.bank_name, b.currency as bank_currency, u.full_name from procurement_payments x
         left join bank_accounts b on b.tenant_id = x.tenant_id and b.id = x.bank_account_id
         left join users u on u.id = x.created_by
        where x.tenant_id = ? and x.payable_id = ? order by x.paid_on, x.created_at`,
      [t, id]
    )
  ).rows as any[]
  const notes = (
    await scope.trx.rawQuery(
      `select id from purchase_credit_notes where tenant_id = ? and invoice_id = ? and status = 'VALIDATED'`,
      [t, p.invoice_id]
    )
  ).rows as any[]
  const canPay = covers(pay, p.legal_entity_id) && p.status !== 'SETTLED'
  const banks = canPay
    ? ((
        await scope.trx.rawQuery(
          `select id, bank_name, holder_name, iban, account_number from bank_accounts where tenant_id = ?
              and legal_entity_id = ? and status = 'ACTIVE' and trim(currency) = ? order by is_default desc, bank_name`,
          [t, p.legal_entity_id, String(p.currency).trim()]
        )
      ).rows as any[])
    : []
  const balance = c2(p.amount) - c2(p.credited_amount) - c2(p.paid_amount)
  const due = isoDate(p.due_date)!
  return {
    id: p.id as string,
    version: Number(p.version),
    status: p.status as (typeof PAYABLE_STATUSES)[number],
    legalEntity: { id: p.legal_entity_id as string, code: p.le_code as string },
    supplier: {
      id: p.supplier_id as string,
      code: p.sup_code as string,
      name: p.sup_name as string,
    },
    order: { id: p.order_id as string, number: p.order_number as string },
    invoice: {
      id: p.invoice_id as string,
      number: p.invoice_internal as string,
      invoiceNumber: p.invoice_number as string,
      invoiceDate: isoDate(p.invoice_date)!,
    },
    costCenter: p.cost_center_id
      ? { id: p.cost_center_id as string, code: p.cc_code as string }
      : null,
    currency: String(p.currency).trim(),
    exchangeRate: scaledText(r10(p.exchange_rate), 10),
    amount: money(c2(p.amount)),
    creditedAmount: money(c2(p.credited_amount)),
    paidAmount: money(c2(p.paid_amount)),
    balance: money(balance),
    dueDate: due,
    overdue: balance > 0n && due < today(),
    payments: payments.map((x) => ({
      id: x.id as string,
      paidOn: isoDate(x.paid_on)!,
      amount: money(c2(x.amount)),
      exchangeRate: scaledText(r10(x.exchange_rate), 10),
      amountFunctional: money(c2(x.amount_functional)),
      reference: x.reference as string,
      notes: (x.notes as string) ?? null,
      bank: (x.bank_name as string) ?? null,
      by: (x.full_name as string) ?? null,
    })),
    bankAccounts: banks.map((b) => ({
      id: b.id as string,
      label: `${b.bank_name} — ${b.holder_name}${b.iban ? ' · …' + String(b.iban).slice(-4) : b.account_number ? ' · …' + String(b.account_number).slice(-4) : ''}`,
    })),
    accounting: await accountingOf(scope, [
      { type: 'INVOICE', id: p.invoice_id },
      ...notes.map((n) => ({ type: 'CREDIT_NOTE', id: n.id as string })),
      ...payments.map((x) => ({ type: 'PAYMENT', id: x.id as string })),
    ]),
    can: { pay: canPay, retry: covers(pay, p.legal_entity_id) },
  }
}

export type PayableDetail = Awaited<ReturnType<typeof payableDetail>>

/**
 * Pagamento de uma obrigação de compra. Directo (`direct`): pela API das Compras, com a permissão, a versão e o bloqueio
 * quando a entidade liquida nas Finanças. Pelas Finanças: a permissão e a segregação já foram verificadas lá.
 */
async function payPayableIn(
  scope: TenantScope,
  id: string,
  input: Record<string, unknown>,
  opts: { createdBy: string; direct: boolean }
) {
  const t = scope.context.tenantId
  if (!isUuid(id)) throw ApiError.notFound()
  const p = (
    await scope.trx.rawQuery(
      `select * from procurement_payables where tenant_id = ? and id = ? for update`,
      [t, id]
    )
  ).rows[0] as any
  if (!p) throw ApiError.notFound()
  if (opts.direct) {
    const read = await permissionScope(scope, 'procurement.payables.read')
    const pay = await permissionScope(scope, 'procurement.payables.pay')
    if (!covers(read, p.legal_entity_id) && !covers(pay, p.legal_entity_id))
      throw ApiError.notFound()
    if (!covers(pay, p.legal_entity_id))
      throw ApiError.forbidden('OUT_OF_SCOPE', 'Não regista pagamentos desta entidade.')
    if (Number(p.version) !== Number(input.expectedVersion))
      throw ApiError.versionConflict(Number(p.version))
    await assertDirectSettlement(scope, p.legal_entity_id)
  }
  const { payment, issues } = normalizePayment(input, today())
  const balance = c2(p.amount) - c2(p.credited_amount) - c2(p.paid_amount)
  if (!issues.length && payment.amount > balance)
    issues.push({
      path: 'amount',
      code: 'OVER_BALANCE',
      message: `O saldo em dívida é ${money(balance < 0n ? 0n : balance)}.`,
    })
  const currency = String(p.currency).trim()
  const bank = isUuid(input.bankAccountId)
    ? ((
        await scope.trx.rawQuery(
          `select legal_entity_id, currency, status, bank_name from bank_accounts where tenant_id = ? and id = ?`,
          [t, input.bankAccountId]
        )
      ).rows[0] as any)
    : null
  if (!bank || bank.legal_entity_id !== p.legal_entity_id || bank.status !== 'ACTIVE')
    issues.push({
      path: 'bankAccountId',
      code: 'INVALID',
      message: 'Conta bancária activa desta entidade legal.',
    })
  else if (String(bank.currency).trim() !== currency)
    issues.push({
      path: 'bankAccountId',
      code: 'CURRENCY_MISMATCH',
      message: `A conta tem de ser em ${currency}.`,
    })
  if (!issues.length) {
    const inv = (
      await scope.trx.rawQuery(
        `select invoice_date from purchase_invoices where tenant_id = ? and id = ?`,
        [t, p.invoice_id]
      )
    ).rows[0] as any
    if (payment.paidOn < isoDate(inv.invoice_date)!)
      issues.push({
        path: 'paidOn',
        code: 'BEFORE_INVOICE',
        message: 'O pagamento não pode ser anterior à factura.',
      })
  }
  fail(issues)
  const le = (await legalEntityFacts(scope, p.legal_entity_id))!
  let rate = 10n ** 10n
  if (currency !== le.functionalCurrency) {
    const fx = await rateOn(scope, currency, le.functionalCurrency, payment.paidOn)
    if (!fx)
      throw ApiError.conflict(
        'NO_RATE',
        `Sem câmbio ${currency}→${le.functionalCurrency} na data do pagamento: registe-o em Câmbios.`
      )
    rate = parseScaled(String(fx.rate), 10)!
  }
  const ins = await scope.trx.rawQuery(
    `insert into procurement_payments (tenant_id, payable_id, bank_account_id, paid_on, amount, exchange_rate,
        amount_functional, reference, notes, created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     returning id`,
    [
      t,
      id,
      input.bankAccountId,
      payment.paidOn,
      money(payment.amount),
      scaledText(rate, 10),
      money(toFunctional(payment.amount, rate)),
      payment.reference,
      payment.notes,
      opts.createdBy,
      scope.context.userId,
    ] as never[]
  )
  const paymentId = (ins.rows[0] as { id: string }).id
  const paid = c2(p.paid_amount) + payment.amount
  const status = payableStatus({ amount: c2(p.amount), credited: c2(p.credited_amount), paid })
  await scope.trx.rawQuery(
    `update procurement_payables set paid_amount = ?, status = ?, updated_by = ?, updated_at = now(),
        version = version + 1 where tenant_id = ? and id = ?`,
    [money(paid), status, scope.context.userId, t, id] as never[]
  )
  const sup = (
    await scope.trx.rawQuery(
      `select bp.code, i.number from purchase_invoices i join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where i.tenant_id = ? and i.id = ?`,
      [t, p.invoice_id]
    )
  ).rows[0] as any
  const a = paymentAmounts(payment.amount, r10(p.exchange_rate), rate)
  const ev = await insertAccountingEvent(scope, {
    le: p.legal_entity_id,
    documentType: 'PAYMENT',
    documentId: paymentId,
    event: 'PAYMENT',
    ref: `${sup.number} ${payment.reference}`,
    occurredOn: payment.paidOn,
    total: a.total,
    amounts: a.amounts,
    costCenterId: p.cost_center_id,
    thirdPartyRef: sup.code,
    key: `payment:${paymentId}`,
  })
  if (ev) await send(scope, ev)
  await audit(scope, {
    action: 'procurement_payable.paid',
    entityType: 'procurement_payable',
    entityId: id,
    changes: {
      paidAmount: { from: money(c2(p.paid_amount)), to: money(paid) },
      status: { from: p.status, to: status },
    },
    metadata: { paymentId, reference: payment.reference },
  })
  // A ficha verifica a permissão de leitura das Compras: só no pedido directo.
  return { paymentId, detail: opts.direct ? await payableDetail(scope, id) : null }
}

export class PayableService {
  list(
    context: TenantContext,
    f: {
      status?: string
      supplierId?: string
      overdue?: boolean
      q?: string
      limit: number
      offset: number
    }
  ) {
    return runInTenant(context, async (scope) => {
      const les = anyLe(
        await permissionScope(scope, 'procurement.payables.read'),
        await permissionScope(scope, 'procurement.payables.pay')
      )
      if (les !== 'ALL' && !les.length) return { items: [], total: 0 }
      const where = ['p.tenant_id = ?']
      const params: unknown[] = [context.tenantId]
      if (les !== 'ALL') {
        where.push('p.legal_entity_id = any(?::uuid[])')
        params.push(les)
      }
      if (f.status && (PAYABLE_STATUSES as readonly string[]).includes(f.status)) {
        where.push('p.status = ?')
        params.push(f.status)
      }
      if (f.supplierId && isUuid(f.supplierId)) {
        where.push('p.supplier_id = ?')
        params.push(f.supplierId)
      }
      if (f.overdue) where.push(`p.status <> 'SETTLED' and p.due_date < current_date`)
      if (f.q) {
        const like = `%${f.q.toLowerCase().replace(/[\\%_]/g, (x) => `\\${x}`)}%`
        where.push(
          `(lower(i.number) like ? or lower(i.invoice_number) like ? or lower(bp.name) like ?)`
        )
        params.push(like, like, like)
      }
      const from = `from procurement_payables p join purchase_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
        join suppliers s on s.tenant_id = p.tenant_id and s.id = p.supplier_id
        join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where ${where.join(' and ')}`
      const rows = (
        await scope.trx.rawQuery(
          `select p.*, i.number as invoice_internal, i.invoice_number, bp.code as sup_code, bp.name as sup_name ${from}
            order by p.due_date, p.created_at, p.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      const total = Number(
        (
          (await scope.trx.rawQuery(`select count(*)::int as n ${from}`, params as never[]))
            .rows[0] as any
        ).n
      )
      const now = today()
      return {
        items: rows.map((p) => {
          const balance = c2(p.amount) - c2(p.credited_amount) - c2(p.paid_amount)
          return {
            id: p.id as string,
            status: p.status as string,
            supplier: {
              id: p.supplier_id as string,
              code: p.sup_code as string,
              name: p.sup_name as string,
            },
            invoice: {
              id: p.invoice_id as string,
              number: p.invoice_internal as string,
              invoiceNumber: p.invoice_number as string,
            },
            currency: String(p.currency).trim(),
            amount: money(c2(p.amount)),
            balance: money(balance),
            dueDate: isoDate(p.due_date)!,
            overdue: balance > 0n && isoDate(p.due_date)! < now,
          }
        }),
        total,
      }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, (scope) => payableDetail(scope, id))
  }

  /** Registar um pagamento: com a obrigação bloqueada, nunca acima do saldo; evento `PAYMENT` à contabilidade. */
  pay(context: TenantContext, id: string, input: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const r = await payPayableIn(scope, id, input, { createdBy: context.userId!, direct: true })
      return r.detail!
    })
  }

  /** Repetir os eventos contabilísticos falhados de uma obrigação (factura, notas de crédito, pagamentos). */
  retry(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const d = await payableDetail(scope, id)
      if (!d.can.retry)
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não trata a contabilização desta entidade.')
      for (const e of d.accounting.filter((x) => x.status === 'FAILED' || x.status === 'PENDING'))
        await send(scope, e.id)
      await audit(scope, {
        action: 'procurement_payable.accounting_retried',
        entityType: 'procurement_payable',
        entityId: id,
      })
      return payableDetail(scope, id)
    })
  }
}

/* ------------------------------------------------------------------ orçamento */

async function budgetScopes(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'procurement.budgets.read'),
    manage: await permissionScope(scope, 'procurement.budgets.manage'),
  }
}

async function budgetView(scope: TenantScope, b: any) {
  const totals = await ccTotals(scope, b.cost_center_id, Number(b.fiscal_year))
  const s = budgetState({
    amount: c2(b.amount),
    committed: totals.committed,
    actual: totals.actual,
  })
  return {
    id: b.id as string,
    version: Number(b.version),
    legalEntity: { id: b.legal_entity_id as string, code: b.le_code as string },
    costCenter: {
      id: b.cost_center_id as string,
      code: b.cc_code as string,
      name: b.cc_name as string,
    },
    fiscalYear: Number(b.fiscal_year),
    amount: money(c2(b.amount)),
    control: b.control as string,
    notes: (b.notes as string) ?? null,
    committedRequisitions: money(totals.requisitions),
    committedOrders: money(totals.committed - totals.requisitions),
    actual: money(totals.actual),
    available: money(s.available),
    over: s.over,
  }
}

const BUDGET_SELECT = `select b.*, le.code as le_code, cc.code as cc_code, cc.name as cc_name from procurement_budgets b
  join legal_entities le on le.tenant_id = b.tenant_id and le.id = b.legal_entity_id
  join cost_centers cc on cc.tenant_id = b.tenant_id and cc.id = b.cost_center_id`

const moved = () =>
  ApiError.conflict(
    'BUDGET_MOVED_TO_FINANCE',
    'As verbas passaram para o orçamento das Finanças: crie ou reveja o orçamento em Finanças › Orçamentos.'
  )

export class BudgetService {
  list(context: TenantContext, f: { fiscalYear?: number; legalEntityId?: string }) {
    return runInTenant(context, async (scope) => {
      const s = await budgetScopes(scope)
      const les = anyLe(s.read, s.manage)
      if (les !== 'ALL' && !les.length) return []
      const where = ['b.tenant_id = ?']
      const params: unknown[] = [context.tenantId]
      if (les !== 'ALL') {
        where.push('b.legal_entity_id = any(?::uuid[])')
        params.push(les)
      }
      if (f.fiscalYear) {
        where.push('b.fiscal_year = ?')
        params.push(f.fiscalYear)
      }
      if (f.legalEntityId && isUuid(f.legalEntityId)) {
        where.push('b.legal_entity_id = ?')
        params.push(f.legalEntityId)
      }
      const rows = (
        await scope.trx.rawQuery(
          `${BUDGET_SELECT} where ${where.join(' and ')} order by b.fiscal_year desc, cc.code`,
          params as never[]
        )
      ).rows as any[]
      const out = []
      for (const b of rows)
        out.push({
          ...(await budgetView(scope, b)),
          canManage: covers(s.manage, b.legal_entity_id),
        })
      return out
    })
  }

  /** Centros de custo activos das entidades em que o membro gere o orçamento (para o formulário). */
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await budgetScopes(scope)
      const les = anyLe(s.manage)
      if (les !== 'ALL' && !les.length) return { costCenters: [] }
      const rows = (
        await scope.trx.rawQuery(
          `select cc.id, cc.code, cc.name, le.code as le_code from cost_centers cc
             join legal_entities le on le.tenant_id = cc.tenant_id and le.id = cc.legal_entity_id
            where cc.tenant_id = ? and cc.status = 'ACTIVE'${les === 'ALL' ? '' : ' and cc.legal_entity_id = any(?::uuid[])'}
            order by le.code, cc.code`,
          (les === 'ALL' ? [context.tenantId] : [context.tenantId, les]) as never[]
        )
      ).rows as any[]
      return {
        costCenters: rows.map((c) => ({
          id: c.id as string,
          code: c.code as string,
          name: c.name as string,
          legalEntity: c.le_code as string,
        })),
      }
    })
  }

  /** Movimentos do livro de um centro de custo/ano (para conferir de onde vem o comprometido). */
  movements(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const b = (
        await scope.trx.rawQuery(`${BUDGET_SELECT} where b.tenant_id = ? and b.id = ?`, [
          context.tenantId,
          id,
        ])
      ).rows[0] as any
      const s = await budgetScopes(scope)
      if (!b || !(covers(s.read, b.legal_entity_id) || covers(s.manage, b.legal_entity_id)))
        throw ApiError.notFound()
      const rows = (
        await scope.trx.rawQuery(
          `select kind, source_type, source_id, source_ref, sum(amount)::text as amount, max(created_at) as at
             from procurement_commitments where tenant_id = ? and cost_center_id = ? and fiscal_year = ?
            group by 1, 2, 3, 4 having sum(amount) <> 0 order by max(created_at) desc limit 500`,
          [context.tenantId, b.cost_center_id, b.fiscal_year]
        )
      ).rows as any[]
      return {
        budget: await budgetView(scope, b),
        documents: rows.map((x) => ({
          kind: x.kind as string,
          sourceType: x.source_type as string,
          sourceId: x.source_id as string,
          sourceRef: (x.source_ref as string) ?? null,
          amount: money(c2(x.amount)),
        })),
      }
    })
  }

  /**
   * Verbas antigas do 9.10: desde o 11.9c (D-088) o orçamento é das Finanças. Criar ou alterar uma verba é recusado
   * (409); as que existem ficam intactas, continuam a ler-se e valem como recurso para os exercícios sem orçamento
   * das Finanças activo nem fechado (D5a).
   */
  create(context: TenantContext, input: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      // Centro de custo de outra empresa ou inexistente: 404, como as restantes leituras (não revela o que existe).
      const cc = isUuid(input.costCenterId)
        ? (await costCenterFacts(scope, [input.costCenterId as string])).get(
            input.costCenterId as string
          )
        : undefined
      if (!cc) throw ApiError.notFound()
      throw moved()
    })
  }

  update(context: TenantContext, id: string, _input: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await budgetScopes(scope)
      const b = isUuid(id)
        ? ((
            await scope.trx.rawQuery(
              `select legal_entity_id from procurement_budgets where tenant_id = ? and id = ?`,
              [scope.context.tenantId, id]
            )
          ).rows[0] as any)
        : undefined
      if (!b || !(covers(s.read, b.legal_entity_id) || covers(s.manage, b.legal_entity_id)))
        throw ApiError.notFound()
      throw moved()
    })
  }
}

/** Contrato para o futuro módulo de Finanças/Tesouraria: obrigações de compras de uma entidade com saldo. */
export async function procurementPayables(scope: TenantScope, legalEntityId: string) {
  const rows = (
    await scope.trx.rawQuery(
      `select p.id, p.invoice_id, p.supplier_id, p.currency, p.amount, p.credited_amount, p.paid_amount, p.due_date,
          p.status from procurement_payables p where p.tenant_id = ? and p.legal_entity_id = ? and p.status <> 'SETTLED'
        order by p.due_date`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows as any[]
  return rows.map((p) => ({
    id: p.id as string,
    invoiceId: p.invoice_id as string,
    supplierId: p.supplier_id as string,
    currency: String(p.currency).trim(),
    balance: money(c2(p.amount) - c2(p.credited_amount) - c2(p.paid_amount)),
    dueDate: isoDate(p.due_date)!,
    status: p.status as string,
  }))
}

/**
 * CONTRATO para a carteira de títulos das Finanças (11.2): as obrigações a pagar de uma entidade (uma por factura
 * validada), com os factos fixos (factura, fornecedor, datas, moeda, câmbio, valor) e os que mudam (notas de crédito e
 * pagos), que as Finanças copiam ao sincronizar.
 */
export async function procurementTitleSources(scope: TenantScope, legalEntityId: string) {
  const rows = (
    await scope.trx.rawQuery(
      `select p.id, p.currency, p.amount, p.exchange_rate, p.due_date::text as due, p.credited_amount, p.paid_amount,
              i.invoice_number, i.number, i.invoice_date::text as d, s.partner_id, bp.code as p_code, bp.name as p_name
         from procurement_payables p
         join purchase_invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
         join suppliers s on s.tenant_id = p.tenant_id and s.id = p.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where p.tenant_id = ? and p.legal_entity_id = ? order by i.invoice_date, p.created_at`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows as any[]
  return rows.map((p) => ({
    originType: 'PROCUREMENT_INVOICE' as const,
    originId: p.id as string,
    ref: p.number ? `${p.invoice_number} (${p.number})` : (p.invoice_number as string),
    partnerId: p.partner_id as string,
    partyLabel: `${p.p_code} — ${p.p_name}`,
    issueDate: p.d as string,
    dueDate: p.due as string,
    currency: String(p.currency).trim(),
    exchangeRate: p.exchange_rate === null ? null : String(p.exchange_rate),
    amount: money(c2(p.amount)),
    adjustments: money(-c2(p.credited_amount)),
    settled: money(c2(p.paid_amount)),
  }))
}

/**
 * CONTRATO para as Finanças (11.3): paga uma obrigação de compra (parcial ou total) na transacção das Finanças, com as
 * mesmas regras do pagamento directo (nunca acima do saldo, conta bancária da entidade na moeda da factura, data não
 * anterior à factura, câmbio do dia) e o mesmo evento contabilístico. Quem registou é quem preparou nas Finanças.
 */
export async function settleProcurementPayable(
  scope: TenantScope,
  payableId: string,
  input: {
    amount: string
    paidOn: string
    bankAccountId: string
    reference: string
    notes?: string | null
  },
  registeredBy: string
) {
  const r = await payPayableIn(scope, payableId, input, { createdBy: registeredBy, direct: false })
  return { id: r.paymentId }
}

/**
 * CONTRATO para as Finanças (11.7, D-082): estorna um pagamento de uma obrigação de compra. Acrescenta uma linha de
 * pagamento negativa ligada à original (uma por pagamento), o pago desce e o estado é recalculado; grava o evento
 * contabilístico `PAYMENT_REVERSAL` com os mesmos montantes do pagamento.
 */
export async function reverseProcurementPayment(
  scope: TenantScope,
  paymentId: string,
  reason: string
) {
  const t = scope.context.tenantId
  const pay = (
    await scope.trx.rawQuery(
      `select *, paid_on::text as pd from procurement_payments where tenant_id = ? and id = ?`,
      [t, paymentId]
    )
  ).rows[0] as any
  if (!pay || pay.reversal_of_id) throw ApiError.notFound()
  const p = (
    await scope.trx.rawQuery(
      `select * from procurement_payables where tenant_id = ? and id = ? for update`,
      [t, pay.payable_id]
    )
  ).rows[0] as any
  const done = (
    await scope.trx.rawQuery(
      `select 1 from procurement_payments where tenant_id = ? and reversal_of_id = ?`,
      [t, paymentId]
    )
  ).rows[0]
  if (done) throw ApiError.conflict('ALREADY_REVERSED', 'Este pagamento já foi estornado.')
  const amount = c2(pay.amount)
  const ins = await scope.trx.rawQuery(
    `insert into procurement_payments (tenant_id, payable_id, bank_account_id, paid_on, amount, exchange_rate,
        amount_functional, reference, notes, reversal_of_id, created_by, updated_by)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
    [
      t,
      p.id,
      pay.bank_account_id,
      today(),
      money(-amount),
      pay.exchange_rate,
      money(-c2(pay.amount_functional)),
      pay.reference,
      `Estorno: ${reason}`.slice(0, 500),
      paymentId,
      scope.context.userId,
      scope.context.userId,
    ] as never[]
  )
  const reversalId = (ins.rows[0] as { id: string }).id
  const paid = c2(p.paid_amount) - amount
  const status = payableStatus({ amount: c2(p.amount), credited: c2(p.credited_amount), paid })
  await scope.trx.rawQuery(`select set_config('app.settlement_reversal', 'on', true)`)
  await scope.trx.rawQuery(
    `update procurement_payables set paid_amount = ?, status = ?, updated_by = ?, updated_at = now(),
        version = version + 1 where tenant_id = ? and id = ?`,
    [money(paid), status, scope.context.userId, t, p.id] as never[]
  )
  await scope.trx.rawQuery(`select set_config('app.settlement_reversal', 'off', true)`)
  const sup = (
    await scope.trx.rawQuery(
      `select bp.code, i.number from purchase_invoices i join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where i.tenant_id = ? and i.id = ?`,
      [t, p.invoice_id]
    )
  ).rows[0] as any
  const a = paymentAmounts(amount, r10(p.exchange_rate), r10(pay.exchange_rate))
  const ev = await insertAccountingEvent(scope, {
    le: p.legal_entity_id,
    documentType: 'PAYMENT',
    documentId: reversalId,
    event: 'PAYMENT_REVERSAL',
    ref: `${sup.number} ${pay.reference} (estorno)`,
    occurredOn: today(),
    total: a.total,
    amounts: a.amounts,
    costCenterId: p.cost_center_id,
    thirdPartyRef: sup.code,
    key: `payment-reversal:${paymentId}`,
  })
  if (ev) await send(scope, ev)
  await audit(scope, {
    action: 'procurement_payable.payment_reversed',
    entityType: 'procurement_payable',
    entityId: p.id,
    changes: {
      paidAmount: { from: money(c2(p.paid_amount)), to: money(paid) },
      status: { from: p.status, to: status },
    },
    metadata: { paymentId, reversalId, reason },
  })
  return { id: reversalId }
}

/** CONTRATO para as Finanças (11.7c): o fornecedor de um adiantamento (homologado é verificado por quem chama). */
export async function supplierForAdvance(scope: TenantScope, supplierId: string) {
  if (!isUuid(supplierId)) return null
  const r = (
    await scope.trx.rawQuery(
      `select s.id, s.status, s.partner_id, bp.code, bp.name from suppliers s
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where s.tenant_id = ? and s.id = ?`,
      [scope.context.tenantId, supplierId]
    )
  ).rows[0] as any
  if (!r) return null
  return {
    id: r.id as string,
    status: r.status as string,
    partnerId: r.partner_id as string,
    label: `${r.code} — ${r.name}`,
  }
}

/**
 * CONTRATO para as Finanças (11.7c, D-084): paga uma obrigação de compra com um adiantamento já pago ao fornecedor.
 * Nunca acima do saldo; regista um pagamento sem conta bancária, com a referência do adiantamento, ao câmbio do
 * adiantamento; grava o evento contabilístico `ADVANCE_APPLIED` (a obrigação sai ao câmbio da factura, o adiantamento
 * ao do dia em que foi pago; a diferença é ganho ou perda cambial).
 */
export async function settleProcurementPayableByAdvance(
  scope: TenantScope,
  payableId: string,
  input: { amount: string; advanceRef: string; advanceRate: string; reference: string },
  registeredBy: string
) {
  const t = scope.context.tenantId
  const p = (
    await scope.trx.rawQuery(
      `select * from procurement_payables where tenant_id = ? and id = ? for update`,
      [t, payableId]
    )
  ).rows[0] as any
  if (!p) throw ApiError.notFound()
  const amount = c2(input.amount)
  const balance = c2(p.amount) - c2(p.credited_amount) - c2(p.paid_amount)
  if (amount <= 0n || amount > balance)
    throw ApiError.conflict(
      'OVER_BALANCE',
      `O saldo em dívida é ${money(balance < 0n ? 0n : balance)}.`
    )
  const rate = r10(input.advanceRate)
  const ins = await scope.trx.rawQuery(
    `insert into procurement_payments (tenant_id, payable_id, bank_account_id, paid_on, amount, exchange_rate,
        amount_functional, reference, notes, advance_ref, created_by, updated_by)
     values (?, ?, null, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
    [
      t,
      p.id,
      today(),
      money(amount),
      scaledText(rate, 10),
      money(toFunctional(amount, rate)),
      input.reference.slice(0, 60),
      'Pago com adiantamento ao fornecedor',
      input.advanceRef,
      registeredBy,
      scope.context.userId,
    ] as never[]
  )
  const paymentId = (ins.rows[0] as { id: string }).id
  const paid = c2(p.paid_amount) + amount
  const status = payableStatus({ amount: c2(p.amount), credited: c2(p.credited_amount), paid })
  await scope.trx.rawQuery(
    `update procurement_payables set paid_amount = ?, status = ?, updated_by = ?, updated_at = now(),
        version = version + 1 where tenant_id = ? and id = ?`,
    [money(paid), status, scope.context.userId, t, p.id] as never[]
  )
  const sup = (
    await scope.trx.rawQuery(
      `select bp.code, i.number from purchase_invoices i join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where i.tenant_id = ? and i.id = ?`,
      [t, p.invoice_id]
    )
  ).rows[0] as any
  const a = paymentAmounts(amount, r10(p.exchange_rate), rate)
  const ev = await insertAccountingEvent(scope, {
    le: p.legal_entity_id,
    documentType: 'PAYMENT',
    documentId: paymentId,
    event: 'ADVANCE_APPLIED',
    ref: `${sup.number} ${input.reference} (adiantamento)`,
    occurredOn: today(),
    total: a.total,
    amounts: {
      payable: a.amounts.payable,
      advance: a.amounts.bank,
      fxLoss: a.amounts.fxLoss,
      fxGain: a.amounts.fxGain,
    },
    costCenterId: p.cost_center_id,
    thirdPartyRef: sup.code,
    key: `advance-applied:${paymentId}`,
  })
  if (ev) await send(scope, ev)
  await audit(scope, {
    action: 'procurement_payable.paid_by_advance',
    entityType: 'procurement_payable',
    entityId: p.id,
    changes: {
      paidAmount: { from: money(c2(p.paid_amount)), to: money(paid) },
      status: { from: p.status, to: status },
    },
    metadata: { paymentId, advanceRef: input.advanceRef },
  })
  return { id: paymentId, supplierId: p.supplier_id as string }
}

/** CONTRATO para as Finanças (11.7c): fornecedores homologados (para escolher a quem se adianta). */
export async function approvedSuppliers(scope: TenantScope) {
  return (
    (
      await scope.trx.rawQuery(
        `select s.id, bp.code, bp.name from suppliers s
           join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
          where s.tenant_id = ? and s.status = 'APPROVED' order by bp.code`,
        [scope.context.tenantId]
      )
    ).rows as any[]
  ).map((r) => ({ id: r.id as string, label: `${r.code} — ${r.name}` }))
}

/** Data com que uma linha do livro conta: a do documento, ou 1 de Janeiro do ano nas linhas antigas (D-087). */
const LEDGER_DATE = `coalesce(c.document_date, make_date(c.fiscal_year, 1, 1))`

/** Documento das Compras com realizado (factura ou nota de crédito validada) no período, para o orçamento. */
export interface ProcurementBudgetDocument {
  sourceType: 'INVOICE' | 'CREDIT_NOTE'
  sourceId: string
  ref: string | null
  date: string
  costCenterId: string
  /** Realizado do 9.10 (líquido na moeda funcional, negativo nas notas de crédito). */
  actual: string
  /** Parte que vai para gastos: serviços + diferenças de preço (com sinal), como o evento contabilístico a lança. */
  expensePart: string
  /** Parte de bens em stock: salda as recepções por facturar; só conta quando sai do armazém (D1a). */
  stockPart: string
  /** NONE (sem evento), PENDING, FAILED, DRAFTED, POSTED ou REVERSED (lançamento estornado). */
  accountingStatus: string
  entryId: string | null
  /** Ainda não está no razão: conta no orçamento como realizado em trânsito. */
  inTransit: boolean
}

/**
 * CONTRATO para as Finanças (11.9b, orçamento): facturas e notas de crédito validadas com centro de custo, por data do
 * documento, com a parte de gastos e a de stock tiradas dos montantes do próprio evento contabilístico (as mesmas, ao
 * cêntimo e na moeda funcional, que o motor lança). Em trânsito enquanto o evento não estiver lançado (sem evento,
 * PENDING, FAILED, DRAFTED) ou se o lançamento foi estornado: assim o disponível não sobe entre a validação e o
 * lançamento, nem conta duas vezes depois.
 */
export async function procurementBudgetDocuments(
  scope: TenantScope,
  legalEntityId: string,
  from: string,
  to: string
): Promise<ProcurementBudgetDocument[]> {
  const rows = (
    await scope.trx.rawQuery(
      `select c.source_type, c.source_id, max(c.source_ref) as ref, min(${LEDGER_DATE})::text as d, c.cost_center_id,
              sum(c.amount)::text as actual, e.amounts, e.status as e_status, pe.entry_id,
              je.status as je_status, je.reversed_by_id
         from procurement_commitments c
         left join procurement_accounting_events e on e.tenant_id = c.tenant_id and e.document_id = c.source_id
          and e.document_type = c.source_type
         left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
         left join journal_entries je on je.tenant_id = pe.tenant_id and je.id = pe.entry_id
        where c.tenant_id = ? and c.legal_entity_id = ? and c.kind = 'ACTUAL'
          and ${LEDGER_DATE} between ?::date and ?::date
        group by c.source_type, c.source_id, c.cost_center_id, e.amounts, e.status, pe.entry_id, je.status,
                 je.reversed_by_id
        order by min(${LEDGER_DATE}), max(c.source_ref)`,
      [scope.context.tenantId, legalEntityId, from, to]
    )
  ).rows as any[]
  return rows.map((r) => {
    const actual = c2(r.actual)
    const sign = r.source_type === 'CREDIT_NOTE' ? -1n : 1n
    const a = r.amounts as Record<string, string> | null
    // Sem evento (não devia acontecer): tudo conta como gasto, do lado prudente.
    const expense = a
      ? sign * (c2(a.services) + c2(a.priceVarianceUp) - c2(a.priceVarianceDown))
      : actual
    const stock = a ? sign * c2(a.goodsReceived) : 0n
    // O que decide é o lançamento estar no razão: um evento DRAFTED cujo rascunho alguém contabilizou na Contabilidade
    // já está no razão (contá-lo em trânsito seria duplicar); um lançamento estornado volta a estar em trânsito.
    const ledgerPosted = r.je_status === 'POSTED'
    const status = !r.e_status
      ? 'NONE'
      : ledgerPosted
        ? r.reversed_by_id
          ? 'REVERSED'
          : 'POSTED'
        : String(r.e_status)
    return {
      sourceType: r.source_type,
      sourceId: r.source_id,
      ref: r.ref ?? null,
      date: r.d,
      costCenterId: r.cost_center_id,
      actual: money(actual),
      expensePart: money(expense),
      stockPart: money(stock),
      accountingStatus: status,
      entryId: r.entry_id ?? null,
      inTransit: !(ledgerPosted && !r.reversed_by_id),
    }
  })
}

/**
 * CONTRATO para as Finanças (11.9b): comprometido em aberto (requisições aprovadas por encomendar + ordens emitidas por
 * facturar) por centro de custo e por mês da data do documento, entre duas datas. O valor de bens em stock fica
 * comprometido até à factura (D1a). Cêntimos na moeda funcional (texto).
 */
export async function procurementBudgetCommitments(
  scope: TenantScope,
  legalEntityId: string,
  from: string,
  to: string
) {
  const rows = (
    await scope.trx.rawQuery(
      `select c.cost_center_id, to_char(${LEDGER_DATE}, 'YYYY-MM-DD') as d, sum(c.amount)::text as amount
         from procurement_commitments c
        where c.tenant_id = ? and c.legal_entity_id = ? and c.kind = 'COMMITMENT'
          and ${LEDGER_DATE} between ?::date and ?::date
        group by c.cost_center_id, ${LEDGER_DATE} having sum(c.amount) <> 0`,
      [scope.context.tenantId, legalEntityId, from, to]
    )
  ).rows as any[]
  return rows.map((r) => ({
    costCenterId: r.cost_center_id as string,
    date: r.d as string,
    amount: r.amount as string,
  }))
}

/** CONTRATO para as Finanças (11.9): consumo das Compras por centro de custo entre duas datas (comprometido + trânsito). */
export async function procurementBudgetConsumption(
  scope: TenantScope,
  legalEntityId: string,
  from: string,
  to: string
) {
  const out = new Map<string, { committed: string; inTransit: string }>()
  const acc = new Map<string, { committed: bigint; inTransit: bigint }>()
  const get = (cc: string) => {
    let x = acc.get(cc)
    if (!x) acc.set(cc, (x = { committed: 0n, inTransit: 0n }))
    return x
  }
  for (const c of await procurementBudgetCommitments(scope, legalEntityId, from, to))
    get(c.costCenterId).committed += c2(c.amount)
  for (const d of await procurementBudgetDocuments(scope, legalEntityId, from, to))
    if (d.inTransit) get(d.costCenterId).inTransit += c2(d.expensePart)
  for (const [cc, x] of acc)
    out.set(cc, { committed: money(x.committed), inTransit: money(x.inTransit) })
  return out
}

/**
 * CONTRATO para as Finanças (11.10a, previsão de tesouraria): ordens emitidas e aprovadas ainda por facturar, uma
 * entrada por ordem com a parte por facturar (quantidade − facturada − cancelada) do total com imposto de cada linha,
 * na moeda da ordem; data = data prevista da linha (ou da ordem, ou a da ordem) + prazo da ordem ou do fornecedor.
 * Ordens canceladas, por emitir ou em revisão não emitida contam pelo que está emitido. Cêntimos (texto).
 */
export async function procurementForecastOrders(scope: TenantScope, legalEntityId: string) {
  const rows = (
    await scope.trx.rawQuery(
      `select o.id, o.number, o.currency, o.order_date::text as od, o.expected_date::text as oe,
              coalesce(o.payment_terms_days, s.payment_terms_days, 0) as terms, bp.name as party,
              l.expected_date::text as le, l.quantity, l.invoiced_quantity, l.cancelled_quantity, l.total_amount
         from purchase_orders o
         join purchase_order_lines l on l.tenant_id = o.tenant_id and l.order_id = o.id
         join suppliers s on s.tenant_id = o.tenant_id and s.id = o.supplier_id
         join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
        where o.tenant_id = ? and o.legal_entity_id = ? and o.issued_revision is not null
          and o.approval_status = 'APPROVED' and o.invoice_status <> 'INVOICED'`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows as any[]
  const addDays = (date: string, days: number) => {
    const d = new Date(`${date}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + days)
    return d.toISOString().slice(0, 10)
  }
  const out = new Map<
    string,
    { orderId: string; ref: string; party: string; currency: string; date: string; amount: bigint }
  >()
  for (const r of rows) {
    const qty = q6(r.quantity)
    const open = qty - q6(r.invoiced_quantity) - q6(r.cancelled_quantity)
    if (qty <= 0n || open <= 0n) continue
    const share = orderValueFor(c2(r.total_amount), qty, open)
    const date = addDays(r.le ?? r.oe ?? r.od, Number(r.terms))
    // Uma entrada por ordem e data de pagamento prevista.
    const k = `${r.id}|${date}`
    const acc = out.get(k) ?? {
      orderId: r.id,
      ref: r.number ?? '',
      party: r.party,
      currency: String(r.currency).trim(),
      date,
      amount: 0n,
    }
    acc.amount += share
    out.set(k, acc)
  }
  return [...out.values()]
    .filter((x) => x.amount > 0n)
    .map((x) => ({ ...x, amount: money(x.amount) }))
}
