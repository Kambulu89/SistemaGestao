import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { dbCents, maskIdentifier, money, requestKey } from '#modules/finance/domain/treasury'
import {
  accountMatches,
  parseStatement,
  type ParsedStatement,
  sha256,
  STATEMENT_FORMAT,
} from '#modules/finance/domain/statements'

/*
 * Extractos bancários (Prompt 11, bloco 11.5). Permissões no âmbito da entidade legal da conta:
 * - `finance.statements.read` consulta;
 * - `finance.statements.import` importa e anula.
 *
 * Um extracto entra inteiro ou não entra: o ficheiro tem de estar certo (formato, saldos que fecham, datas no período),
 * ser da conta (moeda e, se indicado, o fim do identificador) e continuar o último extracto importado da conta
 * (período seguinte e saldo inicial igual ao último saldo final). Nada mexe nos saldos da tesouraria: o extracto é a
 * prova do banco; a conciliação (11.6) liga as linhas aos movimentos.
 */

const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.statements.read'),
    import: await permissionScope(scope, 'finance.statements.import'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) => covers(s.read, le) || covers(s.import, le)
function visible(s: Scopes) {
  if (s.read.tenant || s.import.tenant) return null
  return [...new Set([...s.read.legalEntityIds, ...s.import.legalEntityIds])]
}

const STATEMENT_SELECT = `select st.*, st.period_from::text as pf, st.period_to::text as pt, a.code as acc_code,
    a.name as acc_name, le.code as le_code, cu.full_name as creator, xu.full_name as canceller
  from finance_bank_statements st
  join financial_accounts a on a.tenant_id = st.tenant_id and a.id = st.financial_account_id
  join legal_entities le on le.tenant_id = st.tenant_id and le.id = st.legal_entity_id
  left join users cu on cu.id = st.created_by
  left join users xu on xu.id = st.cancelled_by`

function statementView(st: any, s?: Scopes, last?: boolean) {
  return {
    id: st.id as string,
    version: Number(st.version),
    legalEntity: { id: st.legal_entity_id as string, code: st.le_code as string },
    account: {
      id: st.financial_account_id as string,
      code: st.acc_code as string,
      name: st.acc_name as string,
    },
    currency: String(st.currency).trim(),
    number: (st.statement_number as string) ?? null,
    periodFrom: st.pf as string,
    periodTo: st.pt as string,
    openingBalance: money(dbCents(st.opening_balance)),
    closingBalance: money(dbCents(st.closing_balance)),
    totalCredits: money(dbCents(st.total_credits)),
    totalDebits: money(dbCents(st.total_debits)),
    linesCount: Number(st.lines_count),
    format: st.format as string,
    fileName: st.file_name as string,
    fileSha256: st.file_sha256 as string,
    status: st.status as string,
    cancelReason: (st.cancel_reason as string) ?? null,
    createdBy: (st.creator as string) ?? null,
    createdAt: new Date(st.created_at).toISOString(),
    cancelledBy: (st.canceller as string) ?? null,
    cancelledAt: st.cancelled_at ? new Date(st.cancelled_at).toISOString() : null,
    can: s
      ? { cancel: st.status === 'IMPORTED' && !!last && covers(s.import, st.legal_entity_id) }
      : undefined,
  }
}

/** Último extracto importado (não anulado) da conta. */
async function lastOf(scope: TenantScope, accountId: string) {
  return (
    await scope.trx.rawQuery(
      `select id, period_to::text as pt, closing_balance, statement_number from finance_bank_statements
        where tenant_id = ? and financial_account_id = ? and status = 'IMPORTED' order by period_to desc limit 1`,
      [scope.context.tenantId, accountId as string]
    )
  ).rows[0] as any
}

async function detail(scope: TenantScope, id: string, s: Scopes) {
  const st = (
    await scope.trx.rawQuery(`${STATEMENT_SELECT} where st.tenant_id = ? and st.id = ?`, [
      scope.context.tenantId,
      id,
    ])
  ).rows[0] as any
  if (!st || !canRead(s, st.legal_entity_id)) throw ApiError.notFound()
  const last = await lastOf(scope, st.financial_account_id)
  return statementView(st, s, last?.id === st.id)
}

/** Conta bancária onde quem pede pode importar (bloqueada para a continuidade). */
async function importAccount(scope: TenantScope, s: Scopes, accountId: unknown, lock: boolean) {
  if (typeof accountId !== 'string' || !isUuid(accountId))
    fail([{ path: 'accountId', code: 'REQUIRED', message: 'Conta bancária do extracto.' }])
  const a = (
    await scope.trx.rawQuery(
      `select a.*, b.iban, b.account_number from financial_accounts a
         left join bank_accounts b on b.tenant_id = a.tenant_id and b.id = a.bank_account_id
        where a.tenant_id = ? and a.id = ?${lock ? ' for update of a' : ''}`,
      [scope.context.tenantId, accountId as string]
    )
  ).rows[0] as any
  if (!a || !canRead(s, a.legal_entity_id)) throw ApiError.notFound()
  if (!covers(s.import, a.legal_entity_id)) throw denied('Não importa extractos desta entidade.')
  if (a.kind !== 'BANK')
    throw ApiError.conflict('ACCOUNT_KIND', 'Só as contas bancárias têm extractos.')
  if (a.status !== 'ACTIVE') throw ApiError.conflict('ACCOUNT_INACTIVE', 'A conta não está activa.')
  return a
}

/** Problemas que dependem da base: conta, continuidade e duplicados. */
async function contextIssues(
  scope: TenantScope,
  a: any,
  p: ParsedStatement,
  fileHash: string
): Promise<{ issues: ErrorDetail[]; last: any }> {
  const t = scope.context.tenantId
  const issues: ErrorDetail[] = []
  const currency = String(a.currency).trim()
  if (p.currency && p.currency !== currency)
    issues.push({
      path: 'file.moeda',
      code: 'CURRENCY_MISMATCH',
      message: `O extracto é em ${p.currency}; a conta é em ${currency}.`,
    })
  if (p.account && !accountMatches(p.account, a.iban ?? a.account_number))
    issues.push({
      path: 'file.conta',
      code: 'ACCOUNT_MISMATCH',
      message: `O identificador do ficheiro não é o desta conta (${maskIdentifier(a.iban ?? a.account_number) ?? 'sem identificador'}).`,
    })
  if (p.periodTo && p.periodTo > new Date().toISOString().slice(0, 10))
    issues.push({
      path: 'file.ate',
      code: 'FUTURE_PERIOD',
      message: 'O período do extracto ainda não terminou.',
    })
  const last = await lastOf(scope, a.id)
  if (last && p.periodFrom && p.periodFrom <= last.pt)
    issues.push({
      path: 'file.de',
      code: 'STATEMENT_OVERLAP',
      message: `O último extracto da conta vai até ${last.pt}: o período tem de começar depois.`,
    })
  else if (last && p.opening !== null && p.opening !== dbCents(last.closing_balance))
    issues.push({
      path: 'file.saldo_inicial',
      code: 'STATEMENT_DISCONTINUITY',
      message: `O saldo inicial (${money(p.opening)}) não é o saldo final do último extracto (${money(dbCents(last.closing_balance))}).`,
    })
  const dup = (
    await scope.trx.rawQuery(
      `select statement_number from finance_bank_statements where tenant_id = ? and financial_account_id = ?
        and status = 'IMPORTED' and (file_sha256 = ? or (statement_number is not null and statement_number = ?)) limit 1`,
      [t, a.id, fileHash, p.number]
    )
  ).rows[0]
  if (dup)
    issues.push({
      path: 'file',
      code: 'STATEMENT_DUPLICATE',
      message: 'Este ficheiro (ou extracto com este número) já foi importado nesta conta.',
    })
  const refs = p.lines.map((l) => l.bankReference).filter((r): r is string => !!r)
  if (refs.length) {
    const taken = (
      await scope.trx.rawQuery(
        `select bank_reference from finance_bank_statement_lines where tenant_id = ? and financial_account_id = ?
          and active and bank_reference = any(?::text[]) limit 5`,
        [t, a.id, refs]
      )
    ).rows as any[]
    for (const r of taken) {
      const l = p.lines.find((x) => x.bankReference === r.bank_reference)!
      issues.push({
        path: `file.${l.row}`,
        code: 'LINE_DUPLICATE',
        message: `Linha ${l.row}: a referência ${r.bank_reference} já está noutro extracto da conta.`,
      })
    }
  }
  return { issues, last }
}

function readFile(raw: Record<string, unknown>) {
  const issues: ErrorDetail[] = []
  const content = typeof raw.content === 'string' ? raw.content : ''
  if (!content.trim())
    issues.push({ path: 'content', code: 'REQUIRED', message: 'Ficheiro do extracto.' })
  const fileName =
    typeof raw.fileName === 'string' && raw.fileName.trim()
      ? raw.fileName.trim().slice(0, 200)
      : 'extracto.csv'
  fail(issues)
  return { content, fileName }
}

function summary(p: ParsedStatement) {
  return {
    currency: p.currency,
    number: p.number,
    periodFrom: p.periodFrom,
    periodTo: p.periodTo,
    openingBalance: p.opening === null ? null : money(p.opening),
    closingBalance: p.closing === null ? null : money(p.closing),
    totalCredits: money(p.credits),
    totalDebits: money(p.debits),
    linesCount: p.lines.length,
  }
}

const lineView = (l: any) => ({
  lineNo: Number(l.line_no),
  bookingDate: day(l.booking_date),
  valueDate: l.value_date ? day(l.value_date) : null,
  direction: l.direction as string,
  amount: money(dbCents(l.amount)),
  description: l.description as string,
  bankReference: (l.bank_reference as string) ?? null,
  counterparty: (l.counterparty as string) ?? null,
})

export class FinanceStatementService {
  list(
    context: TenantContext,
    f: { accountId?: string; status?: string; limit: number; offset: number }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar extractos.')
      const params: unknown[] = [context.tenantId]
      let where = 'st.tenant_id = ?'
      if (les !== null) {
        where += ` and st.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      if (f.accountId) ((where += ' and st.financial_account_id = ?'), params.push(f.accountId))
      if (f.status) ((where += ' and st.status = ?'), params.push(f.status))
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_bank_statements st where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${STATEMENT_SELECT} where ${where} order by st.period_to desc, st.created_at desc, st.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((r) => statementView(r)) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      return detail(scope, id, await scopesOf(scope))
    })
  }

  /** Linhas do extracto, por páginas, com pesquisa na descrição, referência e contraparte. */
  lines(context: TenantContext, id: string, f: { q?: string; limit: number; offset: number }) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const st = (
        await scope.trx.rawQuery(
          `select legal_entity_id from finance_bank_statements where tenant_id = ? and id = ?`,
          [t, id]
        )
      ).rows[0] as any
      if (!st || !canRead(s, st.legal_entity_id)) throw ApiError.notFound()
      const params: unknown[] = [t, id]
      let where = 'tenant_id = ? and statement_id = ?'
      if (f.q) {
        const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
        where += ` and (description ilike ? or coalesce(bank_reference, '') ilike ? or coalesce(counterparty, '') ilike ?)`
        params.push(like, like, like)
      }
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_bank_statement_lines where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `select * from finance_bank_statement_lines where ${where} order by line_no limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map(lineView) }
    })
  }

  /** O ficheiro original, tal como foi importado. */
  file(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const st = (
        await scope.trx.rawQuery(
          `select legal_entity_id, file_name, content from finance_bank_statements where tenant_id = ? and id = ?`,
          [context.tenantId, id]
        )
      ).rows[0] as any
      if (!st || !canRead(s, st.legal_entity_id)) throw ApiError.notFound()
      return { fileName: st.file_name as string, content: st.content as string }
    })
  }

  /** Contas bancárias activas onde quem pede importa, com o último extracto de cada uma. */
  options(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const t = context.tenantId
      const rows = (
        await scope.trx.rawQuery(
          `select a.id, a.legal_entity_id, a.code, a.name, a.currency, le.code as le_code,
                  l.period_to::text as last_to, l.closing_balance as last_closing
             from financial_accounts a
             join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
             left join lateral (select period_to, closing_balance from finance_bank_statements st
                 where st.tenant_id = a.tenant_id and st.financial_account_id = a.id and st.status = 'IMPORTED'
                 order by period_to desc limit 1) l on true
            where a.tenant_id = ? and a.kind = 'BANK' and a.status = 'ACTIVE' order by le.code, a.code`,
          [t]
        )
      ).rows as any[]
      const mine = rows.filter((a) => covers(s.import, a.legal_entity_id))
      if (!mine.length && visible(s)?.length === 0) throw denied('Não importa extractos.')
      return {
        format: STATEMENT_FORMAT,
        accounts: mine.map((a) => ({
          id: a.id as string,
          legalEntity: { id: a.legal_entity_id as string, code: a.le_code as string },
          code: a.code as string,
          name: a.name as string,
          currency: String(a.currency).trim(),
          lastPeriodTo: (a.last_to as string) ?? null,
          lastClosingBalance: a.last_closing === null ? null : money(dbCents(a.last_closing)),
        })),
      }
    })
  }

  /** Lê e confere o ficheiro sem gravar nada: resumo, primeiras linhas e todos os problemas. */
  preview(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const { content } = readFile(raw)
      const a = await importAccount(scope, s, raw.accountId, false)
      const p = parseStatement(content)
      const ctx = await contextIssues(scope, a, p, sha256(content))
      return {
        ...summary(p),
        issues: [...p.issues, ...ctx.issues],
        lines: p.lines.slice(0, 200).map((l) => ({
          lineNo: l.lineNo,
          bookingDate: l.bookingDate,
          valueDate: l.valueDate,
          direction: l.direction,
          amount: money(l.amount),
          description: l.description,
          bankReference: l.bankReference,
          counterparty: l.counterparty,
        })),
      }
    })
  }

  /** Importa o extracto inteiro, ou nada (idempotente pela chave do pedido). */
  import(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const issues: ErrorDetail[] = []
      const key = requestKey(raw.requestKey, issues)
      fail(issues)
      const { content, fileName } = readFile(raw)
      const t = context.tenantId
      const s = await scopesOf(scope)
      const fileHash = sha256(content)
      await scope.trx.rawQuery('select pg_advisory_xact_lock(hashtext(?))', [
        `${t}:statement:${key}`,
      ])
      const prev = (
        await scope.trx.rawQuery(
          `select id, legal_entity_id, financial_account_id, file_sha256 from finance_bank_statements
            where tenant_id = ? and request_key = ?`,
          [t, key]
        )
      ).rows[0] as any
      if (prev) {
        if (!canRead(s, prev.legal_entity_id)) throw ApiError.notFound()
        if (prev.financial_account_id !== raw.accountId || prev.file_sha256 !== fileHash)
          throw ApiError.conflict(
            'IDEMPOTENCY_MISMATCH',
            'Esta chave já foi usada com outro ficheiro ou outra conta.'
          )
        return detail(scope, prev.id, s)
      }
      // A conta fica bloqueada: dois extractos da mesma conta importam-se um de cada vez.
      const a = await importAccount(scope, s, raw.accountId, true)
      const p = parseStatement(content)
      const ctx = await contextIssues(scope, a, p, fileHash)
      fail([...p.issues, ...ctx.issues])
      if (!p.lines.length)
        fail([{ path: 'file', code: 'REQUIRED', message: 'O extracto não tem movimentos.' }])
      const st = (
        await scope.trx.rawQuery(
          `insert into finance_bank_statements (tenant_id, legal_entity_id, financial_account_id, currency, statement_number,
             period_from, period_to, opening_balance, closing_balance, total_credits, total_debits, lines_count, format,
             file_name, file_sha256, content, request_key, created_by, updated_by)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
          [
            t,
            a.legal_entity_id,
            a.id,
            p.currency,
            p.number,
            p.periodFrom,
            p.periodTo,
            money(p.opening!),
            money(p.closing!),
            money(p.credits),
            money(p.debits),
            p.lines.length,
            STATEMENT_FORMAT,
            fileName,
            fileHash,
            content,
            key,
            context.userId,
            context.userId,
          ] as never[]
        )
      ).rows[0] as any
      for (let i = 0; i < p.lines.length; i += 500) {
        const chunk = p.lines.slice(i, i + 500)
        const params: unknown[] = []
        for (const l of chunk)
          params.push(
            t,
            st.id,
            a.id,
            l.lineNo,
            l.bookingDate,
            l.valueDate,
            l.direction,
            money(l.amount),
            l.description,
            l.bankReference,
            l.counterparty,
            context.userId,
            context.userId
          )
        await scope.trx.rawQuery(
          `insert into finance_bank_statement_lines (tenant_id, statement_id, financial_account_id, line_no, booking_date,
             value_date, direction, amount, description, bank_reference, counterparty, created_by, updated_by)
           values ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
          params as never[]
        )
      }
      await audit(scope, {
        action: 'finance_statement.imported',
        entityType: 'finance_statement',
        entityId: st.id,
        metadata: {
          accountId: a.id,
          periodFrom: p.periodFrom,
          periodTo: p.periodTo,
          lines: p.lines.length,
          closingBalance: money(p.closing!),
          fileSha256: fileHash,
        },
      })
      return detail(scope, st.id, s)
    })
  }

  /** Anula o último extracto da conta, com motivo; as linhas deixam de contar. */
  cancel(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const head = (
        await scope.trx.rawQuery(
          `select financial_account_id, legal_entity_id from finance_bank_statements where tenant_id = ? and id = ?`,
          [t, id]
        )
      ).rows[0] as any
      if (!head || !canRead(s, head.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.import, head.legal_entity_id))
        throw denied('Não anula extractos desta entidade.')
      await scope.trx.rawQuery(
        `select id from financial_accounts where tenant_id = ? and id = ? for update`,
        [t, head.financial_account_id]
      )
      const st = (
        await scope.trx.rawQuery(
          `select * from finance_bank_statements where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      if (Number(raw.expectedVersion) !== Number(st.version))
        throw ApiError.versionConflict(Number(st.version))
      if (st.status !== 'IMPORTED')
        throw ApiError.conflict('INVALID_STATE', 'O extracto já está anulado.')
      const last = await lastOf(scope, st.financial_account_id)
      if (last?.id !== st.id)
        throw ApiError.conflict(
          'STATEMENT_NOT_LAST',
          'Só se anula o último extracto da conta (anule primeiro os seguintes).'
        )
      const reconciled = (
        await scope.trx.rawQuery(
          `select count(*)::int as n from finance_reconciliation_items i
             join finance_bank_statement_lines l on l.tenant_id = i.tenant_id and l.id = i.statement_line_id
            where i.tenant_id = ? and i.active and l.statement_id = ?`,
          [t, id]
        )
      ).rows[0] as any
      if (Number(reconciled.n) > 0)
        throw ApiError.conflict(
          'STATEMENT_RECONCILED',
          `O extracto tem ${reconciled.n} linha(s) conciliada(s): desfaça essas conciliações antes de o anular.`
        )
      const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 300) : ''
      if (reason.length < 5)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      await scope.trx.rawQuery(
        `update finance_bank_statement_lines set active = false, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and statement_id = ? and active`,
        [context.userId, t, id]
      )
      await scope.trx.rawQuery(
        `update finance_bank_statements set status = 'CANCELLED', cancel_reason = ?, cancelled_by = ?, cancelled_at = now(),
           version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [reason, context.userId, context.userId, t, id]
      )
      await audit(scope, {
        action: 'finance_statement.cancelled',
        entityType: 'finance_statement',
        entityId: id,
        metadata: { reason },
      })
      return detail(scope, id, s)
    })
  }
}
