import { createHash } from 'node:crypto'
import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import {
  approvedSuppliers,
  settleProcurementPayableByAdvance,
  supplierForAdvance,
} from '#modules/procurement/index'
import { syncTitles } from '#modules/finance/application/titles_service'
import { cents, dbCents, money, requestContent, requestKey } from '#modules/finance/domain/treasury'

/*
 * Adiantamentos a fornecedores (Prompt 11, bloco 11.7c, D-084). Permissões no âmbito da entidade legal:
 * - `finance.payments.manage` regista o pagamento do adiantamento (pendente) e aplica o saldo a facturas;
 * - `finance.payments.confirm` executa-o (outra pessoa), pela execução normal de pagamentos (11.3).
 *
 * O pagamento é de saída, sem factura, a um fornecedor homologado. Executado, nasce o adiantamento (câmbio do dia) e
 * o evento `SUPPLIER_ADVANCE`. O saldo aplica-se a facturas do mesmo fornecedor, entidade e moeda: nas Compras a
 * obrigação fica paga pelo contrato `settleProcurementPayableByAdvance` (sem banco; evento `ADVANCE_APPLIED`); nunca
 * acima do saldo do adiantamento nem do em aberto da factura.
 */

const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const today = () => new Date().toISOString().slice(0, 10)
const METHODS = ['TRANSFER', 'CASH', 'CARD', 'CHEQUE', 'OTHER']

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

const SELECT = `select v.*, bp.code as sup_code, bp.name as sup_name, le.code as le_code, p.reference, p.value_date::text as vd,
    a.code as acc_code
  from finance_supplier_advances v
  join suppliers s on s.tenant_id = v.tenant_id and s.id = v.supplier_id
  join business_partners bp on bp.tenant_id = s.tenant_id and bp.id = s.partner_id
  join legal_entities le on le.tenant_id = v.tenant_id and le.id = v.legal_entity_id
  join finance_payments p on p.tenant_id = v.tenant_id and p.id = v.payment_id
  join financial_accounts a on a.tenant_id = p.tenant_id and a.id = p.financial_account_id`

/** Leitor do extracto de conta corrente das Compras (porta `#shared/supplier_advance_ledger`). */
export async function supplierAdvanceLedger(scope: TenantScope, supplierId: string) {
  const rows = (
    await scope.trx.rawQuery(
      `select v.payment_id, v.legal_entity_id, le.code as le_code, v.currency, v.amount::text as amount,
          p.reference, p.value_date::text as date, p.confirmed_at::text as at,
          r.decided_at::date::text as rdate, r.decided_at::text as rat
         from finance_supplier_advances v
         join finance_payments p on p.tenant_id = v.tenant_id and p.id = v.payment_id
         join legal_entities le on le.tenant_id = v.tenant_id and le.id = v.legal_entity_id
         left join finance_payment_reversals r on r.tenant_id = v.tenant_id and r.payment_id = v.payment_id
              and r.status = 'EXECUTED'
        where v.tenant_id = ? and v.supplier_id = ?`,
      [scope.context.tenantId, supplierId]
    )
  ).rows as any[]
  return rows.map((r) => ({
    paymentId: r.payment_id as string,
    reference: (r.reference as string | null) ?? 'Sem referência',
    date: r.date as string,
    at: r.at as string,
    legalEntity: { id: r.legal_entity_id as string, code: r.le_code as string },
    currency: String(r.currency).trim(),
    amount: r.amount as string,
    reversal: r.rdate ? { date: r.rdate as string, at: r.rat as string } : null,
  }))
}

function view(v: any, s?: Scopes) {
  const balance = dbCents(v.amount) - dbCents(v.applied)
  return {
    id: v.id as string,
    version: Number(v.version),
    legalEntity: { id: v.legal_entity_id as string, code: v.le_code as string },
    supplier: { id: v.supplier_id as string, label: `${v.sup_code} — ${v.sup_name}` },
    paymentId: v.payment_id as string,
    account: v.acc_code as string,
    reference: (v.reference as string) ?? null,
    paidOn: v.vd as string,
    currency: String(v.currency).trim(),
    amount: money(dbCents(v.amount)),
    applied: money(dbCents(v.applied)),
    balance: money(balance),
    status: v.status as string,
    can: s
      ? { apply: v.status === 'OPEN' && balance > 0n && covers(s.manage, v.legal_entity_id) }
      : undefined,
  }
}

async function detail(scope: TenantScope, id: string, s: Scopes) {
  const t = scope.context.tenantId
  const v = (await scope.trx.rawQuery(`${SELECT} where v.tenant_id = ? and v.id = ?`, [t, id]))
    .rows[0] as any
  if (!v || !canRead(s, v.legal_entity_id)) throw ApiError.notFound()
  const apps = (
    await scope.trx.rawQuery(
      `select x.amount, x.created_at, ti.origin_ref, ti.id as title_id, u.full_name from finance_supplier_advance_applications x
         join finance_titles ti on ti.tenant_id = x.tenant_id and ti.id = x.title_id
         left join users u on u.id = x.created_by
        where x.tenant_id = ? and x.advance_id = ? order by x.created_at, x.id`,
      [t, id]
    )
  ).rows as any[]
  const candidates =
    v.status === 'OPEN'
      ? ((
          await scope.trx.rawQuery(
            `select ti.id, ti.origin_ref, ti.due_date::text as due, ti.amount, ti.adjustments, ti.settled
               from finance_titles ti join suppliers s on s.tenant_id = ti.tenant_id and s.partner_id = ti.partner_id
              where ti.tenant_id = ? and ti.legal_entity_id = ? and s.id = ? and ti.kind = 'PAYABLE'
                and ti.origin_type = 'PROCUREMENT_INVOICE' and ti.currency = ? and ti.status = 'OPEN'
              order by ti.due_date, ti.origin_ref`,
            [t, v.legal_entity_id, v.supplier_id, v.currency]
          )
        ).rows as any[])
      : []
  return {
    ...view(v, s),
    applications: apps.map((x) => ({
      titleId: x.title_id as string,
      originRef: x.origin_ref as string,
      amount: money(dbCents(x.amount)),
      at: new Date(x.created_at).toISOString(),
      by: (x.full_name as string) ?? null,
    })),
    openInvoices: candidates.map((x) => ({
      titleId: x.id as string,
      originRef: x.origin_ref as string,
      dueDate: x.due as string,
      open: money(dbCents(x.amount) + dbCents(x.adjustments) - dbCents(x.settled)),
    })),
  }
}

export class FinanceSupplierAdvanceService {
  list(context: TenantContext, f: { status?: string; limit: number; offset: number }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar adiantamentos.')
      const params: unknown[] = [context.tenantId]
      let where = 'v.tenant_id = ?'
      if (les !== null) {
        where += ` and v.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      if (f.status === 'OPEN') where += ` and v.status = 'OPEN' and v.applied < v.amount`
      else if (f.status) ((where += ' and v.status = ?'), params.push(f.status))
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_supplier_advances v where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${SELECT} where ${where} order by v.created_at desc, v.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((v) => view(v, s)) }
    })
  }

  /** Fornecedores homologados (para registar um adiantamento). */
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      if (visible(s)?.length === 0) throw denied('Não pode consultar adiantamentos.')
      return { suppliers: await approvedSuppliers(scope) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      return detail(scope, id, await scopesOf(scope))
    })
  }

  /** Regista o pagamento de um adiantamento (pendente; executa-o outra pessoa nos pagamentos). */
  register(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const t = context.tenantId
      const issues: ErrorDetail[] = []
      const key = requestKey(raw.requestKey, issues)
      const amount = cents(raw.amount)
      if (amount === null || amount <= 0n)
        issues.push({ path: 'amount', code: 'INVALID', message: 'Montante positivo, até 2 casas.' })
      const valueDate = typeof raw.valueDate === 'string' ? raw.valueDate : ''
      if (!/^\d{4}-\d{2}-\d{2}$/.test(valueDate))
        issues.push({ path: 'valueDate', code: 'REQUIRED', message: 'Data-valor.' })
      else if (valueDate > today())
        issues.push({
          path: 'valueDate',
          code: 'FUTURE',
          message: 'A data-valor não pode ser futura.',
        })
      if (!METHODS.includes(raw.method as string))
        issues.push({ path: 'method', code: 'INVALID', message: 'Meio de pagamento.' })
      const reference =
        typeof raw.reference === 'string' && raw.reference.trim()
          ? raw.reference.trim().slice(0, 60)
          : null
      if (!reference)
        issues.push({ path: 'reference', code: 'REQUIRED', message: 'Referência do pagamento.' })
      const notes =
        typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim().slice(0, 300) : null
      if (typeof raw.accountId !== 'string' || !isUuid(raw.accountId))
        issues.push({ path: 'accountId', code: 'REQUIRED', message: 'Conta que paga.' })
      if (typeof raw.supplierId !== 'string' || !isUuid(raw.supplierId))
        issues.push({ path: 'supplierId', code: 'REQUIRED', message: 'Fornecedor.' })
      fail(issues)
      const a = (
        await scope.trx.rawQuery(
          `select * from financial_accounts where tenant_id = ? and id = ?`,
          [t, raw.accountId as string]
        )
      ).rows[0] as any
      if (!a || !canRead(s, a.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, a.legal_entity_id))
        throw denied('Não regista pagamentos desta entidade.')
      const content = createHash('sha256')
        .update(requestContent({ raw, amount, valueDate, reference }))
        .digest('hex')
      const prev = (
        await scope.trx.rawQuery(
          `select id, request_hash from finance_payments where tenant_id = ? and request_key = ?`,
          [t, key]
        )
      ).rows[0] as any
      if (prev) {
        if (prev.request_hash !== content)
          throw ApiError.conflict('IDEMPOTENCY_MISMATCH', 'Esta chave já foi usada noutro pedido.')
        return { paymentId: prev.id as string }
      }
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta não está activa.')
      if (a.kind === 'CASH' && raw.method !== 'CASH')
        fail([{ path: 'method', code: 'INVALID', message: 'Numa caixa, o meio é numerário.' }])
      const sup = await supplierForAdvance(scope, raw.supplierId as string)
      if (!sup)
        fail([{ path: 'supplierId', code: 'NOT_FOUND', message: 'Fornecedor inexistente.' }])
      if (sup!.status !== 'APPROVED')
        throw ApiError.conflict(
          'SUPPLIER_NOT_APPROVED',
          'Só se adianta dinheiro a fornecedores homologados.'
        )
      const id = (
        (
          await scope.trx.rawQuery(
            `insert into finance_payments (tenant_id, legal_entity_id, direction, financial_account_id, partner_id,
                party_label, supplier_id, currency, amount, value_date, method, reference, notes, request_key,
                request_hash, created_by, updated_by)
             values (?, ?, 'OUT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
            [
              t,
              a.legal_entity_id,
              a.id,
              sup!.partnerId,
              `Adiantamento a ${sup!.label}`.slice(0, 200),
              sup!.id,
              String(a.currency).trim(),
              money(amount!),
              valueDate,
              raw.method,
              reference,
              notes,
              key,
              content,
              context.userId,
              context.userId,
            ] as never[]
          )
        ).rows[0] as any
      ).id as string
      await audit(scope, {
        action: 'finance_payment.supplier_advance_registered',
        entityType: 'finance_payment',
        entityId: id,
        metadata: {
          supplierId: sup!.id,
          amount: money(amount!),
          currency: String(a.currency).trim(),
        },
      })
      return { paymentId: id }
    })
  }

  /** Aplica o saldo do adiantamento a uma factura do mesmo fornecedor, entidade e moeda. */
  apply(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const v = (
        await scope.trx.rawQuery(
          `select v.*, p.reference from finance_supplier_advances v
             join finance_payments p on p.tenant_id = v.tenant_id and p.id = v.payment_id
            where v.tenant_id = ? and v.id = ? for update of v`,
          [t, id]
        )
      ).rows[0] as any
      if (!v || !canRead(s, v.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, v.legal_entity_id))
        throw denied('Não aplica adiantamentos desta entidade.')
      if (Number(raw.expectedVersion) !== Number(v.version))
        throw ApiError.versionConflict(Number(v.version))
      if (v.status !== 'OPEN')
        throw ApiError.conflict('INVALID_STATE', 'O adiantamento foi estornado.')
      const amount = cents(raw.amount)
      if (amount === null || amount <= 0n)
        fail([{ path: 'amount', code: 'INVALID', message: 'Montante positivo, até 2 casas.' }])
      const balance = dbCents(v.amount) - dbCents(v.applied)
      if (amount! > balance)
        throw ApiError.conflict(
          'OVER_ADVANCE',
          `O adiantamento só tem ${money(balance)} por aplicar.`
        )
      await syncTitles(scope, [v.legal_entity_id])
      const ti =
        typeof raw.titleId === 'string' && isUuid(raw.titleId)
          ? ((
              await scope.trx.rawQuery(
                `select ti.* from finance_titles ti join suppliers s on s.tenant_id = ti.tenant_id and s.partner_id = ti.partner_id
                  where ti.tenant_id = ? and ti.id = ? and s.id = ? for update of ti`,
                [t, raw.titleId, v.supplier_id]
              )
            ).rows[0] as any)
          : null
      if (
        !ti ||
        ti.legal_entity_id !== v.legal_entity_id ||
        ti.kind !== 'PAYABLE' ||
        ti.origin_type !== 'PROCUREMENT_INVOICE'
      )
        fail([
          {
            path: 'titleId',
            code: 'NOT_FOUND',
            message: 'Factura a pagar deste fornecedor nesta entidade.',
          },
        ])
      if (String(ti.currency).trim() !== String(v.currency).trim())
        fail([{ path: 'titleId', code: 'CURRENCY_MISMATCH', message: 'Factura noutra moeda.' }])
      const open = dbCents(ti.amount) + dbCents(ti.adjustments) - dbCents(ti.settled)
      if (amount! > open)
        throw ApiError.conflict('OVER_PAYMENT', `${ti.origin_ref} só tem ${money(open)} em aberto.`)
      const r = await settleProcurementPayableByAdvance(
        scope,
        ti.origin_id,
        {
          amount: money(amount!),
          advanceRef: v.id,
          advanceRate: String(v.exchange_rate),
          reference: v.reference ?? 'ADIANTAMENTO',
        },
        context.userId
      )
      await scope.trx.rawQuery(
        `insert into finance_supplier_advance_applications (tenant_id, advance_id, title_id, amount, origin_settlement_id,
            created_by, updated_by) values (?, ?, ?, ?, ?, ?, ?)`,
        [t, id, ti.id, money(amount!), r.id, context.userId, context.userId] as never[]
      )
      await scope.trx.rawQuery(
        `update finance_supplier_advances set applied = applied + ?::numeric, version = version + 1, updated_at = now(),
            updated_by = ? where tenant_id = ? and id = ?`,
        [money(amount!), context.userId, t, id] as never[]
      )
      await syncTitles(scope, [v.legal_entity_id])
      await audit(scope, {
        action: 'finance_supplier_advance.applied',
        entityType: 'finance_supplier_advance',
        entityId: id,
        metadata: { titleId: ti.id, invoice: ti.origin_ref, amount: money(amount!) },
      })
      return detail(scope, id, s)
    })
  }
}
