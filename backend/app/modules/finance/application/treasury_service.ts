import { failureReason } from '#shared/failure_reason'
import { createHash } from 'node:crypto'
import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { postAccountingEvent } from '#modules/accounting/index'
import { rateOn } from '#modules/settings/index'
import {
  ACCOUNTING_SOURCE,
  type AccountKind,
  dbCents,
  dbRate,
  type Direction,
  eventOf,
  maskIdentifier,
  money,
  movementAmounts,
  normalizeAccount,
  normalizeCategory,
  normalizeCount,
  normalizeMovement,
  normalizeTransfer,
  RATE_ONE,
  reasonOf,
  requestContent,
  signed,
  transferAmounts,
  TX_KINDS,
  TX_STATUSES,
  type TxKind,
} from '#modules/finance/domain/treasury'

/*
 * Tesouraria (Prompt 11, bloco 11.1). Permissões no âmbito da entidade legal:
 * - `finance.accounts.read` consulta contas, saldos, sessões e movimentos;
 * - `finance.accounts.manage` cria e altera contas financeiras (e, com âmbito de empresa, as categorias);
 * - `finance.cash.operate` abre e fecha caixas e regista movimentos na sessão que abriu (contam logo);
 * - `finance.treasury.manage` regista movimentos e transferências pendentes, cancela pendentes e repete eventos;
 * - `finance.treasury.confirm` confirma movimentos de outra pessoa e estorna confirmados.
 * O saldo deriva dos movimentos confirmados (gatilho da base); confirmado é fixo e corrige-se por contra-movimento.
 */

const today = () => new Date().toISOString().slice(0, 10)
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const hash = (v: unknown) => createHash('sha256').update(requestContent(v)).digest('hex')

type Need = 'read' | 'accounts' | 'cash' | 'treasury' | 'confirm'
type Scopes = Record<Need, PermissionScope>
async function scopesOf(scope: TenantScope): Promise<Scopes> {
  return {
    read: await permissionScope(scope, 'finance.accounts.read'),
    accounts: await permissionScope(scope, 'finance.accounts.manage'),
    cash: await permissionScope(scope, 'finance.cash.operate'),
    treasury: await permissionScope(scope, 'finance.treasury.manage'),
    confirm: await permissionScope(scope, 'finance.treasury.confirm'),
  }
}
function rights(s: Scopes, le: string) {
  const r = {
    accounts: covers(s.accounts, le),
    cash: covers(s.cash, le),
    treasury: covers(s.treasury, le),
    confirm: covers(s.confirm, le),
  }
  return { ...r, read: covers(s.read, le) || Object.values(r).some(Boolean) }
}
/** Entidades visíveis (null = todas). */
function visibleEntities(s: Scopes) {
  const all = Object.values(s)
  if (all.some((x) => x.tenant)) return null
  return [...new Set(all.flatMap((x) => [...x.legalEntityIds]))]
}
const leIn = (col: string, les: string[] | null, params: unknown[]) => {
  if (les === null) return ''
  if (!les.length) return ' and false'
  params.push(...les)
  return ` and ${col} in (${les.map(() => '?').join(', ')})`
}
const denied = (message: string) => ApiError.forbidden('OUT_OF_SCOPE', message)

// ---------------------------------------------------------------- leitura das contas

async function accountRow(scope: TenantScope, id: string, lock = false) {
  if (!isUuid(id)) throw ApiError.notFound()
  const r = (
    await scope.trx.rawQuery(
      `select a.*, le.functional_currency from financial_accounts a
         join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
        where a.tenant_id = ? and a.id = ?${lock ? ' for update of a' : ''}`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
  if (!r) throw ApiError.notFound()
  return r
}
async function openSession(scope: TenantScope, accountId: string) {
  return (
    ((
      await scope.trx.rawQuery(
        `select * from cash_sessions where tenant_id = ? and financial_account_id = ? and status = 'OPEN'`,
        [scope.context.tenantId, accountId]
      )
    ).rows[0] as any) ?? null
  )
}
/** Bloqueia contas por ordem de id (sem impasses) e devolve-as. */
async function lockAccounts(scope: TenantScope, ids: string[]) {
  const out = new Map<string, any>()
  for (const id of [...new Set(ids)].sort()) out.set(id, await accountRow(scope, id, true))
  return out
}
function assertFunds(a: any, delta: bigint) {
  if (a.allow_negative) return
  if (dbCents(a.balance) + delta < 0n)
    throw ApiError.conflict(
      'INSUFFICIENT_FUNDS',
      `Saldo insuficiente em ${a.code}: ${money(dbCents(a.balance))} ${String(a.currency).trim()}.`
    )
}

const accountView = (a: any, bank: any, session: any) => ({
  id: a.id as string,
  version: Number(a.version),
  legalEntity: { id: a.legal_entity_id as string, code: a.le_code as string },
  branch: a.branch_id ? { id: a.branch_id as string, code: a.br_code as string } : null,
  kind: a.kind as AccountKind,
  code: a.code as string,
  name: a.name as string,
  currency: String(a.currency).trim(),
  balance: money(dbCents(a.balance)),
  allowNegative: !!a.allow_negative,
  status: a.status as string,
  bank: bank
    ? {
        id: bank.id as string,
        bankName: bank.bank_name as string,
        holderName: bank.holder_name as string,
        identifier: maskIdentifier((bank.iban as string) ?? (bank.account_number as string)),
        status: bank.status as string,
      }
    : null,
  openSession: session ? sessionView(session) : null,
})
const sessionView = (s: any) => ({
  id: s.id as string,
  version: Number(s.version),
  status: s.status as string,
  openedBy: (s.opener as string) ?? null,
  openedById: s.opened_by as string,
  openedAt: new Date(s.opened_at).toISOString(),
  openingExpected: money(dbCents(s.opening_expected)),
  openingCounted: money(dbCents(s.opening_counted)),
  openingReason: (s.opening_reason as string) ?? null,
  closedBy: (s.closer as string) ?? null,
  closedAt: s.closed_at ? new Date(s.closed_at).toISOString() : null,
  closingExpected: s.closing_expected === null ? null : money(dbCents(s.closing_expected)),
  closingCounted: s.closing_counted === null ? null : money(dbCents(s.closing_counted)),
  closingReason: (s.closing_reason as string) ?? null,
})

async function accountDetail(scope: TenantScope, id: string) {
  const t = scope.context.tenantId
  const a = (
    await scope.trx.rawQuery(
      `select a.*, le.code as le_code, b.code as br_code from financial_accounts a
         join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
         left join branches b on b.tenant_id = a.tenant_id and b.id = a.branch_id
        where a.tenant_id = ? and a.id = ?`,
      [t, id]
    )
  ).rows[0] as any
  if (!a) throw ApiError.notFound()
  const bank = a.bank_account_id
    ? (
        await scope.trx.rawQuery(`select * from bank_accounts where tenant_id = ? and id = ?`, [
          t,
          a.bank_account_id,
        ])
      ).rows[0]
    : null
  const session = (
    await scope.trx.rawQuery(
      `select s.*, u.full_name as opener from cash_sessions s left join users u on u.id = s.opened_by
        where s.tenant_id = ? and s.financial_account_id = ? and s.status = 'OPEN'`,
      [t, id]
    )
  ).rows[0]
  const g = rights(await scopesOf(scope), a.legal_entity_id)
  if (!g.read) throw ApiError.notFound()
  const pending = (
    await scope.trx.rawQuery(
      `select count(*)::int as n from treasury_transactions where tenant_id = ? and financial_account_id = ? and status = 'PENDING'`,
      [t, id]
    )
  ).rows[0] as any
  const me = scope.context.userId
  const isCash = a.kind === 'CASH'
  return {
    ...accountView(a, bank, session),
    pendingCount: Number(pending.n),
    can: {
      edit: g.accounts,
      openSession: isCash && g.cash && !session && a.status === 'ACTIVE',
      closeSession: isCash && g.cash && !!session,
      // Na caixa, o operador regista na sessão que abriu (conta logo); fora disso, fica pendente.
      move:
        a.status === 'ACTIVE' && (g.treasury || (isCash && g.cash && session?.opened_by === me)),
      moveConfirmed: isCash && g.cash && !!session && session.opened_by === me,
    },
  }
}

// ---------------------------------------------------------------- movimentos: vista

const TX_SELECT = `select x.*, x.value_date::text as vd, a.code as acc_code, a.name as acc_name, a.kind as acc_kind,
    le.code as le_code, c.code as cat_code, c.name as cat_name, cu.full_name as creator, fu.full_name as confirmer,
    r.id as reversed_by_id
  from treasury_transactions x
  join financial_accounts a on a.tenant_id = x.tenant_id and a.id = x.financial_account_id
  join legal_entities le on le.tenant_id = x.tenant_id and le.id = x.legal_entity_id
  left join treasury_categories c on c.tenant_id = x.tenant_id and c.id = x.category_id
  left join users cu on cu.id = x.created_by
  left join users fu on fu.id = x.confirmed_by
  left join treasury_transactions r on r.tenant_id = x.tenant_id and r.reversal_of_id = x.id`

function txView(x: any, g?: ReturnType<typeof rights>, me?: string | null) {
  const pending = x.status === 'PENDING'
  return {
    id: x.id as string,
    version: Number(x.version),
    legalEntity: { id: x.legal_entity_id as string, code: x.le_code as string },
    account: {
      id: x.financial_account_id as string,
      code: x.acc_code as string,
      name: x.acc_name as string,
      kind: x.acc_kind as AccountKind,
    },
    direction: x.direction as Direction,
    kind: x.kind as TxKind,
    category: x.category_id
      ? { id: x.category_id as string, code: x.cat_code as string, name: x.cat_name as string }
      : null,
    amount: money(dbCents(x.amount)),
    currency: String(x.currency).trim(),
    valueDate: x.vd as string,
    reference: (x.reference as string) ?? null,
    description: x.description as string,
    counterparty: (x.counterparty as string) ?? null,
    transferId: (x.transfer_id as string) ?? null,
    reversalOfId: (x.reversal_of_id as string) ?? null,
    reversedById: (x.reversed_by_id as string) ?? null,
    cashSessionId: (x.cash_session_id as string) ?? null,
    paymentId: (x.payment_id as string) ?? null,
    status: x.status as string,
    createdBy: (x.creator as string) ?? null,
    createdAt: new Date(x.created_at).toISOString(),
    confirmedBy: (x.confirmer as string) ?? null,
    confirmedAt: x.confirmed_at ? new Date(x.confirmed_at).toISOString() : null,
    decisionReason: (x.decision_reason as string) ?? null,
    can: g
      ? {
          confirm: pending && g.confirm && x.created_by !== me,
          cancel: pending && (g.treasury || g.confirm),
          reverse:
            x.status === 'CONFIRMED' &&
            g.confirm &&
            x.kind !== 'REVERSAL' &&
            x.kind !== 'SETTLEMENT' &&
            !x.reversed_by_id &&
            (x.kind !== 'TRANSFER' || x.direction === 'OUT'),
        }
      : undefined,
  }
}

async function txRows(scope: TenantScope, where: string, params: unknown[]) {
  return (
    await scope.trx.rawQuery(
      `${TX_SELECT} where x.tenant_id = ? and ${where} order by x.created_at, x.direction`,
      [scope.context.tenantId, ...params] as never[]
    )
  ).rows as any[]
}

async function txDetail(scope: TenantScope, id: string) {
  if (!isUuid(id)) throw ApiError.notFound()
  const x = (await txRows(scope, 'x.id = ?', [id]))[0]
  if (!x) throw ApiError.notFound()
  const g = rights(await scopesOf(scope), x.legal_entity_id)
  if (!g.read) throw ApiError.notFound()
  const legs = x.transfer_id
    ? (await txRows(scope, 'x.transfer_id = ? and x.id <> ?', [x.transfer_id, id])).map((r) =>
        txView(r)
      )
    : []
  return {
    ...txView(x, g, scope.context.userId),
    counterpart: legs[0] ?? null,
    accounting: await financeAccountingOf(scope, [
      id,
      ...(x.transfer_id ? legs.map((l) => l.id) : []),
    ]),
  }
}

// ---------------------------------------------------------------- contabilidade

async function functionalRate(scope: TenantScope, le: string, currency: string, on: string) {
  const f = (
    await scope.trx.rawQuery(
      `select functional_currency from legal_entities where tenant_id = ? and id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
  const fc = String(f.functional_currency).trim()
  if (currency.trim() === fc) return RATE_ONE
  const r = await rateOn(scope, currency.trim(), fc, on)
  if (!r) throw ApiError.conflict('NO_RATE', `Sem câmbio ${currency.trim()}→${fc} até ${on}.`)
  return dbRate(r.rate)
}

/** Montantes de um evento, calculados dos movimentos (o estorno usa os do original). */
async function amountsOf(scope: TenantScope, txId: string) {
  const t = scope.context.tenantId
  const q = async (where: string, params: unknown[]) =>
    (
      await scope.trx.rawQuery(
        `select x.*, x.value_date::text as vd, a.kind as acc_kind, a.code as acc_code, c.code as cat_code
           from treasury_transactions x join financial_accounts a on a.tenant_id = x.tenant_id and a.id = x.financial_account_id
           left join treasury_categories c on c.tenant_id = x.tenant_id and c.id = x.category_id
          where x.tenant_id = ? and ${where} order by x.direction desc`,
        [t, ...params] as never[]
      )
    ).rows as any[]
  let base = (await q('x.id = ?', [txId]))[0]
  if (base.kind === 'REVERSAL') base = (await q('x.id = ?', [base.reversal_of_id]))[0]
  const allAccounts = (
    (
      await scope.trx.rawQuery(
        `select code from financial_accounts where tenant_id = ? and legal_entity_id = ? order by code`,
        [t, base.legal_entity_id]
      )
    ).rows as any[]
  ).map((r) => r.code as string)
  const allCategories = (
    (
      await scope.trx.rawQuery(
        `select code from treasury_categories where tenant_id = ? order by code`,
        [t]
      )
    ).rows as any[]
  ).map((r) => r.code as string)
  if (base.kind === 'TRANSFER') {
    const legs = await q('x.transfer_id = ?', [base.transfer_id])
    const out = legs.find((l) => l.direction === 'OUT')
    const inn = legs.find((l) => l.direction === 'IN')
    return transferAmounts({
      out: {
        amount: dbCents(out.amount),
        rate: await functionalRate(scope, out.legal_entity_id, out.currency, out.vd),
        kind: out.acc_kind,
        code: out.acc_code,
      },
      in: {
        amount: dbCents(inn.amount),
        rate: await functionalRate(scope, inn.legal_entity_id, inn.currency, inn.vd),
        kind: inn.acc_kind,
        code: inn.acc_code,
      },
      allAccounts,
    })
  }
  return movementAmounts({
    amount: dbCents(base.amount),
    rate: await functionalRate(scope, base.legal_entity_id, base.currency, base.vd),
    accountKind: base.acc_kind,
    accountCode: base.acc_code,
    categoryCode: base.kind === 'MANUAL' ? (base.cat_code ?? null) : null,
    allAccounts,
    allCategories,
  })
}

async function send(scope: TenantScope, id: string) {
  const t = scope.context.tenantId
  const e = (
    await scope.trx.rawQuery(
      `select *, occurred_on::text as d from finance_accounting_events where tenant_id = ? and id = ? for update`,
      [t, id]
    )
  ).rows[0] as any
  if (!e || e.status === 'POSTED' || e.status === 'DRAFTED') return (e?.status as string) ?? null
  await scope.trx.rawQuery('savepoint finance_accounting')
  try {
    const a = await amountsOf(scope, e.transaction_id)
    const res = await postAccountingEvent(scope, {
      legalEntityId: e.legal_entity_id,
      source: ACCOUNTING_SOURCE,
      event: e.event,
      sourceRef: e.source_ref,
      occurredOn: e.d,
      amounts: a.amounts,
      description: `Tesouraria ${e.event} ${e.source_ref}`,
      idempotencyKey: `finance:${e.idempotency_key}`,
    })
    await scope.trx.rawQuery('release savepoint finance_accounting')
    const status = (res.event as any).status === 'POSTED' ? 'POSTED' : 'DRAFTED'
    await scope.trx.rawQuery(
      `update finance_accounting_events set status = ?, posting_event_id = ?, amounts = ?::jsonb, total = ?, error = null,
          attempts = attempts + 1, updated_at = now(), updated_by = ?, version = version + 1 where tenant_id = ? and id = ?`,
      [
        status,
        (res.event as any).id,
        JSON.stringify(a.amounts),
        money(a.total),
        scope.context.userId,
        t,
        id,
      ] as never[]
    )
    return status
  } catch (error) {
    await scope.trx.rawQuery('rollback to savepoint finance_accounting')
    const msg = failureReason(error, 'contabilização da tesouraria', {
      requestId: scope.context.requestId,
      tenantId: t,
      subjectId: id,
    }).message
    await scope.trx.rawQuery(
      `update finance_accounting_events set status = 'FAILED', error = ?, attempts = attempts + 1, updated_at = now(),
          updated_by = ?, version = version + 1 where tenant_id = ? and id = ?`,
      [String(msg).slice(0, 500), scope.context.userId, t, id] as never[]
    )
    return 'FAILED'
  }
}

/** Um evento por facto confirmado (a transferência tem um só, na perna de saída). Idempotente pela chave. */
async function recordEvent(scope: TenantScope, tx: any, ref: string, named?: string) {
  let event = named ?? eventOf(tx.kind, tx.direction)
  if (!named && tx.kind === 'REVERSAL') {
    const o = (
      await scope.trx.rawQuery(
        `select kind, direction from treasury_transactions where tenant_id = ? and id = ?`,
        [scope.context.tenantId, tx.reversal_of_id]
      )
    ).rows[0] as any
    event = `${eventOf(o.kind, o.direction)}_REVERSAL`
  }
  const ins = await scope.trx.rawQuery(
    `insert into finance_accounting_events (tenant_id, legal_entity_id, transaction_id, event, source_ref, occurred_on,
        idempotency_key, created_by, updated_by)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (tenant_id, idempotency_key) do nothing returning id`,
    [
      scope.context.tenantId,
      tx.legal_entity_id,
      tx.id,
      event,
      ref.slice(0, 120),
      day(tx.value_date),
      `tx:${tx.id}`,
      scope.context.userId,
      scope.context.userId,
    ] as never[]
  )
  const id = (ins.rows[0] as any)?.id as string | undefined
  if (id) await send(scope, id)
}

/**
 * Evento contabilístico com nome próprio para um movimento já confirmado (11.7c: pagamento e estorno de um
 * adiantamento a fornecedor), com os montantes do movimento; idempotente pelo movimento.
 */
export async function recordTreasuryEvent(
  scope: TenantScope,
  txId: string,
  ref: string,
  event: string
) {
  const tx = (
    await scope.trx.rawQuery(`select * from treasury_transactions where tenant_id = ? and id = ?`, [
      scope.context.tenantId,
      txId,
    ])
  ).rows[0] as any
  await recordEvent(scope, tx, ref, event)
}

/** Câmbio da moeda para a moeda funcional da entidade na data (10 casas, como texto). */
export async function functionalRateText(
  scope: TenantScope,
  le: string,
  currency: string,
  on: string
) {
  const r = await functionalRate(scope, le, currency, on)
  return `${r / RATE_ONE}.${(r % RATE_ONE).toString().padStart(10, '0')}`
}

/** Eventos contabilísticos de movimentos (para as fichas). */
export async function financeAccountingOf(scope: TenantScope, txIds: string[]) {
  if (!txIds.length) return []
  const rows = (
    await scope.trx.rawQuery(
      `select e.*, e.occurred_on::text as d, je.number as entry_number, pe.entry_id from finance_accounting_events e
         left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
         left join journal_entries je on je.tenant_id = e.tenant_id and je.id = pe.entry_id
        where e.tenant_id = ? and e.transaction_id = any(?::uuid[]) order by e.created_at`,
      [scope.context.tenantId, txIds] as never[]
    )
  ).rows as any[]
  return rows.map(eventView)
}
const eventView = (e: any) => ({
  id: e.id as string,
  version: Number(e.version),
  transactionId: e.transaction_id as string,
  event: e.event as string,
  sourceRef: e.source_ref as string,
  occurredOn: e.d as string,
  total: e.total === null ? null : money(dbCents(e.total)),
  amounts: (e.amounts as Record<string, string>) ?? null,
  status: e.status as string,
  error: (e.error as string) ?? null,
  attempts: Number(e.attempts),
  entry: e.entry_id
    ? { id: e.entry_id as string, number: (e.entry_number as string) ?? null }
    : null,
})

// ---------------------------------------------------------------- confirmação (comum)

/** Confirma movimentos já bloqueados (saldo verificado), grava a confirmação e o evento. */
async function confirmRows(scope: TenantScope, rows: any[], accounts: Map<string, any>) {
  const delta = new Map<string, bigint>()
  for (const r of rows)
    delta.set(
      r.financial_account_id,
      (delta.get(r.financial_account_id) ?? 0n) + signed(r.direction, dbCents(r.amount))
    )
  for (const [id, d] of delta) assertFunds(accounts.get(id), d)
  for (const r of rows) {
    const a = accounts.get(r.financial_account_id)
    let session: string | null = r.cash_session_id ?? null
    if (a.kind === 'CASH' && !session) {
      const s = await openSession(scope, a.id)
      if (!s)
        throw ApiError.conflict(
          'CASH_CLOSED',
          `A caixa ${a.code} não tem sessão aberta: o dinheiro só entra ou sai com a caixa aberta.`
        )
      session = s.id
    }
    await scope.trx.rawQuery(
      `update treasury_transactions set status = 'CONFIRMED', confirmed_by = ?, confirmed_at = now(), cash_session_id = ?,
          version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
      [scope.context.userId, session, scope.context.userId, scope.context.tenantId, r.id] as never[]
    )
  }
}

function lockTx(scope: TenantScope, where: string, params: unknown[]) {
  return scope.trx
    .rawQuery(
      `select *, value_date::text as vd from treasury_transactions where tenant_id = ? and ${where} order by direction desc for update`,
      [scope.context.tenantId, ...params] as never[]
    )
    .then((r) => r.rows as any[])
}

// ---------------------------------------------------------------- serviços

export class TreasuryCategoryService {
  list(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      if (!Object.values(s).some((x) => x.tenant || x.legalEntityIds.size))
        throw denied('Não pode consultar a tesouraria.')
      const rows = (
        await scope.trx.rawQuery(
          `select * from treasury_categories where tenant_id = ? order by status, code`,
          [context.tenantId]
        )
      ).rows as any[]
      return rows.map((c) => ({
        id: c.id as string,
        version: Number(c.version),
        code: c.code as string,
        name: c.name as string,
        direction: c.direction as string,
        status: c.status as string,
      }))
    })
  }

  create(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!(await scopesOf(scope)).accounts.tenant)
        throw denied(
          'As categorias de tesouraria são da empresa: precisa de gerir contas em toda a empresa.'
        )
      const c = normalizeCategory(raw)
      fail(c.issues)
      let row: any
      try {
        await scope.trx.rawQuery('savepoint category')
        row = (
          await scope.trx.rawQuery(
            `insert into treasury_categories (tenant_id, code, name, direction, created_by, updated_by)
             values (?, ?, ?, ?, ?, ?) returning id`,
            [
              context.tenantId,
              c.code,
              c.name,
              c.direction,
              context.userId,
              context.userId,
            ] as never[]
          )
        ).rows[0]
        await scope.trx.rawQuery('release savepoint category')
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict('CODE_TAKEN', 'Já existe uma categoria com este código.')
        throw e
      }
      await audit(scope, {
        action: 'treasury_category.created',
        entityType: 'treasury_category',
        entityId: row.id,
        metadata: { code: c.code, direction: c.direction },
      })
      return row.id as string
    })
  }

  update(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!(await scopesOf(scope)).accounts.tenant)
        throw denied(
          'As categorias de tesouraria são da empresa: precisa de gerir contas em toda a empresa.'
        )
      if (!isUuid(id)) throw ApiError.notFound()
      const cur = (
        await scope.trx.rawQuery(
          `select * from treasury_categories where tenant_id = ? and id = ? for update`,
          [context.tenantId, id]
        )
      ).rows[0] as any
      if (!cur) throw ApiError.notFound()
      if (Number(raw.expectedVersion) !== Number(cur.version))
        throw ApiError.versionConflict(Number(cur.version))
      const c = normalizeCategory(raw, true)
      fail(c.issues.filter((i) => i.path !== 'code'))
      const status = raw.status === undefined ? cur.status : raw.status
      if (!['ACTIVE', 'INACTIVE'].includes(status as string))
        fail([{ path: 'status', code: 'INVALID', message: 'Activa ou inactiva.' }])
      await scope.trx.rawQuery(
        `update treasury_categories set name = ?, direction = ?, status = ?, version = version + 1, updated_at = now(),
            updated_by = ? where tenant_id = ? and id = ?`,
        [
          c.name ?? cur.name,
          raw.direction === undefined ? cur.direction : c.direction,
          status,
          context.userId,
          context.tenantId,
          id,
        ] as never[]
      )
      await audit(scope, {
        action: 'treasury_category.updated',
        entityType: 'treasury_category',
        entityId: id,
        metadata: { status },
      })
    })
  }
}

export class FinancialAccountService {
  /** Entidades, contas bancárias aprovadas sem conta financeira, filiais e categorias activas. */
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visibleEntities(s)
      if (les !== null && !les.length) throw denied('Não pode consultar a tesouraria.')
      const t = context.tenantId
      const p1: unknown[] = [t]
      const entities = (
        await scope.trx.rawQuery(
          `select id, code, legal_name, functional_currency from legal_entities where tenant_id = ?${leIn('id', les, p1)}
            order by code`,
          p1 as never[]
        )
      ).rows as any[]
      const p2: unknown[] = [t]
      const banks = (
        await scope.trx.rawQuery(
          `select b.* from bank_accounts b where b.tenant_id = ? and b.status = 'ACTIVE'
              and not exists (select 1 from financial_accounts f where f.tenant_id = b.tenant_id and f.bank_account_id = b.id)
              ${leIn('b.legal_entity_id', les, p2)} order by b.bank_name`,
          p2 as never[]
        )
      ).rows as any[]
      const p3: unknown[] = [t]
      const branches = (
        await scope.trx.rawQuery(
          `select id, code, name, legal_entity_id from branches where tenant_id = ?${leIn('legal_entity_id', les, p3)} order by code`,
          p3 as never[]
        )
      ).rows as any[]
      const categories = (
        await scope.trx.rawQuery(
          `select id, code, name, direction from treasury_categories where tenant_id = ? and status = 'ACTIVE' order by code`,
          [t]
        )
      ).rows as any[]
      return {
        legalEntities: entities.map((e) => ({
          id: e.id as string,
          code: e.code as string,
          name: e.legal_name as string,
          functionalCurrency: String(e.functional_currency).trim(),
          canManage: covers(s.accounts, e.id),
        })),
        bankAccounts: banks.map((b) => ({
          id: b.id as string,
          legalEntityId: b.legal_entity_id as string,
          bankName: b.bank_name as string,
          holderName: b.holder_name as string,
          identifier: maskIdentifier(b.iban ?? b.account_number),
          currency: String(b.currency).trim(),
        })),
        branches: branches.map((b) => ({
          id: b.id as string,
          code: b.code as string,
          name: b.name as string,
          legalEntityId: b.legal_entity_id as string,
        })),
        categories: categories.map((c) => ({
          id: c.id as string,
          code: c.code as string,
          name: c.name as string,
          direction: c.direction as string,
        })),
        kinds: TX_KINDS,
        statuses: TX_STATUSES,
      }
    })
  }

  list(
    context: TenantContext,
    f: {
      kind?: string
      legalEntityId?: string
      status?: string
      q?: string
      limit: number
      offset: number
    }
  ) {
    return runInTenant(context, async (scope) => {
      const les = visibleEntities(await scopesOf(scope))
      if (les !== null && !les.length) throw denied('Não pode consultar a tesouraria.')
      const params: unknown[] = [context.tenantId]
      let where = `a.tenant_id = ?${leIn('a.legal_entity_id', les, params)}`
      if (f.kind) ((where += ' and a.kind = ?'), params.push(f.kind))
      if (f.status) ((where += ' and a.status = ?'), params.push(f.status))
      if (f.legalEntityId && isUuid(f.legalEntityId))
        ((where += ' and a.legal_entity_id = ?'), params.push(f.legalEntityId))
      if (f.q) {
        const like = `%${f.q.toLowerCase()}%`
        where += ' and (lower(a.code) like ? or lower(a.name) like ?)'
        params.push(like, like)
      }
      const from = `from financial_accounts a join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
        left join branches b on b.tenant_id = a.tenant_id and b.id = a.branch_id
        left join bank_accounts ba on ba.tenant_id = a.tenant_id and ba.id = a.bank_account_id
        left join cash_sessions s on s.tenant_id = a.tenant_id and s.financial_account_id = a.id and s.status = 'OPEN'
        where ${where}`
      const total = (
        (await scope.trx.rawQuery(`select count(*)::int as n ${from}`, params as never[]))
          .rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `select a.*, le.code as le_code, b.code as br_code, ba.bank_name, ba.holder_name, ba.iban, ba.account_number,
              ba.status as bank_status, s.id as session_id, s.opened_at as session_opened_at
           ${from} order by le.code, a.kind, a.code limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return {
        total,
        items: rows.map((a) => ({
          ...accountView(
            a,
            a.bank_account_id
              ? {
                  id: a.bank_account_id,
                  bank_name: a.bank_name,
                  holder_name: a.holder_name,
                  iban: a.iban,
                  account_number: a.account_number,
                  status: a.bank_status,
                }
              : null,
            null
          ),
          sessionOpen: !!a.session_id,
        })),
      }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      await accountRow(scope, id)
      return accountDetail(scope, id)
    })
  }

  create(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const v = normalizeAccount(raw)
      fail(v.issues)
      const t = context.tenantId
      const le = (
        await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ? and id = ?`, [
          t,
          v.legalEntityId,
        ])
      ).rows[0]
      // Entidade de outra empresa (ou inexistente): não existe para quem pede.
      if (!le) throw ApiError.notFound()
      if (!covers((await scopesOf(scope)).accounts, v.legalEntityId))
        throw denied('Não gere contas financeiras desta entidade.')
      let currency = v.currency
      if (v.kind === 'BANK') {
        const b = (
          await scope.trx.rawQuery(
            `select * from bank_accounts where tenant_id = ? and id = ? for share`,
            [t, v.bankAccountId] as never[]
          )
        ).rows[0] as any
        if (!b || b.legal_entity_id !== v.legalEntityId || b.status !== 'ACTIVE')
          fail([
            {
              path: 'bankAccountId',
              code: 'NOT_FOUND',
              message: 'Conta bancária aprovada (activa) da mesma entidade.',
            },
          ])
        currency = String(b.currency).trim()
      }
      if (v.branchId) {
        const br = (
          await scope.trx.rawQuery(
            `select legal_entity_id from branches where tenant_id = ? and id = ?`,
            [t, v.branchId]
          )
        ).rows[0] as any
        if (!br || br.legal_entity_id !== v.legalEntityId)
          fail([{ path: 'branchId', code: 'NOT_FOUND', message: 'Filial da mesma entidade.' }])
      }
      let id: string
      try {
        await scope.trx.rawQuery('savepoint account')
        id = (
          (
            await scope.trx.rawQuery(
              `insert into financial_accounts (tenant_id, legal_entity_id, branch_id, kind, code, name, currency,
                  bank_account_id, allow_negative, created_by, updated_by)
               values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
              [
                t,
                v.legalEntityId,
                v.branchId,
                v.kind,
                v.code,
                v.name,
                currency,
                v.bankAccountId,
                v.allowNegative,
                context.userId,
                context.userId,
              ] as never[]
            )
          ).rows[0] as any
        ).id
        await scope.trx.rawQuery('release savepoint account')
      } catch (e: any) {
        if (e?.code !== '23505') throw e
        if (String(e.constraint).includes('bank'))
          throw ApiError.conflict(
            'BANK_ACCOUNT_LINKED',
            'Esta conta bancária já tem conta financeira.'
          )
        throw ApiError.conflict('CODE_TAKEN', 'Já existe uma conta financeira com este código.')
      }
      // Saldo inicial: movimento pendente, confirmado por outra pessoa como qualquer outro.
      if (v.opening !== null)
        await scope.trx.rawQuery(
          `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, direction, kind, amount,
              currency, value_date, description, created_by, updated_by)
           values (?, ?, ?, 'IN', 'OPENING', ?, ?, ?, ?, ?, ?)`,
          [
            t,
            v.legalEntityId,
            id,
            money(v.opening),
            currency,
            v.openingDate,
            'Saldo inicial',
            context.userId,
            context.userId,
          ] as never[]
        )
      await audit(scope, {
        action: 'financial_account.created',
        entityType: 'financial_account',
        entityId: id,
        metadata: {
          kind: v.kind,
          code: v.code,
          currency,
          openingBalance: v.opening === null ? null : money(v.opening),
        },
      })
      return accountDetail(scope, id)
    })
  }

  update(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const a = await accountRow(scope, id, true)
      const g = rights(await scopesOf(scope), a.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.accounts) throw denied('Não gere contas financeiras desta entidade.')
      if (Number(raw.expectedVersion) !== Number(a.version))
        throw ApiError.versionConflict(Number(a.version))
      const issues: ErrorDetail[] = []
      const name =
        raw.name === undefined
          ? a.name
          : typeof raw.name === 'string'
            ? raw.name.trim().slice(0, 120)
            : ''
      if (!name) issues.push({ path: 'name', code: 'REQUIRED', message: 'Nome da conta.' })
      const status = raw.status === undefined ? a.status : raw.status
      if (!['ACTIVE', 'INACTIVE'].includes(status as string))
        issues.push({ path: 'status', code: 'INVALID', message: 'Activa ou inactiva.' })
      const allowNegative =
        raw.allowNegative === undefined ? !!a.allow_negative : raw.allowNegative === true
      fail(issues)
      if (status === 'INACTIVE' && a.status === 'ACTIVE') {
        if (await openSession(scope, id))
          throw ApiError.conflict('SESSION_OPEN', 'Feche a caixa antes de desactivar a conta.')
        const pending = (
          await scope.trx.rawQuery(
            `select 1 from treasury_transactions where tenant_id = ? and financial_account_id = ? and status = 'PENDING' limit 1`,
            [context.tenantId, id]
          )
        ).rows[0]
        if (pending)
          throw ApiError.conflict('PENDING_TRANSACTIONS', 'Há movimentos pendentes nesta conta.')
      }
      if (!allowNegative && dbCents(a.balance) < 0n)
        throw ApiError.conflict(
          'NEGATIVE_BALANCE',
          'O saldo está negativo: não pode deixar de o permitir.'
        )
      await scope.trx.rawQuery(
        `update financial_accounts set name = ?, status = ?, allow_negative = ?, version = version + 1, updated_at = now(),
            updated_by = ? where tenant_id = ? and id = ?`,
        [name, status, allowNegative, context.userId, context.tenantId, id] as never[]
      )
      await audit(scope, {
        action: 'financial_account.updated',
        entityType: 'financial_account',
        entityId: id,
        changes: {
          ...(name !== a.name ? { name: { from: a.name, to: name } } : {}),
          ...(status !== a.status ? { status: { from: a.status, to: status } } : {}),
          ...(allowNegative !== !!a.allow_negative
            ? { allowNegative: { from: !!a.allow_negative, to: allowNegative } }
            : {}),
        },
      })
      return accountDetail(scope, id)
    })
  }

  sessions(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const a = await accountRow(scope, id)
      if (!rights(await scopesOf(scope), a.legal_entity_id).read) throw ApiError.notFound()
      const rows = (
        await scope.trx.rawQuery(
          `select s.*, ou.full_name as opener, cu.full_name as closer from cash_sessions s
             left join users ou on ou.id = s.opened_by left join users cu on cu.id = s.closed_by
            where s.tenant_id = ? and s.financial_account_id = ? order by s.opened_at desc limit 50`,
          [context.tenantId, id]
        )
      ).rows as any[]
      return rows.map(sessionView)
    })
  }

  /** Abrir a caixa: conta-se o dinheiro; a diferença para o saldo fica registada (com motivo). */
  openSession(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const a = await accountRow(scope, id, true)
      const g = rights(await scopesOf(scope), a.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.cash) throw denied('Não opera caixas desta entidade.')
      if (a.kind !== 'CASH') throw ApiError.conflict('NOT_CASH', 'Só as caixas têm sessões.')
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A caixa está inactiva.')
      if (await openSession(scope, id))
        throw ApiError.conflict('SESSION_OPEN', 'A caixa já está aberta.')
      const expected = dbCents(a.balance)
      const c = normalizeCount(raw, expected)
      fail(c.issues)
      let session: any
      try {
        await scope.trx.rawQuery('savepoint session')
        session = (
          await scope.trx.rawQuery(
            `insert into cash_sessions (tenant_id, legal_entity_id, financial_account_id, opened_by, opening_expected,
                opening_counted, opening_reason, created_by, updated_by)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
            [
              context.tenantId,
              a.legal_entity_id,
              id,
              context.userId,
              money(expected),
              money(c.counted),
              c.difference === 0n ? null : c.reason,
              context.userId,
              context.userId,
            ] as never[]
          )
        ).rows[0]
        await scope.trx.rawQuery('release savepoint session')
      } catch (e: any) {
        if (e?.code === '23505') throw ApiError.conflict('SESSION_OPEN', 'A caixa já está aberta.')
        throw e
      }
      await cashDifference(scope, a, session.id, c.difference, c.reason, 'abertura')
      await audit(scope, {
        action: 'cash_session.opened',
        entityType: 'cash_session',
        entityId: session.id,
        metadata: { account: a.code, expected: money(expected), counted: money(c.counted) },
      })
      return accountDetail(scope, id)
    })
  }

  closeSession(context: TenantContext, sessionId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(sessionId)) throw ApiError.notFound()
      const s0 = (
        await scope.trx.rawQuery(`select * from cash_sessions where tenant_id = ? and id = ?`, [
          context.tenantId,
          sessionId,
        ])
      ).rows[0] as any
      if (!s0) throw ApiError.notFound()
      const a = await accountRow(scope, s0.financial_account_id, true)
      const g = rights(await scopesOf(scope), a.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.cash) throw denied('Não opera caixas desta entidade.')
      const s = (
        await scope.trx.rawQuery(
          `select * from cash_sessions where tenant_id = ? and id = ? for update`,
          [context.tenantId, sessionId]
        )
      ).rows[0] as any
      if (s.status !== 'OPEN') throw ApiError.conflict('INVALID_STATE', 'A sessão já está fechada.')
      if (Number(raw.expectedVersion) !== Number(s.version))
        throw ApiError.versionConflict(Number(s.version))
      const pending = (
        await scope.trx.rawQuery(
          `select 1 from treasury_transactions where tenant_id = ? and financial_account_id = ? and status = 'PENDING' limit 1`,
          [context.tenantId, a.id]
        )
      ).rows[0]
      if (pending)
        throw ApiError.conflict(
          'PENDING_TRANSACTIONS',
          'Há movimentos pendentes nesta caixa: confirme-os ou cancele-os antes de fechar.'
        )
      const expected = dbCents(a.balance)
      const c = normalizeCount(raw, expected)
      fail(c.issues)
      await cashDifference(scope, a, s.id, c.difference, c.reason, 'fecho')
      await scope.trx.rawQuery(
        `update cash_sessions set status = 'CLOSED', closed_by = ?, closed_at = now(), closing_expected = ?, closing_counted = ?,
            closing_reason = ?, version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [
          context.userId,
          money(expected),
          money(c.counted),
          c.difference === 0n ? null : c.reason,
          context.userId,
          context.tenantId,
          s.id,
        ] as never[]
      )
      await audit(scope, {
        action: 'cash_session.closed',
        entityType: 'cash_session',
        entityId: s.id,
        metadata: { account: a.code, expected: money(expected), counted: money(c.counted) },
      })
      return accountDetail(scope, a.id)
    })
  }
}

/** Diferença de contagem: movimento confirmado (sobra entra, falta sai) ligado à sessão, com o motivo. */
async function cashDifference(
  scope: TenantScope,
  a: any,
  sessionId: string,
  difference: bigint,
  reason: string | null,
  moment: string
) {
  if (difference === 0n) return
  const direction: Direction = difference > 0n ? 'IN' : 'OUT'
  const amount = difference > 0n ? difference : -difference
  if (direction === 'OUT') assertFunds(a, -amount)
  const tx = (
    await scope.trx.rawQuery(
      `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, cash_session_id, direction, kind,
          amount, currency, value_date, description, status, confirmed_by, confirmed_at, decision_reason, created_by, updated_by)
       values (?, ?, ?, ?, ?, 'CASH_DIFFERENCE', ?, ?, ?, ?, 'CONFIRMED', ?, now(), ?, ?, ?) returning *`,
      [
        scope.context.tenantId,
        a.legal_entity_id,
        a.id,
        sessionId,
        direction,
        money(amount),
        String(a.currency).trim(),
        today(),
        `Diferença de caixa na ${moment}`,
        scope.context.userId,
        reason,
        scope.context.userId,
        scope.context.userId,
      ] as never[]
    )
  ).rows[0] as any
  await recordEvent(scope, tx, `${a.code} ${moment}`)
}

export class TreasuryTransactionService {
  list(
    context: TenantContext,
    f: {
      accountId?: string
      legalEntityId?: string
      status?: string
      kind?: string
      direction?: string
      from?: string
      to?: string
      q?: string
      limit: number
      offset: number
    }
  ) {
    return runInTenant(context, async (scope) => {
      const les = visibleEntities(await scopesOf(scope))
      if (les !== null && !les.length) throw denied('Não pode consultar a tesouraria.')
      const params: unknown[] = [context.tenantId]
      let where = `x.tenant_id = ?${leIn('x.legal_entity_id', les, params)}`
      const eq: [string | undefined, string][] = [
        [f.accountId, 'x.financial_account_id'],
        [f.legalEntityId, 'x.legal_entity_id'],
      ]
      for (const [v, col] of eq) if (v && isUuid(v)) ((where += ` and ${col} = ?`), params.push(v))
      if (f.status) ((where += ' and x.status = ?'), params.push(f.status))
      if (f.kind) ((where += ' and x.kind = ?'), params.push(f.kind))
      if (f.direction) ((where += ' and x.direction = ?'), params.push(f.direction))
      if (f.from) ((where += ' and x.value_date >= ?'), params.push(f.from))
      if (f.to) ((where += ' and x.value_date <= ?'), params.push(f.to))
      if (f.q) {
        const like = `%${f.q.toLowerCase()}%`
        where +=
          " and (lower(x.description) like ? or lower(coalesce(x.reference, '')) like ? or lower(coalesce(x.counterparty, '')) like ?)"
        params.push(like, like, like)
      }
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from treasury_transactions x where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${TX_SELECT} where ${where} order by x.value_date desc, x.created_at desc, x.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((r) => txView(r)) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, (scope) => txDetail(scope, id))
  }

  /** Movimento manual. Na caixa, pelo operador na sessão que abriu: conta logo. Nos outros casos fica pendente. */
  createMovement(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const m = normalizeMovement(raw, today())
      fail(m.issues)
      const t = context.tenantId
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        `${t}:treasury:${m.key}`,
      ])
      const content = hash([
        'MOVE',
        m.accountId,
        m.direction,
        money(m.amount),
        m.valueDate,
        m.categoryId,
        m.description,
        m.reference,
        m.counterparty,
      ])
      const prev = await existingRequest(scope, m.key, content)
      if (prev) return txDetail(scope, prev)
      const accounts = await lockAccounts(scope, [m.accountId])
      const a = accounts.get(m.accountId)
      const g = rights(await scopesOf(scope), a.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      const session = a.kind === 'CASH' ? await openSession(scope, a.id) : null
      const immediate = a.kind === 'CASH' && g.cash && session?.opened_by === context.userId
      if (!immediate && !g.treasury)
        throw denied(
          a.kind === 'CASH'
            ? 'Só regista na caixa quem a abriu ou quem gere a tesouraria desta entidade.'
            : 'Não regista movimentos de tesouraria desta entidade.'
        )
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
      const cat = (
        await scope.trx.rawQuery(
          `select * from treasury_categories where tenant_id = ? and id = ?`,
          [t, m.categoryId] as never[]
        )
      ).rows[0] as any
      if (
        !cat ||
        cat.status !== 'ACTIVE' ||
        (cat.direction !== 'BOTH' && cat.direction !== m.direction)
      )
        fail([
          { path: 'categoryId', code: 'INVALID', message: 'Categoria activa para este sentido.' },
        ])
      if (immediate) assertFunds(a, signed(m.direction, m.amount))
      const tx = (
        await scope.trx.rawQuery(
          `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, cash_session_id, direction, kind,
              category_id, amount, currency, value_date, reference, description, counterparty, status, confirmed_by, confirmed_at,
              request_key, request_hash, created_by, updated_by)
           values (?, ?, ?, ?, ?, 'MANUAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ${immediate ? 'now()' : 'null'}, ?, ?, ?, ?) returning *`,
          [
            t,
            a.legal_entity_id,
            a.id,
            immediate ? session.id : null,
            m.direction,
            m.categoryId,
            money(m.amount),
            String(a.currency).trim(),
            m.valueDate,
            m.reference,
            m.description,
            m.counterparty,
            immediate ? 'CONFIRMED' : 'PENDING',
            immediate ? context.userId : null,
            m.key,
            content,
            context.userId,
            context.userId,
          ] as never[]
        )
      ).rows[0] as any
      if (immediate) await recordEvent(scope, tx, `${a.code} ${m.reference ?? m.description}`)
      await audit(scope, {
        action: immediate ? 'treasury.movement_recorded' : 'treasury.movement_registered',
        entityType: 'treasury_transaction',
        entityId: tx.id,
        metadata: {
          account: a.code,
          direction: m.direction,
          amount: money(m.amount),
          currency: tx.currency,
        },
      })
      return txDetail(scope, tx.id)
    })
  }

  /** Transferência: duas pernas pendentes (saída e entrada) confirmadas juntas por outra pessoa. */
  createTransfer(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const v = normalizeTransfer(raw, today())
      fail(v.issues)
      const t = context.tenantId
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        `${t}:treasury:${v.key}`,
      ])
      const content = hash([
        'TRANSFER',
        v.fromId,
        v.toId,
        money(v.amountOut),
        v.amountIn === null ? null : money(v.amountIn),
        v.valueDate,
        v.reference,
        v.description,
      ])
      const prev = await existingRequest(scope, v.key, content)
      if (prev) return txDetail(scope, prev)
      const accounts = await lockAccounts(scope, [v.fromId, v.toId])
      const from = accounts.get(v.fromId)
      const to = accounts.get(v.toId)
      const s = await scopesOf(scope)
      if (!rights(s, from.legal_entity_id).read || !rights(s, to.legal_entity_id).read)
        throw ApiError.notFound()
      if (from.legal_entity_id !== to.legal_entity_id)
        fail([
          {
            path: 'toAccountId',
            code: 'OTHER_ENTITY',
            message: 'Transferências só entre contas da mesma entidade legal.',
          },
        ])
      if (!covers(s.treasury, from.legal_entity_id))
        throw denied('Não regista movimentos de tesouraria desta entidade.')
      if (from.status !== 'ACTIVE' || to.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'Uma das contas está inactiva.')
      const sameCurrency = String(from.currency).trim() === String(to.currency).trim()
      const amountIn = v.amountIn ?? (sameCurrency ? v.amountOut : null)
      if (amountIn === null)
        fail([
          {
            path: 'amountIn',
            code: 'REQUIRED',
            message: 'Moedas diferentes: indique o montante recebido.',
          },
        ])
      if (sameCurrency && amountIn !== v.amountOut)
        fail([
          {
            path: 'amountIn',
            code: 'MISMATCH',
            message: 'Na mesma moeda, o montante recebido é o enviado.',
          },
        ])
      const transferId = (await scope.trx.rawQuery('select gen_random_uuid() as id')).rows[0].id
      let outId = ''
      for (const [acc, direction, amount] of [
        [from, 'OUT', v.amountOut],
        [to, 'IN', amountIn!],
      ] as const) {
        const r = (
          await scope.trx.rawQuery(
            `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, direction, kind, amount,
                currency, value_date, reference, description, transfer_id, request_key, request_hash, created_by, updated_by)
             values (?, ?, ?, ?, 'TRANSFER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
            [
              t,
              acc.legal_entity_id,
              acc.id,
              direction,
              money(amount),
              String(acc.currency).trim(),
              v.valueDate,
              v.reference,
              v.description,
              transferId,
              v.key,
              content,
              context.userId,
              context.userId,
            ] as never[]
          )
        ).rows[0] as any
        if (direction === 'OUT') outId = r.id
      }
      await audit(scope, {
        action: 'treasury.transfer_registered',
        entityType: 'treasury_transaction',
        entityId: outId,
        metadata: {
          from: from.code,
          to: to.code,
          amount: money(v.amountOut),
          amountIn: money(amountIn!),
        },
      })
      return txDetail(scope, outId)
    })
  }

  /** Confirmar (outra pessoa): o movimento passa a contar; a transferência confirma as duas pernas. */
  confirm(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const x0 = await headOf(scope, id)
      const g = rights(await scopesOf(scope), x0.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.confirm) throw denied('Não confirma movimentos de tesouraria desta entidade.')
      const ids = x0.transfer_id
        ? (
            (
              await scope.trx.rawQuery(
                `select financial_account_id from treasury_transactions where tenant_id = ? and transfer_id = ?`,
                [context.tenantId, x0.transfer_id]
              )
            ).rows as any[]
          ).map((r) => r.financial_account_id as string)
        : [x0.financial_account_id as string]
      const accounts = await lockAccounts(scope, ids)
      const rows = await lockTx(scope, x0.transfer_id ? 'transfer_id = ?' : 'id = ?', [
        x0.transfer_id ?? id,
      ])
      const head = rows.find((r) => r.id === id)!
      if (head.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'O movimento já não está pendente.')
      if (Number(raw.expectedVersion) !== Number(head.version))
        throw ApiError.versionConflict(Number(head.version))
      if (head.created_by === context.userId)
        throw ApiError.conflict('SELF_CONFIRMATION', 'Quem registou o movimento não o confirma.')
      for (const a of accounts.values())
        if (a.status !== 'ACTIVE')
          throw ApiError.conflict('ACCOUNT_INACTIVE', `A conta ${a.code} está inactiva.`)
      await confirmRows(scope, rows, accounts)
      const out = rows.find((r) => r.direction === 'OUT') ?? rows[0]
      const ref = rows.map((r) => accounts.get(r.financial_account_id).code).join('→')
      await recordEvent(scope, out, `${ref} ${head.reference ?? head.description}`)
      await audit(scope, {
        action: 'treasury.movement_confirmed',
        entityType: 'treasury_transaction',
        entityId: id,
        metadata: { legs: rows.length, amount: money(dbCents(head.amount)) },
      })
      return txDetail(scope, id)
    })
  }

  cancel(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const x0 = await headOf(scope, id)
      const g = rights(await scopesOf(scope), x0.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.treasury && !g.confirm) throw denied('Não gere a tesouraria desta entidade.')
      const reason = reasonOf(raw.reason)
      if (!reason)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      const rows = await lockTx(scope, x0.transfer_id ? 'transfer_id = ?' : 'id = ?', [
        x0.transfer_id ?? id,
      ])
      const head = rows.find((r) => r.id === id)!
      if (head.status !== 'PENDING')
        throw ApiError.conflict(
          'INVALID_STATE',
          'Só um movimento pendente se cancela; o confirmado estorna-se.'
        )
      if (Number(raw.expectedVersion) !== Number(head.version))
        throw ApiError.versionConflict(Number(head.version))
      for (const r of rows)
        await scope.trx.rawQuery(
          `update treasury_transactions set status = 'CANCELLED', decision_reason = ?, version = version + 1, updated_at = now(),
              updated_by = ? where tenant_id = ? and id = ?`,
          [reason, context.userId, context.tenantId, r.id] as never[]
        )
      await audit(scope, {
        action: 'treasury.movement_cancelled',
        entityType: 'treasury_transaction',
        entityId: id,
        metadata: { reason },
      })
      return txDetail(scope, id)
    })
  }

  /** Estorno: contra-movimento confirmado (um por movimento; a transferência estorna as duas pernas). */
  reverse(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const x0 = await headOf(scope, id)
      const g = rights(await scopesOf(scope), x0.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.confirm) throw denied('Não estorna movimentos de tesouraria desta entidade.')
      const reason = reasonOf(raw.reason)
      if (!reason)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      const ids = x0.transfer_id
        ? (
            (
              await scope.trx.rawQuery(
                `select financial_account_id from treasury_transactions where tenant_id = ? and transfer_id = ?`,
                [context.tenantId, x0.transfer_id]
              )
            ).rows as any[]
          ).map((r) => r.financial_account_id as string)
        : [x0.financial_account_id as string]
      const accounts = await lockAccounts(scope, ids)
      const rows = await lockTx(scope, x0.transfer_id ? 'transfer_id = ?' : 'id = ?', [
        x0.transfer_id ?? id,
      ])
      const head = rows.find((r) => r.id === id)!
      if (head.status !== 'CONFIRMED')
        throw ApiError.conflict(
          'INVALID_STATE',
          'Só um movimento confirmado se estorna; o pendente cancela-se.'
        )
      if (head.kind === 'REVERSAL')
        throw ApiError.conflict('INVALID_STATE', 'Um estorno não se estorna.')
      // A liquidação de um pagamento ou recebimento mexe também na origem (factura, obrigação): não se estorna aqui.
      if (head.kind === 'SETTLEMENT')
        throw ApiError.conflict(
          'SETTLEMENT_MOVEMENT',
          'Este movimento é a liquidação de um pagamento ou recebimento: corrige-se pelo próprio pagamento.'
        )
      if (Number(raw.expectedVersion) !== Number(head.version))
        throw ApiError.versionConflict(Number(head.version))
      const done = (
        await scope.trx.rawQuery(
          `select 1 from treasury_transactions where tenant_id = ? and reversal_of_id = any(?::uuid[]) limit 1`,
          [context.tenantId, rows.map((r) => r.id)] as never[]
        )
      ).rows[0]
      if (done) throw ApiError.conflict('ALREADY_REVERSED', 'Este movimento já foi estornado.')
      const created: any[] = []
      try {
        await scope.trx.rawQuery('savepoint reversal')
        for (const r of rows) {
          const n = (
            await scope.trx.rawQuery(
              `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, direction, kind, category_id,
                  amount, currency, value_date, reference, description, counterparty, reversal_of_id, decision_reason,
                  created_by, updated_by)
               values (?, ?, ?, ?, 'REVERSAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
              [
                context.tenantId,
                r.legal_entity_id,
                r.financial_account_id,
                r.direction === 'IN' ? 'OUT' : 'IN',
                r.category_id,
                r.amount,
                r.currency,
                today(),
                r.reference,
                `Estorno: ${r.description}`.slice(0, 300),
                r.counterparty,
                r.id,
                reason,
                context.userId,
                context.userId,
              ] as never[]
            )
          ).rows[0] as any
          created.push(n)
        }
        await scope.trx.rawQuery('release savepoint reversal')
      } catch (e: any) {
        if (e?.code === '23505')
          throw ApiError.conflict('ALREADY_REVERSED', 'Este movimento já foi estornado.')
        throw e
      }
      await confirmRows(scope, created, accounts)
      const outRev =
        created.find(
          (r) => r.reversal_of_id === (rows.find((x) => x.direction === 'OUT') ?? rows[0]).id
        ) ?? created[0]
      await recordEvent(
        scope,
        outRev,
        `Estorno ${rows.map((r) => accounts.get(r.financial_account_id).code).join('→')}`
      )
      await audit(scope, {
        action: 'treasury.movement_reversed',
        entityType: 'treasury_transaction',
        entityId: id,
        metadata: { reason, reversals: created.map((r) => r.id) },
      })
      return txDetail(scope, created.find((r) => r.reversal_of_id === id)?.id ?? created[0].id)
    })
  }

  events(context: TenantContext, f: { status?: string; limit: number; offset: number }) {
    return runInTenant(context, async (scope) => {
      const les = visibleEntities(await scopesOf(scope))
      if (les !== null && !les.length) throw denied('Não pode consultar a tesouraria.')
      const params: unknown[] = [context.tenantId]
      let where = `e.tenant_id = ?${leIn('e.legal_entity_id', les, params)}`
      if (f.status) ((where += ' and e.status = ?'), params.push(f.status))
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_accounting_events e where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `select e.*, e.occurred_on::text as d, je.number as entry_number, pe.entry_id from finance_accounting_events e
             left join posting_events pe on pe.tenant_id = e.tenant_id and pe.id = e.posting_event_id
             left join journal_entries je on je.tenant_id = e.tenant_id and je.id = pe.entry_id
            where ${where} order by e.created_at desc, e.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map(eventView) }
    })
  }

  /** Repetir um evento falhado (depois de configurar a regra ou o câmbio); nunca duplica o lançamento. */
  retryEvent(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const e = (
        await scope.trx.rawQuery(
          `select * from finance_accounting_events where tenant_id = ? and id = ? for update`,
          [context.tenantId, id]
        )
      ).rows[0] as any
      if (!e) throw ApiError.notFound()
      const g = rights(await scopesOf(scope), e.legal_entity_id)
      if (!g.read) throw ApiError.notFound()
      if (!g.treasury) throw denied('Não gere a tesouraria desta entidade.')
      if (e.status !== 'FAILED' && e.status !== 'PENDING')
        throw ApiError.conflict('INVALID_STATE', 'Só um evento falhado se repete.')
      if (Number(raw.expectedVersion) !== Number(e.version))
        throw ApiError.versionConflict(Number(e.version))
      const status = await send(scope, id)
      await audit(scope, {
        action: 'treasury.event_retried',
        entityType: 'finance_accounting_event',
        entityId: id,
        metadata: { status },
      })
      return (await financeAccountingOf(scope, [e.transaction_id])).find((x) => x.id === id)!
    })
  }
}

async function headOf(scope: TenantScope, id: string) {
  if (!isUuid(id)) throw ApiError.notFound()
  const x = (
    await scope.trx.rawQuery(`select * from treasury_transactions where tenant_id = ? and id = ?`, [
      scope.context.tenantId,
      id,
    ])
  ).rows[0] as any
  if (!x) throw ApiError.notFound()
  return x
}

/** Pedido já feito com esta chave: o mesmo conteúdo devolve o movimento; outro conteúdo é recusado. */
async function existingRequest(scope: TenantScope, key: string, content: string) {
  const r = (
    await scope.trx.rawQuery(
      `select id, request_hash, legal_entity_id from treasury_transactions where tenant_id = ? and request_key = ?
        order by direction desc limit 1`,
      [scope.context.tenantId, key]
    )
  ).rows[0] as any
  if (!r) return null
  if (!rights(await scopesOf(scope), r.legal_entity_id).read) throw ApiError.notFound()
  if (r.request_hash !== content)
    throw ApiError.conflict('IDEMPOTENCY_MISMATCH', 'Esta chave já foi usada num pedido diferente.')
  return r.id as string
}

/** Contrato de leitura para os próximos blocos (pagamentos, conciliação, painel): saldos das contas de uma entidade. */
export async function financialBalances(scope: TenantScope, legalEntityId: string) {
  const rows = (
    await scope.trx.rawQuery(
      `select id, kind, code, name, currency, balance from financial_accounts where tenant_id = ? and legal_entity_id = ?
        and status = 'ACTIVE' order by kind, code`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows as any[]
  return rows.map((a) => ({
    id: a.id as string,
    kind: a.kind as AccountKind,
    code: a.code as string,
    name: a.name as string,
    currency: String(a.currency).trim(),
    balance: money(dbCents(a.balance)),
  }))
}
