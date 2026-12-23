import { createHash } from 'node:crypto'
import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { pendingSalesRefunds, settleSalesRefund } from '#modules/sales/index'
import { dbCents, money } from '#modules/finance/domain/treasury'

/*
 * Reembolsos ao cliente pagos pelas Finanças (Prompt 11, bloco 11.7b, D-083). As Vendas registam o reembolso (crédito
 * de uma nota ou adiantamento por usar); as Finanças pagam-no:
 * - quem executa tem `finance.payments.confirm` na entidade e não registou o reembolso;
 * - a conta é da entidade e da moeda do reembolso (caixa para numerário, banco para os outros meios), com saldo;
 * - na mesma transacção: o reembolso fica confirmado nas Vendas pelo contrato (com o evento contabilístico de lá), um
 *   pagamento das Finanças de saída ligado ao reembolso (um por reembolso) e o movimento `SETTLEMENT` na conta.
 * Nas entidades que liquidam nas Finanças, as Vendas recusam a confirmação directa (`SETTLEMENT_IN_FINANCE`).
 */

const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const today = () => new Date().toISOString().slice(0, 10)

async function scopesOf(scope: Parameters<Parameters<typeof runInTenant>[1]>[0]) {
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
const kindFor = (method: string) => (method === 'CASH' ? 'CASH' : 'BANK')

export class FinanceRefundService {
  /** Reembolsos pendentes que quem pede vê, com as contas onde os pode pagar. */
  list(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar reembolsos.')
      const items = await pendingSalesRefunds(scope, les)
      const accounts = (
        await scope.trx.rawQuery(
          `select id, legal_entity_id, kind, code, name, currency, balance from financial_accounts
            where tenant_id = ? and status = 'ACTIVE' order by code`,
          [context.tenantId]
        )
      ).rows as any[]
      return items.map((f) => {
        const execute = covers(s.confirm, f.legalEntity.id) && f.createdBy !== context.userId
        return {
          ...f,
          createdBy: f.createdByName,
          can: { execute },
          accounts: execute
            ? accounts
                .filter(
                  (a) =>
                    a.legal_entity_id === f.legalEntity.id &&
                    String(a.currency).trim() === f.currency &&
                    a.kind === kindFor(f.method)
                )
                .map((a) => ({
                  id: a.id as string,
                  code: a.code as string,
                  name: a.name as string,
                  kind: a.kind as string,
                  balance: money(dbCents(a.balance)),
                }))
            : [],
        }
      })
    })
  }

  /** Paga um reembolso: confirma-o nas Vendas, regista o pagamento de saída e move a conta (tudo ou nada). */
  execute(context: TenantContext, refundId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(refundId)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const item = (await pendingSalesRefunds(scope, null)).find((f) => f.id === refundId)
      const head = (
        await scope.trx.rawQuery(
          `select legal_entity_id, status, version from sales_refunds where tenant_id = ? and id = ?`,
          [t, refundId]
        )
      ).rows[0] as any
      if (!head || !canRead(s, head.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.confirm, head.legal_entity_id))
        throw denied('Não paga reembolsos desta entidade.')
      if (!item) throw ApiError.conflict('INVALID_STATE', 'O reembolso já não está pendente.')
      if (Number(raw.expectedVersion) !== item.version)
        throw ApiError.versionConflict(Number(head.version))
      if (typeof raw.accountId !== 'string' || !isUuid(raw.accountId))
        throw ApiError.validation([
          { path: 'accountId', code: 'REQUIRED', message: 'Conta que paga o reembolso.' },
        ])
      const a = (
        await scope.trx.rawQuery(
          `select * from financial_accounts where tenant_id = ? and id = ? for update`,
          [t, raw.accountId]
        )
      ).rows[0] as any
      if (!a || a.legal_entity_id !== item.legalEntity.id)
        throw ApiError.validation([
          { path: 'accountId', code: 'NOT_FOUND', message: 'Conta da entidade do reembolso.' },
        ])
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
      if (String(a.currency).trim() !== item.currency)
        throw ApiError.conflict('CURRENCY_MISMATCH', `O reembolso é em ${item.currency}.`)
      if (a.kind !== kindFor(item.method))
        throw ApiError.conflict(
          'ACCOUNT_KIND',
          item.method === 'CASH'
            ? 'Um reembolso em numerário paga-se de uma caixa.'
            : 'Este reembolso paga-se de uma conta bancária.'
        )
      const amount = dbCents(item.amount)
      if (!a.allow_negative && dbCents(a.balance) < amount)
        throw ApiError.conflict(
          'INSUFFICIENT_FUNDS',
          `Saldo insuficiente em ${a.code}: ${money(dbCents(a.balance))} ${item.currency}.`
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
      // Nas Vendas: confirmado por quem paga (segregação verificada lá), com o evento contabilístico.
      const settled = await settleSalesRefund(scope, refundId)
      const label = `Reembolso a ${item.customer}`.slice(0, 200)
      const p = (
        await scope.trx.rawQuery(
          `insert into finance_payments (tenant_id, legal_entity_id, direction, financial_account_id, partner_id, party_label,
              currency, amount, value_date, method, reference, notes, sales_refund_id, request_key, request_hash, created_by,
              updated_by)
           values (?, ?, 'OUT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
          [
            t,
            item.legalEntity.id,
            a.id,
            item.partnerId,
            label,
            item.currency,
            item.amount,
            today(),
            item.method,
            item.reference,
            settled.ref.slice(0, 300),
            refundId,
            `refund:${refundId}`,
            createHash('sha256').update(`refund:${refundId}`).digest('hex'),
            item.createdBy,
            context.userId,
          ] as never[]
        )
      ).rows[0] as any
      const tx = (
        await scope.trx.rawQuery(
          `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, cash_session_id, direction, kind,
              amount, currency, value_date, reference, description, counterparty, payment_id, status, confirmed_by,
              confirmed_at, created_by, updated_by)
           values (?, ?, ?, ?, 'OUT', 'SETTLEMENT', ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, now(), ?, ?) returning id`,
          [
            t,
            item.legalEntity.id,
            a.id,
            session,
            item.amount,
            item.currency,
            today(),
            item.reference,
            `${label} (${settled.ref})`.slice(0, 300),
            item.customer.slice(0, 160),
            p.id,
            context.userId,
            item.createdBy,
            context.userId,
          ] as never[]
        )
      ).rows[0] as any
      await scope.trx.rawQuery(
        `update finance_payments set status = 'CONFIRMED', confirmed_by = ?, confirmed_at = now(), treasury_transaction_id = ?,
            version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [context.userId, tx.id, context.userId, t, p.id] as never[]
      )
      await audit(scope, {
        action: 'finance_payment.refund_executed',
        entityType: 'finance_payment',
        entityId: p.id,
        metadata: {
          refundId,
          origin: item.origin.kind,
          amount: item.amount,
          accountId: a.id,
          treasuryTransactionId: tx.id,
        },
      })
      return { paymentId: p.id as string, refundId, treasuryTransactionId: tx.id as string }
    })
  }
}
