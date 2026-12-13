import { createHash } from 'node:crypto'
import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { syncTitles } from '#modules/finance/application/titles_service'
import { createPaymentIn, executePaymentIn } from '#modules/finance/application/payments_service'
import { cents, dbCents, money, requestContent, requestKey } from '#modules/finance/domain/treasury'
import { partyKey } from '#modules/finance/domain/payments'

/*
 * Instruções e lotes de pagamento (Prompt 11, bloco 11.4). Permissões no âmbito da entidade legal:
 * - `finance.batches.read` consulta;
 * - `finance.batches.manage` prepara (rascunho, instruções), submete e cancela;
 * - `finance.batches.approve` aprova ou rejeita — nunca quem preparou ou submeteu;
 * - `finance.batches.execute` executa o aprovado — nunca quem preparou ou submeteu.
 *
 * Aprovado ≠ executado. Na execução, as instruções de cada contraparte tornam-se um pagamento das Finanças (11.3),
 * registado em nome de quem preparou e executado por quem executa, cada um num savepoint: o que a origem recusar fica
 * FALHADO com o motivo e o resto segue. O saldo da conta tem de cobrir o lote todo antes de começar.
 */

const today = () => new Date().toISOString().slice(0, 10)
const DATE = /^\d{4}-\d{2}-\d{2}$/
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)
const openOf = (t: any) => dbCents(t.amount) + dbCents(t.adjustments) - dbCents(t.settled)
const METHODS = ['TRANSFER', 'CHEQUE', 'CASH', 'OTHER'] as const

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.batches.read'),
    manage: await permissionScope(scope, 'finance.batches.manage'),
    approve: await permissionScope(scope, 'finance.batches.approve'),
    execute: await permissionScope(scope, 'finance.batches.execute'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) => Object.values(s).some((x) => covers(x, le))
function visible(s: Scopes) {
  const all = Object.values(s)
  if (all.some((x) => x.tenant)) return null
  return [...new Set(all.flatMap((x) => [...x.legalEntityIds]))]
}

async function lockBatch(scope: TenantScope, id: string) {
  if (!isUuid(id)) throw ApiError.notFound()
  const b = (
    await scope.trx.rawQuery(
      `select *, value_date::text as vd from finance_payment_batches where tenant_id = ? and id = ? for update`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
  if (!b) throw ApiError.notFound()
  return b
}
function versionCheck(b: any, raw: Record<string, unknown>) {
  if (Number(raw.expectedVersion) !== Number(b.version))
    throw ApiError.versionConflict(Number(b.version))
}
function reasonOf(raw: Record<string, unknown>) {
  const r = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 300) : ''
  if (r.length < 5)
    fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
  return r
}

async function setBatch(
  scope: TenantScope,
  id: string,
  fields: Record<string, unknown>,
  raw: string[] = []
) {
  const cols = Object.keys(fields)
  await scope.trx.rawQuery(
    `update finance_payment_batches set ${[...cols.map((c) => `${c} = ?`), ...raw, 'version = version + 1', 'updated_at = now()', 'updated_by = ?'].join(', ')}
      where tenant_id = ? and id = ?`,
    [...cols.map((c) => fields[c]), scope.context.userId, scope.context.tenantId, id] as never[]
  )
}

/** Recalcula as linhas e o total de um lote em rascunho. */
async function refreshTotals(scope: TenantScope, id: string) {
  const r = (
    await scope.trx.rawQuery(
      `select count(*)::int as n, coalesce(sum(amount), 0)::text as total from finance_payment_instructions
        where tenant_id = ? and batch_id = ?`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
  await setBatch(scope, id, { lines_count: r.n, total: money(dbCents(r.total)) })
}

/** Liberta as instruções de um lote que terminou sem execução (os títulos podem voltar a outro lote). */
async function release(scope: TenantScope, id: string) {
  await scope.trx.rawQuery(
    `update finance_payment_instructions set active = false, version = version + 1, updated_at = now(), updated_by = ?
      where tenant_id = ? and batch_id = ? and active`,
    [scope.context.userId, scope.context.tenantId, id]
  )
}

/** Instruções cujo montante passa o em aberto actual do título (depois de sincronizar a carteira). */
async function overOpen(scope: TenantScope, b: any) {
  await syncTitles(scope, [b.legal_entity_id])
  const rows = (
    await scope.trx.rawQuery(
      `select i.amount, t.origin_ref, t.amount as t_amount, t.adjustments, t.settled, t.status from finance_payment_instructions i
         join finance_titles t on t.tenant_id = i.tenant_id and t.id = i.title_id
        where i.tenant_id = ? and i.batch_id = ? and i.status = 'PENDING'`,
      [scope.context.tenantId, b.id]
    )
  ).rows as any[]
  return rows
    .filter(
      (r) =>
        dbCents(r.amount) >
        openOf({ amount: r.t_amount, adjustments: r.adjustments, settled: r.settled })
    )
    .map((r) => ({
      path: 'instructions',
      code: 'OVER_OPEN',
      message: `${r.origin_ref} já só tem ${money(openOf({ amount: r.t_amount, adjustments: r.adjustments, settled: r.settled }))} em aberto.`,
    }))
}

const BATCH_SELECT = `select b.*, b.value_date::text as vd, a.code as acc_code, a.name as acc_name, a.kind as acc_kind,
    le.code as le_code, cu.full_name as creator, su.full_name as submitter, au.full_name as approver, eu.full_name as executor
  from finance_payment_batches b
  join financial_accounts a on a.tenant_id = b.tenant_id and a.id = b.financial_account_id
  join legal_entities le on le.tenant_id = b.tenant_id and le.id = b.legal_entity_id
  left join users cu on cu.id = b.created_by
  left join users su on su.id = b.submitted_by
  left join users au on au.id = b.approved_by
  left join users eu on eu.id = b.executed_by`

function batchView(b: any, s?: Scopes, me?: string | null) {
  const le = b.legal_entity_id as string
  const preparer = me === b.created_by || me === b.submitted_by
  return {
    id: b.id as string,
    version: Number(b.version),
    legalEntity: { id: le, code: b.le_code as string },
    account: {
      id: b.financial_account_id as string,
      code: b.acc_code as string,
      name: b.acc_name as string,
      kind: b.acc_kind as string,
    },
    currency: String(b.currency).trim(),
    valueDate: b.vd as string,
    method: b.method as string,
    reference: b.reference as string,
    description: (b.description as string) ?? null,
    status: b.status as string,
    linesCount: Number(b.lines_count),
    total: money(dbCents(b.total)),
    executedCount: Number(b.executed_count),
    failedCount: Number(b.failed_count),
    decisionReason: (b.decision_reason as string) ?? null,
    createdBy: (b.creator as string) ?? null,
    createdAt: new Date(b.created_at).toISOString(),
    submittedBy: (b.submitter as string) ?? null,
    submittedAt: b.submitted_at ? new Date(b.submitted_at).toISOString() : null,
    approvedBy: (b.approver as string) ?? null,
    approvedAt: b.approved_at ? new Date(b.approved_at).toISOString() : null,
    executedBy: (b.executor as string) ?? null,
    executedAt: b.executed_at ? new Date(b.executed_at).toISOString() : null,
    can: s
      ? {
          edit: b.status === 'DRAFT' && covers(s.manage, le),
          submit: b.status === 'DRAFT' && covers(s.manage, le) && Number(b.lines_count) > 0,
          approve: b.status === 'SUBMITTED' && covers(s.approve, le) && !preparer,
          reject: b.status === 'SUBMITTED' && covers(s.approve, le),
          execute: b.status === 'APPROVED' && covers(s.execute, le) && !preparer,
          cancel: ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(b.status) && covers(s.manage, le),
        }
      : undefined,
  }
}

async function detail(scope: TenantScope, id: string, s: Scopes) {
  const t = scope.context.tenantId
  const b = (
    await scope.trx.rawQuery(`${BATCH_SELECT} where b.tenant_id = ? and b.id = ?`, [t, id])
  ).rows[0] as any
  if (!b || !canRead(s, b.legal_entity_id)) throw ApiError.notFound()
  const lines = (
    await scope.trx.rawQuery(
      `select i.*, t.origin_type, t.origin_ref, t.due_date::text as due, t.amount as t_amount, t.adjustments, t.settled
         from finance_payment_instructions i join finance_titles t on t.tenant_id = i.tenant_id and t.id = i.title_id
        where i.tenant_id = ? and i.batch_id = ? order by i.party_label, t.due_date, t.origin_ref`,
      [t, id]
    )
  ).rows as any[]
  return {
    ...batchView(b, s, scope.context.userId),
    instructions: lines.map((i) => ({
      titleId: i.title_id as string,
      originType: i.origin_type as string,
      originRef: i.origin_ref as string,
      party: i.party_label as string,
      dueDate: i.due as string,
      amount: money(dbCents(i.amount)),
      titleOpen: money(
        openOf({ amount: i.t_amount, adjustments: i.adjustments, settled: i.settled })
      ),
      status: i.status as string,
      paymentId: (i.payment_id as string) ?? null,
      error: (i.error as string) ?? null,
    })),
  }
}

export class FinanceBatchService {
  list(
    context: TenantContext,
    f: { status?: string; legalEntityId?: string; q?: string; limit: number; offset: number }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar lotes de pagamento.')
      const params: unknown[] = [context.tenantId]
      let where = 'b.tenant_id = ?'
      if (les !== null) {
        where += ` and b.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      if (f.status) ((where += ' and b.status = ?'), params.push(f.status))
      if (f.legalEntityId && isUuid(f.legalEntityId))
        ((where += ' and b.legal_entity_id = ?'), params.push(f.legalEntityId))
      if (f.q) {
        where += ` and (b.reference ilike ? or coalesce(b.description, '') ilike ?)`
        const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
        params.push(like, like)
      }
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_payment_batches b where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${BATCH_SELECT} where ${where} order by b.created_at desc, b.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((b) => batchView(b)) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      return detail(scope, id, await scopesOf(scope))
    })
  }

  /** Entidades e contas activas onde quem pede pode preparar lotes. */
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar lotes de pagamento.')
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
          .filter((e) => covers(s.manage, e.id))
          .map((e) => ({
            id: e.id as string,
            code: e.code as string,
            name: e.legal_name as string,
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

  /**
   * Títulos a pagar em aberto que podem entrar num lote em rascunho: da sua entidade e moeda; os que já estão noutro
   * lote activo vêm marcados com a referência desse lote.
   */
  candidates(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const t = context.tenantId
      const s = await scopesOf(scope)
      const b = (
        await scope.trx.rawQuery(
          `select legal_entity_id, currency, method from finance_payment_batches where tenant_id = ? and id = ?`,
          [t, id]
        )
      ).rows[0] as any
      if (!b || !canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, b.legal_entity_id))
        throw denied('Não pode preparar lotes nesta entidade.')
      await syncTitles(scope, [b.legal_entity_id])
      const rows = (
        await scope.trx.rawQuery(
          `select f.*, ob.reference as other_batch from finance_titles f
             left join finance_payment_instructions oi on oi.tenant_id = f.tenant_id and oi.title_id = f.id and oi.active
              and oi.batch_id <> ?
             left join finance_payment_batches ob on ob.tenant_id = oi.tenant_id and ob.id = oi.batch_id
            where f.tenant_id = ? and f.legal_entity_id = ? and f.kind = 'PAYABLE' and f.status = 'OPEN' and f.currency = ?
            order by f.party_label, f.due_date, f.origin_ref`,
          [id, t, b.legal_entity_id, b.currency]
        )
      ).rows as any[]
      return rows
        .filter((f) => !(b.method === 'CASH' && f.origin_type === 'PROCUREMENT_INVOICE'))
        .map((f) => ({
          id: f.id as string,
          originType: f.origin_type as string,
          originRef: f.origin_ref as string,
          party: f.party_label as string,
          partyKey: partyKey(f),
          dueDate: day(f.due_date),
          open: money(openOf(f)),
          inBatch: (f.other_batch as string) ?? null,
        }))
    })
  }

  /** Novo lote em rascunho (idempotente pela chave). */
  create(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const issues: ErrorDetail[] = []
      const key = requestKey(raw.requestKey, issues)
      const accountId = typeof raw.accountId === 'string' ? raw.accountId : ''
      if (!isUuid(accountId))
        issues.push({ path: 'accountId', code: 'REQUIRED', message: 'Conta de onde se paga.' })
      const method = raw.method as string
      if (!(METHODS as readonly unknown[]).includes(method))
        issues.push({ path: 'method', code: 'INVALID', message: 'Meio de pagamento.' })
      const valueDate = typeof raw.valueDate === 'string' ? raw.valueDate : ''
      if (!DATE.test(valueDate))
        issues.push({ path: 'valueDate', code: 'REQUIRED', message: 'Data prevista.' })
      const reference = typeof raw.reference === 'string' ? raw.reference.trim().slice(0, 60) : ''
      if (!reference)
        issues.push({
          path: 'reference',
          code: 'REQUIRED',
          message: 'Referência do lote (ordem ao banco).',
        })
      const description =
        typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim().slice(0, 200)
          : null
      fail(issues)
      const t = context.tenantId
      const s = await scopesOf(scope)
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [`${t}:batch:${key}`])
      const prev = (
        await scope.trx.rawQuery(
          `select id, legal_entity_id, financial_account_id, reference from finance_payment_batches where tenant_id = ? and request_key = ?`,
          [t, key]
        )
      ).rows[0] as any
      if (prev) {
        if (!canRead(s, prev.legal_entity_id)) throw ApiError.notFound()
        if (prev.financial_account_id !== accountId || prev.reference !== reference)
          throw ApiError.conflict(
            'IDEMPOTENCY_MISMATCH',
            'Esta chave já foi usada num lote diferente.'
          )
        return detail(scope, prev.id, s)
      }
      const a = (
        await scope.trx.rawQuery(
          `select * from financial_accounts where tenant_id = ? and id = ?`,
          [t, accountId]
        )
      ).rows[0] as any
      if (!a || !canRead(s, a.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, a.legal_entity_id))
        throw denied('Não prepara lotes de pagamento desta entidade.')
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
      if ((method === 'CASH') !== (a.kind === 'CASH'))
        fail([
          {
            path: 'method',
            code: 'ACCOUNT_KIND',
            message:
              a.kind === 'CASH'
                ? 'Uma caixa paga em numerário.'
                : 'Uma conta bancária não paga em numerário.',
          },
        ])
      const id = (
        (
          await scope.trx.rawQuery(
            `insert into finance_payment_batches (tenant_id, legal_entity_id, financial_account_id, currency, value_date, method,
                reference, description, request_key, created_by, updated_by)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
            [
              t,
              a.legal_entity_id,
              a.id,
              String(a.currency).trim(),
              valueDate,
              method,
              reference,
              description,
              key,
              context.userId,
              context.userId,
            ] as never[]
          )
        ).rows[0] as any
      ).id as string
      await audit(scope, {
        action: 'finance_batch.created',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { account: a.code, reference },
      })
      return detail(scope, id, s)
    })
  }

  /** Acrescentar (ou alterar o montante de) instruções a um lote em rascunho. */
  addInstructions(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, b.legal_entity_id))
        throw denied('Não prepara lotes de pagamento desta entidade.')
      if (b.status !== 'DRAFT')
        throw ApiError.conflict('INVALID_STATE', 'Só um lote em rascunho se altera.')
      versionCheck(b, raw)
      const list = Array.isArray(raw.instructions) ? raw.instructions : []
      const issues: ErrorDetail[] = []
      if (!list.length || list.length > 200)
        issues.push({ path: 'instructions', code: 'REQUIRED', message: 'Entre 1 e 200 títulos.' })
      await syncTitles(scope, [b.legal_entity_id])
      const t = context.tenantId
      const rows: { ti: any; amount: bigint }[] = []
      for (const [n, x] of list.slice(0, 200).entries()) {
        const titleId = typeof (x as any)?.titleId === 'string' ? (x as any).titleId : ''
        const amount = cents((x as any)?.amount)
        const ti = isUuid(titleId)
          ? ((
              await scope.trx.rawQuery(
                `select * from finance_titles where tenant_id = ? and id = ? for update`,
                [t, titleId]
              )
            ).rows[0] as any)
          : null
        const path = `instructions.${n}`
        if (!ti || ti.legal_entity_id !== b.legal_entity_id)
          issues.push({
            path: `${path}.titleId`,
            code: 'NOT_FOUND',
            message: 'Título desta entidade.',
          })
        else if (ti.kind !== 'PAYABLE')
          issues.push({
            path: `${path}.titleId`,
            code: 'KIND',
            message: 'Um lote de pagamento só leva títulos a pagar.',
          })
        else if (String(ti.currency).trim() !== String(b.currency).trim())
          issues.push({
            path: `${path}.titleId`,
            code: 'CURRENCY_MISMATCH',
            message: `O título é em ${String(ti.currency).trim()}; a conta em ${String(b.currency).trim()}.`,
          })
        else if (ti.origin_type === 'PROCUREMENT_INVOICE' && b.method === 'CASH')
          issues.push({
            path: `${path}.titleId`,
            code: 'BANK_REQUIRED',
            message: 'As facturas de fornecedores pagam-se de uma conta bancária.',
          })
        if (amount === null || amount <= 0n)
          issues.push({
            path: `${path}.amount`,
            code: 'INVALID',
            message: 'Montante positivo, até 2 casas.',
          })
        else if (ti && amount > openOf(ti))
          issues.push({
            path: `${path}.amount`,
            code: 'OVER_OPEN',
            message: `${ti.origin_ref} só tem ${money(openOf(ti) > 0n ? openOf(ti) : 0n)} em aberto.`,
          })
        if (ti) rows.push({ ti, amount: amount ?? 0n })
      }
      fail(issues)
      for (const [n, r] of rows.entries()) {
        try {
          await scope.trx.rawQuery('savepoint instruction')
          await scope.trx.rawQuery(
            `insert into finance_payment_instructions (tenant_id, batch_id, title_id, party_key, party_label, amount, created_by, updated_by)
             values (?, ?, ?, ?, ?, ?, ?, ?)
             on conflict (tenant_id, batch_id, title_id) do update set amount = excluded.amount, version = finance_payment_instructions.version + 1,
               updated_at = now(), updated_by = excluded.updated_by`,
            [
              t,
              id,
              r.ti.id,
              partyKey(r.ti),
              r.ti.party_label,
              money(r.amount),
              context.userId,
              context.userId,
            ] as never[]
          )
          await scope.trx.rawQuery('release savepoint instruction')
        } catch (e: any) {
          if (e?.code !== '23505') throw e
          await scope.trx.rawQuery('rollback to savepoint instruction')
          throw new ApiError(
            409,
            'TITLE_IN_BATCH',
            `${r.ti.origin_ref} já está noutro lote activo.`,
            [
              {
                path: `instructions.${n}.titleId`,
                code: 'TITLE_IN_BATCH',
                message: 'Já está noutro lote activo.',
              },
            ]
          )
        }
      }
      await refreshTotals(scope, id)
      await audit(scope, {
        action: 'finance_batch.instructions_added',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { titles: rows.length },
      })
      return detail(scope, id, s)
    })
  }

  removeInstruction(
    context: TenantContext,
    id: string,
    titleId: string,
    raw: Record<string, unknown>
  ) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, b.legal_entity_id))
        throw denied('Não prepara lotes de pagamento desta entidade.')
      if (b.status !== 'DRAFT')
        throw ApiError.conflict('INVALID_STATE', 'Só um lote em rascunho se altera.')
      versionCheck(b, raw)
      if (!isUuid(titleId)) throw ApiError.notFound()
      const r = await scope.trx.rawQuery(
        `delete from finance_payment_instructions where tenant_id = ? and batch_id = ? and title_id = ? returning id`,
        [context.tenantId, id, titleId]
      )
      if (!r.rows.length) throw ApiError.notFound()
      await refreshTotals(scope, id)
      await audit(scope, {
        action: 'finance_batch.instruction_removed',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { titleId },
      })
      return detail(scope, id, s)
    })
  }

  submit(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, b.legal_entity_id))
        throw denied('Não prepara lotes de pagamento desta entidade.')
      if (b.status !== 'DRAFT')
        throw ApiError.conflict('INVALID_STATE', 'Só um lote em rascunho se submete.')
      versionCheck(b, raw)
      if (Number(b.lines_count) === 0)
        throw ApiError.conflict('EMPTY_BATCH', 'O lote não tem títulos.')
      const over = await overOpen(scope, b)
      if (over.length)
        throw new ApiError(409, 'OVER_OPEN', over.map((o) => o.message).join(' '), over)
      await setBatch(scope, id, { status: 'SUBMITTED', submitted_by: context.userId }, [
        'submitted_at = now()',
      ])
      await audit(scope, {
        action: 'finance_batch.submitted',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { total: money(dbCents(b.total)), lines: Number(b.lines_count) },
      })
      return detail(scope, id, s)
    })
  }

  /** Aprovar (outra pessoa): o lote fica pronto a executar, mas ainda não pagou nada. */
  approve(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.approve, b.legal_entity_id))
        throw denied('Não aprova lotes de pagamento desta entidade.')
      if (b.status !== 'SUBMITTED')
        throw ApiError.conflict('INVALID_STATE', 'Só um lote submetido se aprova.')
      versionCheck(b, raw)
      if (b.created_by === context.userId || b.submitted_by === context.userId)
        throw ApiError.conflict('SELF_APPROVAL', 'Quem preparou ou submeteu o lote não o aprova.')
      const over = await overOpen(scope, b)
      if (over.length)
        throw new ApiError(409, 'OVER_OPEN', over.map((o) => o.message).join(' '), over)
      await setBatch(scope, id, { status: 'APPROVED', approved_by: context.userId }, [
        'approved_at = now()',
      ])
      await audit(scope, {
        action: 'finance_batch.approved',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { total: money(dbCents(b.total)) },
      })
      return detail(scope, id, s)
    })
  }

  reject(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.approve, b.legal_entity_id))
        throw denied('Não aprova lotes de pagamento desta entidade.')
      const reason = reasonOf(raw)
      if (b.status !== 'SUBMITTED')
        throw ApiError.conflict('INVALID_STATE', 'Só um lote submetido se rejeita.')
      versionCheck(b, raw)
      await release(scope, id)
      await setBatch(scope, id, { status: 'REJECTED', decision_reason: reason })
      await audit(scope, {
        action: 'finance_batch.rejected',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { reason },
      })
      return detail(scope, id, s)
    })
  }

  cancel(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, b.legal_entity_id))
        throw denied('Não prepara lotes de pagamento desta entidade.')
      const reason = reasonOf(raw)
      if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(b.status))
        throw ApiError.conflict('INVALID_STATE', 'Este lote já terminou.')
      versionCheck(b, raw)
      await release(scope, id)
      await setBatch(scope, id, { status: 'CANCELLED', decision_reason: reason })
      await audit(scope, {
        action: 'finance_batch.cancelled',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { reason },
      })
      return detail(scope, id, s)
    })
  }

  /**
   * Executar o lote aprovado (nunca quem o preparou): um pagamento por contraparte, cada um num savepoint; o que a
   * origem recusar fica falhado com o motivo. O saldo tem de cobrir o total antes de começar.
   */
  execute(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const b = await lockBatch(scope, id)
      const s = await scopesOf(scope)
      if (!canRead(s, b.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.execute, b.legal_entity_id))
        throw denied('Não executa lotes de pagamento desta entidade.')
      if (b.status !== 'APPROVED')
        throw ApiError.conflict('INVALID_STATE', 'Só um lote aprovado se executa.')
      versionCheck(b, raw)
      if (b.created_by === context.userId || b.submitted_by === context.userId)
        throw ApiError.conflict('SELF_EXECUTION', 'Quem preparou ou submeteu o lote não o executa.')
      const t = context.tenantId
      const a = (
        await scope.trx.rawQuery(
          `select * from financial_accounts where tenant_id = ? and id = ? for update`,
          [t, b.financial_account_id]
        )
      ).rows[0] as any
      if (a.status !== 'ACTIVE')
        throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta está inactiva.')
      if (!a.allow_negative && dbCents(a.balance) < dbCents(b.total))
        throw ApiError.conflict(
          'INSUFFICIENT_FUNDS',
          `O saldo de ${a.code} (${money(dbCents(a.balance))}) não cobre o lote (${money(dbCents(b.total))}).`
        )
      const lines = (
        await scope.trx.rawQuery(
          `select * from finance_payment_instructions where tenant_id = ? and batch_id = ? and status = 'PENDING'
            order by party_key, created_at`,
          [t, id]
        )
      ).rows as any[]
      const groups = new Map<string, any[]>()
      for (const l of lines) groups.set(l.party_key, [...(groups.get(l.party_key) ?? []), l])
      let executed = 0
      let failed = 0
      let n = 0
      const valueDate = today()
      for (const group of groups.values()) {
        n++
        const amount = group.reduce((sum, l) => sum + dbCents(l.amount), 0n)
        const v = {
          key: `batch:${id}:${n}`,
          accountId: a.id as string,
          direction: 'OUT' as const,
          method: b.method as string,
          amount,
          advance: 0n,
          valueDate,
          reference: b.reference as string,
          notes: `Lote ${b.reference}`,
          allocations: group.map((l) => ({
            titleId: l.title_id as string,
            amount: dbCents(l.amount),
          })),
          issues: [],
        }
        const content = createHash('sha256')
          .update(
            requestContent(['BATCH', id, n, v.allocations.map((x) => [x.titleId, money(x.amount)])])
          )
          .digest('hex')
        await scope.trx.rawQuery('savepoint batch_payment')
        try {
          const pid = await createPaymentIn(scope, v, a, content, b.created_by)
          const p = (
            await scope.trx.rawQuery(
              `select * from finance_payments where tenant_id = ? and id = ? for update`,
              [t, pid]
            )
          ).rows[0]
          await executePaymentIn(scope, p)
          await scope.trx.rawQuery('release savepoint batch_payment')
          await scope.trx.rawQuery(
            `update finance_payment_instructions set status = 'EXECUTED', payment_id = ?, active = false, version = version + 1,
                updated_at = now(), updated_by = ? where tenant_id = ? and id = any(?::uuid[])`,
            [pid, context.userId, t, group.map((l) => l.id)] as never[]
          )
          executed += group.length
        } catch (error) {
          await scope.trx.rawQuery('rollback to savepoint batch_payment')
          // Só uma recusa de negócio (da origem ou das regras do pagamento) falha a linha; um erro inesperado (base,
          // programação) aborta a execução inteira, sem escrever o texto interno na linha.
          if (!(error instanceof ApiError)) throw error
          const msg = [error.message, ...((error.details ?? []) as any[]).map((d) => d.message)]
            .join(' ')
            .slice(0, 500)
          await scope.trx.rawQuery(
            `update finance_payment_instructions set status = 'FAILED', error = ?, active = false, version = version + 1,
                updated_at = now(), updated_by = ? where tenant_id = ? and id = any(?::uuid[])`,
            [msg, context.userId, t, group.map((l) => l.id)] as never[]
          )
          failed += group.length
        }
      }
      await setBatch(
        scope,
        id,
        {
          status: 'EXECUTED',
          executed_by: context.userId,
          executed_count: executed,
          failed_count: failed,
        },
        ['executed_at = now()']
      )
      await audit(scope, {
        action: 'finance_batch.executed',
        entityType: 'finance_batch',
        entityId: id,
        metadata: { executed, failed, payments: groups.size, valueDate: day(valueDate) },
      })
      return detail(scope, id, s)
    })
  }
}
