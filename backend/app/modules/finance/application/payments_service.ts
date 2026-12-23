import { createHash } from 'node:crypto'
import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { customerOfPartner, settleSalesReceipt } from '#modules/sales/index'
import { settleProcurementPayable } from '#modules/procurement/index'
import { settlePayrollObligation } from '#modules/hr/index'
import { syncTitles } from '#modules/finance/application/titles_service'
import {
  functionalRateText,
  recordTreasuryEvent,
} from '#modules/finance/application/treasury_service'
import { dbCents, money, requestContent } from '#modules/finance/domain/treasury'
import { normalizePayment, partyKey } from '#modules/finance/domain/payments'
import { latestReversal } from '#modules/finance/application/payment_reversals_service'

/*
 * Pagamentos e recebimentos (Prompt 11, bloco 11.3). Permissões no âmbito da entidade legal:
 * - `finance.payments.read` consulta;
 * - `finance.payments.manage` regista (pendente) e cancela pendentes;
 * - `finance.payments.confirm` executa o que outra pessoa registou.
 *
 * Registo ≠ execução. Na execução, tudo na mesma transacção:
 * - cada título é liquidado na origem pelo contrato (recibo nas Vendas, pagamento nas Compras, pagamento no RH), com as
 *   regras de lá (nunca acima do saldo, moeda e conta, câmbio do dia) e o evento contabilístico de lá;
 * - a conta financeira move-se (movimento `SETTLEMENT`, já confirmado; sem evento próprio, para não lançar duas vezes);
 * - a carteira é sincronizada.
 * Se a origem recusar, nada fica feito. Sem sobrepagamento: as afectações nunca passam o em aberto, e o excedente de
 * um recebimento só existe se for aceite como adiantamento do cliente.
 */

const today = () => new Date().toISOString().slice(0, 10)
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const hash = (v: unknown) => createHash('sha256').update(requestContent(v)).digest('hex')
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.payments.read'),
    manage: await permissionScope(scope, 'finance.payments.manage'),
    confirm: await permissionScope(scope, 'finance.payments.confirm'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) =>
  covers(s.read, le) || covers(s.manage, le) || covers(s.confirm, le)
function visible(s: Scopes) {
  const all = [s.read, s.manage, s.confirm]
  if (all.some((x) => x.tenant)) return null
  return [...new Set(all.flatMap((x) => [...x.legalEntityIds]))]
}

const openOf = (t: any) => dbCents(t.amount) + dbCents(t.adjustments) - dbCents(t.settled)

// ---------------------------------------------------------------- definições por entidade

/** As liquidações desta entidade fazem-se nas Finanças? (o verificador que as origens consultam) */
export async function settlementInFinance(scope: TenantScope, legalEntityId: string) {
  const r = (
    await scope.trx.rawQuery(
      `select settlement_in_finance from finance_settings where tenant_id = ? and legal_entity_id = ?`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows[0] as any
  return !!r?.settlement_in_finance
}

export class FinanceSettingsService {
  list(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await permissionScope(scope, 'finance.accounts.manage')
      const r = await permissionScope(scope, 'finance.accounts.read')
      const t = context.tenantId
      const rows = (
        await scope.trx.rawQuery(
          `select le.id, le.code, le.legal_name, f.settlement_in_finance, f.version from legal_entities le
             left join finance_settings f on f.tenant_id = le.tenant_id and f.legal_entity_id = le.id
            where le.tenant_id = ? order by le.code`,
          [t]
        )
      ).rows as any[]
      const out = rows
        .filter((x) => covers(s, x.id) || covers(r, x.id))
        .map((x) => ({
          legalEntity: { id: x.id as string, code: x.code as string, name: x.legal_name as string },
          settlementInFinance: !!x.settlement_in_finance,
          version: x.version === null ? 0 : Number(x.version),
          canManage: covers(s, x.id),
        }))
      if (!out.length) throw denied('Não pode consultar as definições das Finanças.')
      return out
    })
  }

  /** Passar (ou não) as liquidações de uma entidade para as Finanças. */
  set(context: TenantContext, legalEntityId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(legalEntityId)) throw ApiError.notFound()
      const t = context.tenantId
      const le = (
        await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ? and id = ?`, [
          t,
          legalEntityId,
        ])
      ).rows[0]
      if (!le) throw ApiError.notFound()
      if (!covers(await permissionScope(scope, 'finance.accounts.manage'), legalEntityId))
        throw denied('Não gere as definições das Finanças desta entidade.')
      if (typeof raw.settlementInFinance !== 'boolean')
        fail([{ path: 'settlementInFinance', code: 'REQUIRED', message: 'Sim ou não.' }])
      // A linha nasce antes do bloqueio (D-072).
      const inserted = (
        await scope.trx.rawQuery(
          `insert into finance_settings (tenant_id, legal_entity_id, created_by, updated_by) values (?, ?, ?, ?)
           on conflict (tenant_id, legal_entity_id) do nothing returning id`,
          [t, legalEntityId, context.userId, context.userId]
        )
      ).rows.length
      const cur = (
        await scope.trx.rawQuery(
          `select * from finance_settings where tenant_id = ? and legal_entity_id = ? for update`,
          [t, legalEntityId]
        )
      ).rows[0] as any
      if (!inserted && Number(raw.expectedVersion) !== Number(cur.version))
        throw ApiError.versionConflict(Number(cur.version))
      await scope.trx.rawQuery(
        `update finance_settings set settlement_in_finance = ?, version = version + ${inserted ? 0 : 1},
            updated_at = now(), updated_by = ? where tenant_id = ? and legal_entity_id = ?`,
        [raw.settlementInFinance, context.userId, t, legalEntityId] as never[]
      )
      await audit(scope, {
        action: 'finance_settings.updated',
        entityType: 'legal_entity',
        entityId: legalEntityId,
        changes: {
          settlementInFinance: { from: !!cur.settlement_in_finance, to: raw.settlementInFinance },
        },
      })
      return { legalEntityId, settlementInFinance: raw.settlementInFinance as boolean }
    })
  }
}

// ---------------------------------------------------------------- vistas

const PAYMENT_SELECT = `select p.*, p.value_date::text as vd, a.code as acc_code, a.name as acc_name, a.kind as acc_kind,
    le.code as le_code, cu.full_name as creator, fu.full_name as confirmer
  from finance_payments p
  join financial_accounts a on a.tenant_id = p.tenant_id and a.id = p.financial_account_id
  join legal_entities le on le.tenant_id = p.tenant_id and le.id = p.legal_entity_id
  left join users cu on cu.id = p.created_by
  left join users fu on fu.id = p.confirmed_by`

function paymentView(p: any, s?: Scopes, me?: string | null) {
  const pending = p.status === 'PENDING'
  return {
    id: p.id as string,
    version: Number(p.version),
    legalEntity: { id: p.legal_entity_id as string, code: p.le_code as string },
    direction: p.direction as 'IN' | 'OUT',
    account: {
      id: p.financial_account_id as string,
      code: p.acc_code as string,
      name: p.acc_name as string,
      kind: p.acc_kind as string,
    },
    partnerId: (p.partner_id as string) ?? null,
    party: p.party_label as string,
    currency: String(p.currency).trim(),
    amount: money(dbCents(p.amount)),
    advance: money(dbCents(p.advance)),
    valueDate: p.vd as string,
    method: p.method as string,
    reference: (p.reference as string) ?? null,
    notes: (p.notes as string) ?? null,
    status: p.status as string,
    createdBy: (p.creator as string) ?? null,
    createdAt: new Date(p.created_at).toISOString(),
    confirmedBy: (p.confirmer as string) ?? null,
    confirmedAt: p.confirmed_at ? new Date(p.confirmed_at).toISOString() : null,
    decisionReason: (p.decision_reason as string) ?? null,
    treasuryTransactionId: (p.treasury_transaction_id as string) ?? null,
    can: s
      ? {
          confirm: pending && covers(s.confirm, p.legal_entity_id) && p.created_by !== me,
          cancel:
            pending &&
            (covers(s.manage, p.legal_entity_id) || covers(s.confirm, p.legal_entity_id)),
        }
      : undefined,
  }
}

async function detail(scope: TenantScope, id: string, s: Scopes) {
  const t = scope.context.tenantId
  const p = (
    await scope.trx.rawQuery(`${PAYMENT_SELECT} where p.tenant_id = ? and p.id = ?`, [t, id])
  ).rows[0] as any
  if (!p || !canRead(s, p.legal_entity_id)) throw ApiError.notFound()
  const allocations = (
    await scope.trx.rawQuery(
      `select x.*, ti.origin_type, ti.origin_id, ti.origin_ref, ti.amount as t_amount, ti.adjustments, ti.settled
         from finance_payment_allocations x join finance_titles ti on ti.tenant_id = x.tenant_id and ti.id = x.title_id
        where x.tenant_id = ? and x.payment_id = ? order by ti.due_date, ti.origin_ref`,
      [t, id]
    )
  ).rows as any[]
  const rev = await latestReversal(scope, id)
  const adv = (
    await scope.trx.rawQuery(
      `select id, status, amount, applied from finance_supplier_advances where tenant_id = ? and payment_id = ?`,
      [t, id]
    )
  ).rows[0] as any
  return {
    ...paymentView(p, s, scope.context.userId),
    supplierAdvance: adv
      ? {
          id: adv.id as string,
          status: adv.status as string,
          applied: money(dbCents(adv.applied)),
          balance: money(dbCents(adv.amount) - dbCents(adv.applied)),
        }
      : null,
    isSupplierAdvance: !!p.supplier_id,
    reversal: rev.reversal,
    canRequestReversal: rev.canRequest(p),
    allocations: allocations.map((x) => ({
      titleId: x.title_id as string,
      originType: x.origin_type as string,
      originId: x.origin_id as string,
      originRef: x.origin_ref as string,
      amount: money(dbCents(x.amount)),
      titleOpen: money(
        openOf({ amount: x.t_amount, adjustments: x.adjustments, settled: x.settled })
      ),
      originSettlementId: (x.origin_settlement_id as string) ?? null,
    })),
  }
}

// ---------------------------------------------------------------- serviço

/**
 * Cria um pagamento pendente (títulos verificados contra a carteira sincronizada). Chamado pelo registo individual e
 * pelos lotes (11.4), depois das permissões verificadas por quem chama.
 */
export async function createPaymentIn(
  scope: TenantScope,
  v: ReturnType<typeof normalizePayment>,
  a: any,
  content: string,
  createdBy: string
) {
  const currency = String(a.currency).trim()
  await syncTitles(scope, [a.legal_entity_id])
  const titles = await checkTitles(scope, v, a, currency)
  const t = scope.context.tenantId
  const first = titles[0]
  const id = (
    (
      await scope.trx.rawQuery(
        `insert into finance_payments (tenant_id, legal_entity_id, direction, financial_account_id, partner_id, party_label,
            currency, amount, advance, value_date, method, reference, notes, request_key, request_hash, created_by, updated_by)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
        [
          t,
          a.legal_entity_id,
          v.direction,
          a.id,
          first.partner_id,
          first.party_label,
          currency,
          money(v.amount),
          money(v.advance),
          v.valueDate,
          v.method,
          v.reference,
          v.notes,
          v.key,
          content,
          createdBy,
          createdBy,
        ] as never[]
      )
    ).rows[0] as any
  ).id as string
  for (const x of v.allocations)
    await scope.trx.rawQuery(
      `insert into finance_payment_allocations (tenant_id, payment_id, title_id, amount, created_by, updated_by)
       values (?, ?, ?, ?, ?, ?)`,
      [t, id, x.titleId, money(x.amount), createdBy, createdBy] as never[]
    )
  await audit(scope, {
    action:
      v.direction === 'IN' ? 'finance_payment.receipt_registered' : 'finance_payment.registered',
    entityType: 'finance_payment',
    entityId: id,
    metadata: {
      amount: money(v.amount),
      currency,
      titles: v.allocations.length,
      advance: money(v.advance),
    },
  })
  return id
}

/**
 * Executa um pagamento pendente já bloqueado (`p`), com as permissões e a segregação verificadas por quem chama:
 * liquida cada título na origem, move a conta e sincroniza a carteira. Tudo ou nada (quem chama decide se a falha
 * desfaz a transacção ou só um savepoint, como nos lotes).
 */
export async function executePaymentIn(scope: TenantScope, p: any) {
  const t = scope.context.tenantId
  const id = p.id as string
  const a = (
    await scope.trx.rawQuery(
      `select * from financial_accounts where tenant_id = ? and id = ? for update`,
      [t, p.financial_account_id]
    )
  ).rows[0] as any
  if (a.status !== 'ACTIVE') throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
  const amount = dbCents(p.amount)
  if (p.direction === 'OUT' && !a.allow_negative && dbCents(a.balance) < amount)
    throw ApiError.conflict(
      'INSUFFICIENT_FUNDS',
      `Saldo insuficiente em ${a.code}: ${money(dbCents(a.balance))} ${String(a.currency).trim()}.`
    )
  let session: string | null = null
  if (a.kind === 'CASH') {
    const ss = (
      await scope.trx.rawQuery(
        `select id from cash_sessions where tenant_id = ? and financial_account_id = ? and status = 'OPEN'`,
        [t, a.id]
      )
    ).rows[0] as any
    if (!ss) throw ApiError.conflict('CASH_CLOSED', `A caixa ${a.code} não tem sessão aberta.`)
    session = ss.id
  }
  // A carteira em dia antes de verificar o em aberto (bloqueado até ao fim).
  await syncTitles(scope, [p.legal_entity_id])
  const allocations = (
    await scope.trx.rawQuery(
      `select x.id, x.amount, ti.id as title_id, ti.origin_type, ti.origin_id, ti.origin_ref, ti.partner_id,
              ti.amount as t_amount, ti.adjustments, ti.settled
         from finance_payment_allocations x join finance_titles ti on ti.tenant_id = x.tenant_id and ti.id = x.title_id
        where x.tenant_id = ? and x.payment_id = ? order by ti.id for update of ti`,
      [t, id]
    )
  ).rows as any[]
  const over: ErrorDetail[] = []
  for (const x of allocations)
    if (
      dbCents(x.amount) >
      openOf({ amount: x.t_amount, adjustments: x.adjustments, settled: x.settled })
    )
      over.push({
        path: 'allocations',
        code: 'OVER_PAYMENT',
        message: `${x.origin_ref} só tem ${money(openOf({ amount: x.t_amount, adjustments: x.adjustments, settled: x.settled }))} em aberto.`,
      })
  if (over.length)
    throw new ApiError(409, 'OVER_PAYMENT', over.map((o) => o.message).join(' '), over)
  // Liquidação nas origens.
  const bank = a.kind === 'BANK' ? (a.bank_account_id as string) : null
  const reg = p.created_by as string
  const sales = allocations.filter((x) => x.origin_type === 'SALES_INVOICE')
  if (sales.length) {
    const customerId = await customerOfPartner(scope, sales[0].partner_id)
    if (!customerId) throw ApiError.conflict('NO_CUSTOMER', 'O terceiro não é cliente.')
    const r = await settleSalesReceipt(
      scope,
      {
        requestKey: `finance:${id}`,
        legalEntityId: p.legal_entity_id,
        customerId,
        currency: String(p.currency).trim(),
        amount: money(amount),
        method: p.method,
        bankAccountId: bank,
        reference: p.reference,
        receivedDate: day(p.value_date),
        allocations: sales.map((x) => ({
          invoiceId: x.origin_id,
          amount: money(dbCents(x.amount)),
        })),
      },
      reg
    )
    for (const x of sales) await linkOrigin(scope, x.id, r.id)
  }
  for (const x of allocations.filter((y) => y.origin_type === 'PROCUREMENT_INVOICE')) {
    if (!bank)
      throw ApiError.conflict(
        'BANK_REQUIRED',
        'As facturas de fornecedores pagam-se de uma conta bancária (as Compras exigem a conta).'
      )
    const r = await settleProcurementPayable(
      scope,
      x.origin_id,
      {
        amount: money(dbCents(x.amount)),
        paidOn: day(p.value_date),
        bankAccountId: bank,
        reference: p.reference,
      },
      reg
    )
    await linkOrigin(scope, x.id, r.id)
  }
  for (const x of allocations.filter((y) => y.origin_type === 'PAYROLL_OBLIGATION')) {
    const r = await settlePayrollObligation(
      scope,
      x.origin_id,
      {
        amount: money(dbCents(x.amount)),
        paidOn: day(p.value_date),
        reference: p.reference,
        bankAccountId: bank,
      },
      reg
    )
    await linkOrigin(scope, x.id, r.id)
  }
  // Movimento da conta: já confirmado (a execução é a confirmação); sem evento próprio.
  const tx = (
    await scope.trx.rawQuery(
      `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, cash_session_id, direction, kind,
          amount, currency, value_date, reference, description, counterparty, payment_id, status, confirmed_by, confirmed_at,
          created_by, updated_by)
       values (?, ?, ?, ?, ?, 'SETTLEMENT', ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, now(), ?, ?) returning id`,
      [
        t,
        p.legal_entity_id,
        a.id,
        session,
        p.direction,
        money(amount),
        p.currency,
        day(p.value_date),
        p.reference,
        `${p.direction === 'IN' ? 'Recebimento de' : 'Pagamento a'} ${p.party_label}`.slice(0, 300),
        String(p.party_label).slice(0, 160),
        id,
        scope.context.userId,
        reg,
        scope.context.userId,
      ] as never[]
    )
  ).rows[0] as any
  await scope.trx.rawQuery(
    `update finance_payments set status = 'CONFIRMED', confirmed_by = ?, confirmed_at = now(), treasury_transaction_id = ?,
        version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
    [scope.context.userId, tx.id, scope.context.userId, t, id] as never[]
  )
  // Adiantamento a fornecedor (11.7c): o saldo nasce com o câmbio do dia; o evento é das Finanças (não há origem).
  if (p.supplier_id) {
    await scope.trx.rawQuery(
      `insert into finance_supplier_advances (tenant_id, legal_entity_id, supplier_id, payment_id, currency, amount,
          exchange_rate, created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        t,
        p.legal_entity_id,
        p.supplier_id,
        id,
        p.currency,
        money(amount),
        await functionalRateText(scope, p.legal_entity_id, String(p.currency), day(p.value_date)),
        reg,
        scope.context.userId,
      ] as never[]
    )
    await recordTreasuryEvent(
      scope,
      tx.id,
      `${p.party_label} ${p.reference ?? ''}`.trim(),
      'SUPPLIER_ADVANCE'
    )
  }
  await syncTitles(scope, [p.legal_entity_id])
  await audit(scope, {
    action: p.direction === 'IN' ? 'finance_payment.receipt_executed' : 'finance_payment.executed',
    entityType: 'finance_payment',
    entityId: id,
    metadata: {
      amount: money(amount),
      titles: allocations.length,
      treasuryTransactionId: tx.id,
    },
  })
}

export class FinancePaymentService {
  list(
    context: TenantContext,
    f: {
      direction?: string
      status?: string
      legalEntityId?: string
      accountId?: string
      q?: string
      limit: number
      offset: number
    }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar pagamentos.')
      const params: unknown[] = [context.tenantId]
      let where = 'p.tenant_id = ?'
      if (les !== null) {
        where += ` and p.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      if (f.direction) ((where += ' and p.direction = ?'), params.push(f.direction))
      if (f.status) ((where += ' and p.status = ?'), params.push(f.status))
      if (f.legalEntityId && isUuid(f.legalEntityId))
        ((where += ' and p.legal_entity_id = ?'), params.push(f.legalEntityId))
      if (f.accountId && isUuid(f.accountId))
        ((where += ' and p.financial_account_id = ?'), params.push(f.accountId))
      if (f.q) {
        const like = `%${f.q.toLowerCase()}%`
        where += " and (lower(p.party_label) like ? or lower(coalesce(p.reference, '')) like ?)"
        params.push(like, like)
      }
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_payments p where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${PAYMENT_SELECT} where ${where} order by p.value_date desc, p.created_at desc, p.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((p) => paymentView(p)) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      return detail(scope, id, await scopesOf(scope))
    })
  }

  /** Entidades e contas activas onde quem pede pode registar pagamentos e recebimentos. */
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar pagamentos.')
      const t = context.tenantId
      const entities = (
        await scope.trx.rawQuery(
          `select id, code, legal_name from legal_entities where tenant_id = ? order by code`,
          [t]
        )
      ).rows as any[]
      const accounts = (
        await scope.trx.rawQuery(
          `select id, legal_entity_id, kind, code, name, currency, balance from financial_accounts
            where tenant_id = ? and status = 'ACTIVE' order by kind, code`,
          [t]
        )
      ).rows as any[]
      return {
        legalEntities: entities
          .filter((e) => canRead(s, e.id))
          .map((e) => ({
            id: e.id as string,
            code: e.code as string,
            name: e.legal_name as string,
            canRegister: covers(s.manage, e.id),
          })),
        accounts: accounts
          .filter((a) => covers(s.manage, a.legal_entity_id))
          .map((a) => ({
            id: a.id as string,
            legalEntityId: a.legal_entity_id as string,
            kind: a.kind as string,
            code: a.code as string,
            name: a.name as string,
            currency: String(a.currency).trim(),
            balance: money(dbCents(a.balance)),
          })),
      }
    })
  }

  /** Títulos em aberto que um pagamento (saída) ou recebimento (entrada) pode liquidar, numa entidade. */
  openTitles(
    context: TenantContext,
    f: { legalEntityId: string; direction: string; partnerId?: string }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      if (!isUuid(f.legalEntityId) || !canRead(s, f.legalEntityId)) throw ApiError.notFound()
      // Entidade de outra empresa (ou inexistente): não existe para quem pede.
      const le = (
        await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ? and id = ?`, [
          context.tenantId,
          f.legalEntityId,
        ])
      ).rows[0]
      if (!le) throw ApiError.notFound()
      await syncTitles(scope, [f.legalEntityId])
      const params: unknown[] = [
        context.tenantId,
        f.legalEntityId,
        f.direction === 'IN' ? 'RECEIVABLE' : 'PAYABLE',
      ]
      let where = `tenant_id = ? and legal_entity_id = ? and kind = ? and status = 'OPEN'`
      if (f.partnerId && isUuid(f.partnerId))
        ((where += ' and partner_id = ?'), params.push(f.partnerId))
      const rows = (
        await scope.trx.rawQuery(
          `select * from finance_titles where ${where} order by party_label, due_date, origin_ref`,
          params as never[]
        )
      ).rows as any[]
      return rows.map((t) => ({
        id: t.id as string,
        originType: t.origin_type as string,
        originRef: t.origin_ref as string,
        partnerId: (t.partner_id as string) ?? null,
        party: t.party_label as string,
        partyKey: partyKey(t),
        currency: String(t.currency).trim(),
        dueDate: day(t.due_date),
        open: money(openOf(t)),
      }))
    })
  }

  /** Registar (pendente). */
  register(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const v = normalizePayment(raw, today())
      fail(v.issues)
      const t = context.tenantId
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        `${t}:payment:${v.key}`,
      ])
      const content = hash([
        v.accountId,
        v.direction,
        v.method,
        money(v.amount),
        money(v.advance),
        v.valueDate,
        v.reference,
        v.notes,
        v.allocations.map((a) => [a.titleId, money(a.amount)]),
      ])
      const s = await scopesOf(scope)
      const prev = (
        await scope.trx.rawQuery(
          `select id, request_hash, legal_entity_id from finance_payments where tenant_id = ? and request_key = ?`,
          [t, v.key]
        )
      ).rows[0] as any
      if (prev) {
        if (!canRead(s, prev.legal_entity_id)) throw ApiError.notFound()
        if (prev.request_hash !== content)
          throw ApiError.conflict(
            'IDEMPOTENCY_MISMATCH',
            'Esta chave já foi usada num pedido diferente.'
          )
        return detail(scope, prev.id, s)
      }
      const a = (
        await scope.trx.rawQuery(
          `select * from financial_accounts where tenant_id = ? and id = ?`,
          [t, v.accountId]
        )
      ).rows[0] as any
      if (!a || !canRead(s, a.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, a.legal_entity_id))
        throw denied('Não regista pagamentos nem recebimentos desta entidade.')
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
      const id = await createPaymentIn(scope, v, a, content, context.userId!)
      return detail(scope, id, s)
    })
  }

  /** Executar (outra pessoa): liquida nas origens, move a conta e sincroniza a carteira — tudo ou nada. */
  confirm(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const t = context.tenantId
      const p = (
        await scope.trx.rawQuery(
          `select * from finance_payments where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      const s = await scopesOf(scope)
      if (!p || !canRead(s, p.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.confirm, p.legal_entity_id))
        throw denied('Não executa pagamentos nem recebimentos desta entidade.')
      if (p.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'Só um pagamento pendente se executa.')
      if (Number(raw.expectedVersion) !== Number(p.version))
        throw ApiError.versionConflict(Number(p.version))
      if (p.created_by === context.userId)
        throw ApiError.conflict('SELF_CONFIRMATION', 'Quem registou o pagamento não o executa.')
      await executePaymentIn(scope, p)
      return detail(scope, id, s)
    })
  }

  cancel(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const t = context.tenantId
      const p = (
        await scope.trx.rawQuery(
          `select * from finance_payments where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      const s = await scopesOf(scope)
      if (!p || !canRead(s, p.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, p.legal_entity_id) && !covers(s.confirm, p.legal_entity_id))
        throw denied('Não gere pagamentos desta entidade.')
      const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 300) : ''
      if (reason.length < 5)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      if (p.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'Só um pagamento pendente se cancela.')
      if (Number(raw.expectedVersion) !== Number(p.version))
        throw ApiError.versionConflict(Number(p.version))
      await scope.trx.rawQuery(
        `update finance_payments set status = 'CANCELLED', decision_reason = ?, version = version + 1, updated_at = now(),
            updated_by = ? where tenant_id = ? and id = ?`,
        [reason, context.userId, t, id] as never[]
      )
      await audit(scope, {
        action: 'finance_payment.cancelled',
        entityType: 'finance_payment',
        entityId: id,
        metadata: { reason },
      })
      return detail(scope, id, s)
    })
  }
}

async function linkOrigin(scope: TenantScope, allocationId: string, originId: string) {
  await scope.trx.rawQuery(
    `update finance_payment_allocations set origin_settlement_id = ?, version = version + 1, updated_at = now(), updated_by = ?
      where tenant_id = ? and id = ?`,
    [originId, scope.context.userId, scope.context.tenantId, allocationId] as never[]
  )
}

/**
 * Títulos de um pagamento: da mesma entidade da conta, do tipo do sentido (recebimento → a receber, pagamento → a
 * pagar), em aberto, na moeda da conta, da mesma contraparte, cada afectação ≤ ao em aberto. O adiantamento só existe
 * em recebimentos de facturas de venda; as facturas de fornecedores pagam-se de contas bancárias.
 */
async function checkTitles(
  scope: TenantScope,
  v: ReturnType<typeof normalizePayment>,
  a: any,
  currency: string
) {
  const issues: ErrorDetail[] = []
  const rows: any[] = []
  for (const [i, x] of v.allocations.entries()) {
    const ti = (
      await scope.trx.rawQuery(`select * from finance_titles where tenant_id = ? and id = ?`, [
        scope.context.tenantId,
        x.titleId,
      ])
    ).rows[0] as any
    const path = `allocations.${i}.titleId`
    if (!ti || ti.legal_entity_id !== a.legal_entity_id) {
      issues.push({ path, code: 'NOT_FOUND', message: 'Título desta entidade.' })
      continue
    }
    if (ti.kind !== (v.direction === 'IN' ? 'RECEIVABLE' : 'PAYABLE'))
      issues.push({
        path,
        code: 'KIND',
        message:
          v.direction === 'IN'
            ? 'Um recebimento liquida títulos a receber.'
            : 'Um pagamento liquida títulos a pagar.',
      })
    else if (String(ti.currency).trim() !== currency)
      issues.push({
        path,
        code: 'CURRENCY_MISMATCH',
        message: `O título é em ${String(ti.currency).trim()}; a conta em ${currency}.`,
      })
    else if (x.amount > openOf(ti))
      issues.push({
        path: `allocations.${i}.amount`,
        code: 'OVER_PAYMENT',
        message: `${ti.origin_ref} só tem ${money(openOf(ti) > 0n ? openOf(ti) : 0n)} em aberto.`,
      })
    if (rows.length && partyKey(rows[0]) !== partyKey(ti))
      issues.push({
        path,
        code: 'OTHER_PARTY',
        message: 'Todos os títulos têm de ser da mesma contraparte.',
      })
    if (ti.origin_type === 'PROCUREMENT_INVOICE' && a.kind !== 'BANK')
      issues.push({
        path,
        code: 'BANK_REQUIRED',
        message: 'As facturas de fornecedores pagam-se de uma conta bancária.',
      })
    rows.push(ti)
  }
  if (v.advance > 0n && rows.some((ti) => ti.origin_type !== 'SALES_INVOICE'))
    issues.push({
      path: 'amount',
      code: 'ADVANCE_NOT_ALLOWED',
      message: 'Só um recebimento de clientes pode ficar com adiantamento.',
    })
  if (v.method === 'TRANSFER' && a.kind !== 'BANK')
    issues.push({
      path: 'method',
      code: 'BANK_REQUIRED',
      message: 'Uma transferência é numa conta bancária.',
    })
  fail(issues)
  return rows
}
