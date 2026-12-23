import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { reverseSalesReceipt } from '#modules/sales/index'
import { reverseProcurementPayment } from '#modules/procurement/index'
import { reversePayrollPayment } from '#modules/hr/index'
import { syncTitles } from '#modules/finance/application/titles_service'
import { recordTreasuryEvent } from '#modules/finance/application/treasury_service'
import { dbCents, money, reasonOf, requestKey } from '#modules/finance/domain/treasury'

/*
 * Estorno de pagamentos e recebimentos executados (Prompt 11, bloco 11.7a, D-082). Permissões no âmbito da entidade:
 * - `finance.payments.manage` pede o estorno (com motivo) e anula o próprio pedido pendente;
 * - `finance.payments.reverse` executa ou recusa o pedido de outra pessoa (nunca o próprio).
 *
 * Executar, tudo na mesma transacção (tudo ou nada):
 * - cada liquidação é desfeita na origem pelos contratos (recibo anulado nas Vendas, pagamento negativo nas Compras e
 *   nos salários), com o evento contabilístico de estorno de lá;
 * - a conta recebe o contra-movimento do movimento `SETTLEMENT` (confirmado, sem evento próprio: as origens lançam);
 * - o pagamento passa a estornado e a carteira é sincronizada (os títulos voltam a ficar em aberto).
 * Um pedido activo (pendente ou executado) por pagamento; um contra-movimento por movimento (índices únicos).
 */

const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const today = () => new Date().toISOString().slice(0, 10)

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.payments.read'),
    manage: await permissionScope(scope, 'finance.payments.manage'),
    confirm: await permissionScope(scope, 'finance.payments.confirm'),
    reverse: await permissionScope(scope, 'finance.payments.reverse'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) =>
  covers(s.read, le) || covers(s.manage, le) || covers(s.confirm, le) || covers(s.reverse, le)
function visible(s: Scopes) {
  const all = [s.read, s.manage, s.confirm, s.reverse]
  if (all.some((x) => x.tenant)) return null
  return [...new Set(all.flatMap((x) => [...x.legalEntityIds]))]
}

const SELECT = `select r.*, p.direction, p.amount, p.currency, p.party_label, p.reference as p_reference, p.status as p_status,
    a.code as acc_code, a.name as acc_name, cu.full_name as requester, du.full_name as decider
  from finance_payment_reversals r
  join finance_payments p on p.tenant_id = r.tenant_id and p.id = r.payment_id
  join financial_accounts a on a.tenant_id = p.tenant_id and a.id = p.financial_account_id
  left join users cu on cu.id = r.created_by
  left join users du on du.id = r.decided_by`

export function reversalView(r: any, s: Scopes | null, me: string) {
  const pending = r.status === 'PENDING'
  return {
    id: r.id as string,
    version: Number(r.version),
    legalEntityId: r.legal_entity_id as string,
    payment: {
      id: r.payment_id as string,
      direction: r.direction as string,
      amount: money(dbCents(r.amount)),
      currency: String(r.currency).trim(),
      partyLabel: r.party_label as string,
      reference: (r.p_reference as string) ?? null,
      status: r.p_status as string,
      account: { code: r.acc_code as string, name: r.acc_name as string },
    },
    reason: r.reason as string,
    status: r.status as string,
    requestedBy: (r.requester as string) ?? null,
    requestedAt: new Date(r.created_at).toISOString(),
    decidedBy: (r.decider as string) ?? null,
    decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    decisionReason: (r.decision_reason as string) ?? null,
    treasuryTransactionId: (r.treasury_transaction_id as string) ?? null,
    can: s
      ? {
          execute: pending && covers(s.reverse, r.legal_entity_id) && r.created_by !== me,
          reject: pending && covers(s.reverse, r.legal_entity_id) && r.created_by !== me,
          cancel: pending && r.created_by === me,
        }
      : undefined,
  }
}

async function detail(scope: TenantScope, id: string, s: Scopes) {
  const r = (
    await scope.trx.rawQuery(`${SELECT} where r.tenant_id = ? and r.id = ?`, [
      scope.context.tenantId,
      id,
    ])
  ).rows[0] as any
  if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
  return reversalView(r, s, scope.context.userId)
}

/** O último pedido de estorno de um pagamento (para a ficha do pagamento). */
export async function latestReversal(scope: TenantScope, paymentId: string) {
  const s = await scopesOf(scope)
  const r = (
    await scope.trx.rawQuery(
      `${SELECT} where r.tenant_id = ? and r.payment_id = ? order by r.created_at desc, r.id limit 1`,
      [scope.context.tenantId, paymentId]
    )
  ).rows[0] as any
  return {
    reversal: r ? reversalView(r, s, scope.context.userId) : null,
    canRequest: (p: any) =>
      p.status === 'CONFIRMED' &&
      !p.sales_refund_id &&
      covers(s.manage, p.legal_entity_id) &&
      (!r || r.status === 'REJECTED' || r.status === 'CANCELLED'),
  }
}

/** Motivo pelo qual a origem não aceitaria o estorno (antes de pedir): recibo com adiantamento já usado. */
async function originBlocker(scope: TenantScope, paymentId: string) {
  const r = (
    await scope.trx.rawQuery(
      `select r.number, r.advance_used from finance_payment_allocations x
         join finance_titles ti on ti.tenant_id = x.tenant_id and ti.id = x.title_id
         join sales_receipts r on r.tenant_id = x.tenant_id and r.id = x.origin_settlement_id
        where x.tenant_id = ? and x.payment_id = ? and ti.origin_type = 'SALES_INVOICE'
          and (r.advance_used > 0 or r.advance_refunded > 0 or exists (select 1 from sales_refunds f
               where f.tenant_id = r.tenant_id and f.receipt_id = r.id and f.status = 'PENDING')) limit 1`,
      [scope.context.tenantId, paymentId]
    )
  ).rows[0] as any
  return r
    ? ApiError.conflict(
        'ADVANCE_USED',
        `O adiantamento do recibo ${r.number} já foi usado ou reembolsado (ou tem um reembolso pendente): resolva-o primeiro nas Vendas.`
      )
    : null
}

/** Adiantamento a fornecedor (11.7c): só se estorna sem nada aplicado; com `lock`, bloqueia-o e devolve-o. */
async function advanceBlocker(scope: TenantScope, paymentId: string, lock: boolean) {
  const v = (
    await scope.trx.rawQuery(
      `select * from finance_supplier_advances where tenant_id = ? and payment_id = ?${lock ? ' for update' : ''}`,
      [scope.context.tenantId, paymentId]
    )
  ).rows[0] as any
  if (v && dbCents(v.applied) > 0n)
    throw ApiError.conflict(
      'ADVANCE_USED',
      `O adiantamento já foi aplicado a facturas (${money(dbCents(v.applied))}): não se estorna.`
    )
  return v
}

export class FinancePaymentReversalService {
  list(context: TenantContext, f: { status?: string; limit: number; offset: number }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar estornos.')
      const params: unknown[] = [context.tenantId]
      let where = 'r.tenant_id = ?'
      if (les !== null) {
        where += ` and r.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      if (f.status) ((where += ' and r.status = ?'), params.push(f.status))
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_payment_reversals r where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${SELECT} where ${where} order by r.created_at desc, r.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((r) => reversalView(r, s, context.userId)) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      return detail(scope, id, await scopesOf(scope))
    })
  }

  /** Pede o estorno de um pagamento executado, com motivo (idempotente pela chave). */
  request(context: TenantContext, paymentId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(paymentId)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const issues: ErrorDetail[] = []
      const key = requestKey(raw.requestKey, issues)
      const reason = reasonOf(raw.reason)
      if (!reason)
        issues.push({
          path: 'reason',
          code: 'REQUIRED',
          message: 'Motivo (pelo menos 5 caracteres).',
        })
      const p = (
        await scope.trx.rawQuery(
          `select * from finance_payments where tenant_id = ? and id = ? for update`,
          [t, paymentId]
        )
      ).rows[0] as any
      if (!p || !canRead(s, p.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, p.legal_entity_id))
        throw denied('Não pede estornos de pagamentos desta entidade.')
      fail(issues)
      const prev = (
        await scope.trx.rawQuery(
          `select id, payment_id from finance_payment_reversals where tenant_id = ? and request_key = ?`,
          [t, key]
        )
      ).rows[0] as any
      if (prev) {
        if (prev.payment_id !== paymentId)
          throw ApiError.conflict(
            'IDEMPOTENCY_MISMATCH',
            'Esta chave já foi usada noutro pagamento.'
          )
        return detail(scope, prev.id, s)
      }
      if (p.status !== 'CONFIRMED')
        throw ApiError.conflict('INVALID_STATE', 'Só um pagamento executado se estorna.')
      if (p.sales_refund_id)
        throw ApiError.conflict(
          'REFUND_PAYMENT',
          'O pagamento de um reembolso não se estorna aqui: regista-se um recebimento do cliente.'
        )
      const blocker = await originBlocker(scope, paymentId)
      if (blocker) throw blocker
      if (p.supplier_id) await advanceBlocker(scope, paymentId, false)
      let id: string
      try {
        id = (
          (
            await scope.trx.rawQuery(
              `insert into finance_payment_reversals (tenant_id, legal_entity_id, payment_id, reason, request_key,
                  created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?) returning id`,
              [
                t,
                p.legal_entity_id,
                paymentId,
                reason,
                key,
                context.userId,
                context.userId,
              ] as never[]
            )
          ).rows[0] as any
        ).id
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict(
            'REVERSAL_EXISTS',
            'Este pagamento já tem um pedido de estorno pendente ou executado.'
          )
        throw e
      }
      await audit(scope, {
        action: 'finance_payment.reversal_requested',
        entityType: 'finance_payment',
        entityId: paymentId,
        metadata: { reversalId: id, reason },
      })
      return detail(scope, id, s)
    })
  }

  /** Executa o estorno (outra pessoa): desfaz nas origens, contra-movimento na conta, pagamento estornado. */
  execute(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const head = (
        await scope.trx.rawQuery(
          `select payment_id, legal_entity_id from finance_payment_reversals where tenant_id = ? and id = ?`,
          [t, id]
        )
      ).rows[0] as any
      if (!head || !canRead(s, head.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.reverse, head.legal_entity_id))
        throw denied('Não executa estornos desta entidade.')
      // Ordem de bloqueio: pagamento → pedido → conta (a mesma da execução de pagamentos).
      const p = (
        await scope.trx.rawQuery(
          `select * from finance_payments where tenant_id = ? and id = ? for update`,
          [t, head.payment_id]
        )
      ).rows[0] as any
      const r = (
        await scope.trx.rawQuery(
          `select * from finance_payment_reversals where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      if (Number(raw.expectedVersion) !== Number(r.version))
        throw ApiError.versionConflict(Number(r.version))
      if (r.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'O pedido de estorno já foi decidido.')
      if (r.created_by === context.userId)
        throw ApiError.conflict('SELF_REVERSAL', 'Quem pediu o estorno não o executa.')
      if (p.status !== 'CONFIRMED')
        throw ApiError.conflict('INVALID_STATE', 'O pagamento já não está executado.')
      const a = (
        await scope.trx.rawQuery(
          `select * from financial_accounts where tenant_id = ? and id = ? for update`,
          [t, p.financial_account_id]
        )
      ).rows[0] as any
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
      const amount = dbCents(p.amount)
      // Estornar um recebimento tira o dinheiro da conta.
      if (p.direction === 'IN' && !a.allow_negative && dbCents(a.balance) < amount)
        throw ApiError.conflict(
          'INSUFFICIENT_FUNDS',
          `Saldo insuficiente em ${a.code} para devolver ${money(amount)} ${String(a.currency).trim()}.`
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
      // Desfazer nas origens (cada recibo das Vendas uma só vez).
      const allocations = (
        await scope.trx.rawQuery(
          `select x.origin_settlement_id, ti.origin_type from finance_payment_allocations x
             join finance_titles ti on ti.tenant_id = x.tenant_id and ti.id = x.title_id
            where x.tenant_id = ? and x.payment_id = ? order by ti.id`,
          [t, p.id]
        )
      ).rows as any[]
      const reason = String(r.reason)
      const receipts = new Set<string>()
      for (const x of allocations) {
        if (!x.origin_settlement_id) continue
        if (x.origin_type === 'SALES_INVOICE') {
          if (receipts.has(x.origin_settlement_id)) continue
          receipts.add(x.origin_settlement_id)
          await reverseSalesReceipt(scope, x.origin_settlement_id, reason)
        } else if (x.origin_type === 'PROCUREMENT_INVOICE')
          await reverseProcurementPayment(scope, x.origin_settlement_id, reason)
        else if (x.origin_type === 'PAYROLL_OBLIGATION')
          await reversePayrollPayment(scope, x.origin_settlement_id, reason)
      }
      // Contra-movimento da liquidação na conta (confirmado; sem evento próprio).
      const orig = (
        await scope.trx.rawQuery(
          `select * from treasury_transactions where tenant_id = ? and id = ?`,
          [t, p.treasury_transaction_id]
        )
      ).rows[0] as any
      let tx: any
      try {
        tx = (
          await scope.trx.rawQuery(
            `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, cash_session_id, direction,
                kind, amount, currency, value_date, reference, description, counterparty, reversal_of_id, status,
                confirmed_by, confirmed_at, decision_reason, created_by, updated_by)
             values (?, ?, ?, ?, ?, 'REVERSAL', ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, now(), ?, ?, ?) returning id`,
            [
              t,
              p.legal_entity_id,
              a.id,
              session,
              orig.direction === 'IN' ? 'OUT' : 'IN',
              orig.amount,
              orig.currency,
              today(),
              orig.reference,
              `Estorno: ${orig.description}`.slice(0, 300),
              orig.counterparty,
              orig.id,
              context.userId,
              reason,
              r.created_by,
              context.userId,
            ] as never[]
          )
        ).rows[0]
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict('ALREADY_REVERSED', 'Este movimento já foi estornado.')
        throw e
      }
      // Adiantamento a fornecedor: o saldo é anulado e o estorno é contabilizado pelas Finanças.
      if (p.supplier_id) {
        const v = await advanceBlocker(scope, p.id, true)
        if (v)
          await scope.trx.rawQuery(
            `update finance_supplier_advances set status = 'REVERSED', version = version + 1, updated_at = now(),
                updated_by = ? where tenant_id = ? and id = ?`,
            [context.userId, t, v.id]
          )
        await recordTreasuryEvent(
          scope,
          tx.id,
          `${p.party_label} (estorno)`,
          'SUPPLIER_ADVANCE_REVERSAL'
        )
      }
      await scope.trx.rawQuery(
        `update finance_payments set status = 'REVERSED', version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [context.userId, t, p.id]
      )
      await scope.trx.rawQuery(
        `update finance_payment_reversals set status = 'EXECUTED', decided_by = ?, decided_at = now(),
            treasury_transaction_id = ?, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [context.userId, tx.id, context.userId, t, id]
      )
      await syncTitles(scope, [p.legal_entity_id])
      await audit(scope, {
        action: 'finance_payment.reversed',
        entityType: 'finance_payment',
        entityId: p.id,
        metadata: {
          reversalId: id,
          amount: money(amount),
          treasuryTransactionId: tx.id,
          origins: allocations.length,
        },
      })
      return detail(scope, id, s)
    })
  }

  /** Recusa (outra pessoa) ou anula (quem pediu) um pedido pendente, com motivo. */
  decide(
    context: TenantContext,
    id: string,
    raw: Record<string, unknown>,
    decision: 'REJECTED' | 'CANCELLED'
  ) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const r = (
        await scope.trx.rawQuery(
          `select * from finance_payment_reversals where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
      if (decision === 'REJECTED') {
        if (!covers(s.reverse, r.legal_entity_id))
          throw denied('Não decide estornos desta entidade.')
        if (r.created_by === context.userId)
          throw ApiError.conflict('SELF_REVERSAL', 'Quem pediu o estorno não o recusa (anula-o).')
      } else if (r.created_by !== context.userId) throw denied('Só quem pediu o estorno o anula.')
      if (Number(raw.expectedVersion) !== Number(r.version))
        throw ApiError.versionConflict(Number(r.version))
      if (r.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'O pedido de estorno já foi decidido.')
      const reason = reasonOf(raw.reason)
      if (!reason)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      await scope.trx.rawQuery(
        `update finance_payment_reversals set status = ?, decided_by = ?, decided_at = now(), decision_reason = ?,
            version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [decision, context.userId, reason, context.userId, t, id] as never[]
      )
      await audit(scope, {
        action:
          decision === 'REJECTED'
            ? 'finance_payment.reversal_rejected'
            : 'finance_payment.reversal_cancelled',
        entityType: 'finance_payment',
        entityId: r.payment_id,
        metadata: { reversalId: id, reason },
      })
      return detail(scope, id, s)
    })
  }
}
