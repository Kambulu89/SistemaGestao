import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { dbCents, money, reasonOf } from '#modules/finance/domain/treasury'
import {
  autoMatch,
  checkGroup,
  exactCandidates,
  lineSigned,
  nearCandidates,
  normalizeRules,
  reconciliationSummary,
  type RecLine,
  type RecTx,
  type Rules,
  STRICT_RULES,
  txSigned,
} from '#modules/finance/domain/reconciliation'
import { executePaymentIn } from '#modules/finance/application/payments_service'

/*
 * Conciliação bancária (Prompt 11, bloco 11.6). Permissões no âmbito da entidade legal da conta:
 * - `finance.reconciliation.read` consulta a área de trabalho, as conciliações e o resumo;
 * - `finance.reconciliation.manage` concilia (automática e manual), desfaz e define as regras da conta;
 * - conciliar com um recebimento pendente executa-o: exige também `finance.payments.confirm` e que não tenha sido
 *   registado por quem concilia (a mesma segregação da execução do 11.3).
 *
 * Tudo sob o bloqueio da conta financeira (uma conciliação de cada vez por conta); os índices únicos parciais dos itens
 * são a segunda barreira contra uma linha ou um movimento em duas conciliações activas. A conciliação não mexe em
 * saldos nem lança na contabilidade: só liga a prova do banco aos movimentos que já contam.
 */

const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const denied = (m: string) => ApiError.forbidden('OUT_OF_SCOPE', m)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)
const MAX_ITEMS = 200
const WORKSPACE_LIMIT = 500
const AUTO_LIMIT = 5000

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.reconciliation.read'),
    manage: await permissionScope(scope, 'finance.reconciliation.manage'),
    confirm: await permissionScope(scope, 'finance.payments.confirm'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) => covers(s.read, le) || covers(s.manage, le)
function visible(s: Scopes) {
  if (s.read.tenant || s.manage.tenant) return null
  return [...new Set([...s.read.legalEntityIds, ...s.manage.legalEntityIds])]
}

/** Conta bancária visível a quem pede (bloqueada quando vai conciliar). */
async function accountOf(scope: TenantScope, s: Scopes, id: unknown, lock = false) {
  if (typeof id !== 'string' || !isUuid(id)) throw ApiError.notFound()
  const a = (
    await scope.trx.rawQuery(
      `select a.*, le.code as le_code from financial_accounts a
         join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
        where a.tenant_id = ? and a.id = ?${lock ? ' for update of a' : ''}`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
  if (!a || !canRead(s, a.legal_entity_id)) throw ApiError.notFound()
  if (a.kind !== 'BANK')
    throw ApiError.conflict('ACCOUNT_KIND', 'Só as contas bancárias se conciliam com extractos.')
  return a
}
const mustManage = (s: Scopes, a: any) => {
  if (!covers(s.manage, a.legal_entity_id)) throw denied('Não concilia contas desta entidade.')
}

async function rulesOf(scope: TenantScope, accountId: string) {
  const r = (
    await scope.trx.rawQuery(
      `select * from finance_reconciliation_rules where tenant_id = ? and financial_account_id = ?`,
      [scope.context.tenantId, accountId]
    )
  ).rows[0] as any
  const rules: Rules = r
    ? { dateWindowDays: Number(r.date_window_days), amountTolerance: dbCents(r.amount_tolerance) }
    : STRICT_RULES
  return {
    rules,
    view: {
      configured: !!r,
      version: r ? Number(r.version) : null,
      dateWindowDays: rules.dateWindowDays,
      amountTolerance: money(rules.amountTolerance),
    },
  }
}

const NOT_RECONCILED_LINE = `not exists (select 1 from finance_reconciliation_items i
  where i.tenant_id = l.tenant_id and i.statement_line_id = l.id and i.active)`
const NOT_RECONCILED_TX = `not exists (select 1 from finance_reconciliation_items i
  where i.tenant_id = x.tenant_id and i.transaction_id = x.id and i.active)`

/** Linhas activas da conta ainda por conciliar (as mais antigas primeiro). */
async function openLines(scope: TenantScope, accountId: string, limit: number) {
  return (
    await scope.trx.rawQuery(
      `select l.*, l.booking_date::text as bd, l.value_date::text as vd, st.statement_number, st.id as st_id
         from finance_bank_statement_lines l
         join finance_bank_statements st on st.tenant_id = l.tenant_id and st.id = l.statement_id
        where l.tenant_id = ? and l.financial_account_id = ? and l.active and ${NOT_RECONCILED_LINE}
        order by l.booking_date, st.period_from, l.line_no, l.id limit ?`,
      [scope.context.tenantId, accountId, limit]
    )
  ).rows as any[]
}
/** Movimentos confirmados da conta ainda por conciliar. */
async function openTransactions(scope: TenantScope, accountId: string, limit: number) {
  return (
    await scope.trx.rawQuery(
      `select x.*, x.value_date::text as vd from treasury_transactions x
        where x.tenant_id = ? and x.financial_account_id = ? and x.status = 'CONFIRMED' and ${NOT_RECONCILED_TX}
        order by x.value_date, x.created_at, x.id limit ?`,
      [scope.context.tenantId, accountId, limit]
    )
  ).rows as any[]
}
const asLine = (l: any): RecLine => ({
  id: l.id,
  direction: l.direction,
  amount: dbCents(l.amount),
  date: (l.vd as string) ?? (l.bd as string),
  bankReference: l.bank_reference ?? null,
  description: l.description,
})
const asTx = (x: any): RecTx => ({
  id: x.id,
  direction: x.direction,
  amount: dbCents(x.amount),
  date: x.vd as string,
  reference: x.reference ?? null,
})

async function counts(scope: TenantScope, accountId: string) {
  const t = scope.context.tenantId
  const r = (
    await scope.trx.rawQuery(
      `select
         (select count(*)::int from finance_bank_statement_lines l
           where l.tenant_id = ? and l.financial_account_id = ? and l.active and ${NOT_RECONCILED_LINE}) as lines,
         (select count(*)::int from treasury_transactions x
           where x.tenant_id = ? and x.financial_account_id = ? and x.status = 'CONFIRMED' and ${NOT_RECONCILED_TX}) as txs`,
      [t, accountId, t, accountId]
    )
  ).rows[0] as any
  return { lines: Number(r.lines), transactions: Number(r.txs) }
}

/** Resumo banco × tesouraria no período coberto pelos extractos importados da conta. */
async function summaryOf(scope: TenantScope, accountId: string) {
  const t = scope.context.tenantId
  const ends = (
    await scope.trx.rawQuery(
      `select (select period_from::text from finance_bank_statements where tenant_id = ? and financial_account_id = ?
                and status = 'IMPORTED' order by period_from limit 1) as pf,
              (select opening_balance from finance_bank_statements where tenant_id = ? and financial_account_id = ?
                and status = 'IMPORTED' order by period_from limit 1) as opening,
              (select period_to::text from finance_bank_statements where tenant_id = ? and financial_account_id = ?
                and status = 'IMPORTED' order by period_to desc limit 1) as pt,
              (select closing_balance from finance_bank_statements where tenant_id = ? and financial_account_id = ?
                and status = 'IMPORTED' order by period_to desc limit 1) as closing`,
      [t, accountId, t, accountId, t, accountId, t, accountId]
    )
  ).rows[0] as any
  if (!ends.pf) return null
  const signedSum = `coalesce(sum(case when x.direction = 'IN' then x.amount else -x.amount end), 0)`
  const r = (
    await scope.trx.rawQuery(
      `select
         (select ${signedSum} from treasury_transactions x where x.tenant_id = ? and x.financial_account_id = ?
           and x.status = 'CONFIRMED' and x.value_date < ?::date) as book_opening,
         (select ${signedSum} from treasury_transactions x where x.tenant_id = ? and x.financial_account_id = ?
           and x.status = 'CONFIRMED' and x.value_date <= ?::date) as book_closing,
         (select ${signedSum} from treasury_transactions x where x.tenant_id = ? and x.financial_account_id = ?
           and x.status = 'CONFIRMED' and x.value_date between ?::date and ?::date and ${NOT_RECONCILED_TX}) as open_tx,
         (select coalesce(sum(case when l.direction = 'CREDIT' then l.amount else -l.amount end), 0)
            from finance_bank_statement_lines l where l.tenant_id = ? and l.financial_account_id = ? and l.active
             and ${NOT_RECONCILED_LINE}) as open_lines`,
      [t, accountId, ends.pf, t, accountId, ends.pt, t, accountId, ends.pf, ends.pt, t, accountId]
    )
  ).rows[0] as any
  return {
    periodFrom: ends.pf as string,
    periodTo: ends.pt as string,
    ...reconciliationSummary({
      bankOpening: dbCents(ends.opening),
      bankClosing: dbCents(ends.closing),
      bookOpening: dbCents(r.book_opening),
      bookClosing: dbCents(r.book_closing),
      unreconciledLines: dbCents(r.open_lines),
      unreconciledTransactions: dbCents(r.open_tx),
    }),
  }
}

const lineView = (l: any) => ({
  id: l.id as string,
  statementId: (l.st_id ?? l.statement_id) as string,
  statementNumber: (l.statement_number as string) ?? null,
  lineNo: Number(l.line_no),
  bookingDate: l.bd as string,
  valueDate: (l.vd as string) ?? null,
  direction: l.direction as string,
  amount: money(dbCents(l.amount)),
  description: l.description as string,
  bankReference: (l.bank_reference as string) ?? null,
  counterparty: (l.counterparty as string) ?? null,
})
const txView = (x: any) => ({
  id: x.id as string,
  kind: x.kind as string,
  direction: x.direction as string,
  amount: money(dbCents(x.amount)),
  valueDate: x.vd as string,
  reference: (x.reference as string) ?? null,
  description: x.description as string,
  counterparty: (x.counterparty as string) ?? null,
})

const REC_SELECT = `select r.*, a.code as acc_code, a.name as acc_name, cu.full_name as creator, uu.full_name as undoer
  from finance_reconciliations r
  join financial_accounts a on a.tenant_id = r.tenant_id and a.id = r.financial_account_id
  left join users cu on cu.id = r.created_by
  left join users uu on uu.id = r.undone_by`

function recView(r: any, s?: Scopes) {
  return {
    id: r.id as string,
    version: Number(r.version),
    account: { id: r.financial_account_id as string, code: r.acc_code, name: r.acc_name },
    legalEntityId: r.legal_entity_id as string,
    method: r.method as string,
    criteria: r.criteria,
    total: money(dbCents(r.lines_total)),
    linesCount: Number(r.lines_count),
    transactionsCount: Number(r.transactions_count),
    note: (r.note as string) ?? null,
    status: r.status as string,
    undoReason: (r.undo_reason as string) ?? null,
    createdBy: (r.creator as string) ?? null,
    createdAt: new Date(r.created_at).toISOString(),
    undoneBy: (r.undoer as string) ?? null,
    undoneAt: r.undone_at ? new Date(r.undone_at).toISOString() : null,
    can: s ? { undo: r.status === 'ACTIVE' && covers(s.manage, r.legal_entity_id) } : undefined,
  }
}

async function recDetail(scope: TenantScope, id: string, s: Scopes) {
  const t = scope.context.tenantId
  const r = (await scope.trx.rawQuery(`${REC_SELECT} where r.tenant_id = ? and r.id = ?`, [t, id]))
    .rows[0] as any
  if (!r || !canRead(s, r.legal_entity_id)) throw ApiError.notFound()
  const lines = (
    await scope.trx.rawQuery(
      `select l.*, l.booking_date::text as bd, l.value_date::text as vd, st.statement_number, st.id as st_id
         from finance_reconciliation_items i
         join finance_bank_statement_lines l on l.tenant_id = i.tenant_id and l.id = i.statement_line_id
         join finance_bank_statements st on st.tenant_id = l.tenant_id and st.id = l.statement_id
        where i.tenant_id = ? and i.reconciliation_id = ? order by l.booking_date, l.line_no, l.id`,
      [t, id]
    )
  ).rows as any[]
  const txs = (
    await scope.trx.rawQuery(
      `select x.*, x.value_date::text as vd from finance_reconciliation_items i
         join treasury_transactions x on x.tenant_id = i.tenant_id and x.id = i.transaction_id
        where i.tenant_id = ? and i.reconciliation_id = ? order by x.value_date, x.id`,
      [t, id]
    )
  ).rows as any[]
  return { ...recView(r, s), lines: lines.map(lineView), transactions: txs.map(txView) }
}

/** Grava uma conciliação (somas já verificadas) e os seus itens. */
async function insertReconciliation(
  scope: TenantScope,
  a: any,
  method: 'AUTO' | 'MANUAL',
  criteria: unknown,
  lines: RecLine[],
  txs: RecTx[],
  note: string | null
) {
  const t = scope.context.tenantId
  const u = scope.context.userId
  const total = lines.reduce((x, l) => x + lineSigned(l), 0n)
  const rec = (
    await scope.trx.rawQuery(
      `insert into finance_reconciliations (tenant_id, legal_entity_id, financial_account_id, method, criteria, lines_total,
          transactions_total, lines_count, transactions_count, note, created_by, updated_by)
       values (?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, ?, ?) returning id`,
      [
        t,
        a.legal_entity_id,
        a.id,
        method,
        JSON.stringify(criteria),
        money(total),
        money(txs.reduce((x, y) => x + txSigned(y), 0n)),
        lines.length,
        txs.length,
        note,
        u,
        u,
      ] as never[]
    )
  ).rows[0] as any
  const params: unknown[] = []
  const items = [
    ...lines.map((l) => [l.id, null, money(lineSigned(l))]),
    ...txs.map((x) => [null, x.id, money(txSigned(x))]),
  ]
  for (const [line, tx, amount] of items) params.push(t, rec.id, a.id, line, tx, amount, u, u)
  try {
    await scope.trx.rawQuery(
      `insert into finance_reconciliation_items (tenant_id, reconciliation_id, financial_account_id, statement_line_id,
          transaction_id, amount, created_by, updated_by)
       values ${items.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
      params as never[]
    )
  } catch (e: any) {
    if (e?.code === '23505')
      throw ApiError.conflict(
        'ALREADY_RECONCILED',
        'Uma das linhas ou dos movimentos já está noutra conciliação.'
      )
    throw e
  }
  return rec.id as string
}

const uuidList = (raw: unknown, path: string, issues: ErrorDetail[]) => {
  if (raw === undefined || raw === null) return [] as string[]
  if (
    !Array.isArray(raw) ||
    raw.length > MAX_ITEMS ||
    raw.some((x) => typeof x !== 'string' || !isUuid(x))
  ) {
    issues.push({
      path,
      code: 'INVALID',
      message: `Lista de identificadores (até ${MAX_ITEMS}).`,
    })
    return []
  }
  return [...new Set(raw as string[])]
}

export class FinanceReconciliationService {
  /** Contas bancárias que quem pede vê, com o que está por conciliar e o último extracto. */
  accounts(context: TenantContext) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar a conciliação.')
      const t = context.tenantId
      const params: unknown[] = [t]
      let where = `a.tenant_id = ? and a.kind = 'BANK'`
      if (les !== null) {
        where += ` and a.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      const rows = (
        await scope.trx.rawQuery(
          `select a.id, a.code, a.name, a.currency, a.status, a.balance, a.legal_entity_id, le.code as le_code,
                  (select max(period_to)::text from finance_bank_statements st where st.tenant_id = a.tenant_id
                     and st.financial_account_id = a.id and st.status = 'IMPORTED') as last_to,
                  (select count(*)::int from finance_bank_statement_lines l where l.tenant_id = a.tenant_id
                     and l.financial_account_id = a.id and l.active and ${NOT_RECONCILED_LINE}) as open_lines,
                  (select count(*)::int from finance_payments p where p.tenant_id = a.tenant_id
                     and p.financial_account_id = a.id and p.direction = 'IN' and p.status = 'PENDING') as pending
             from financial_accounts a
             join legal_entities le on le.tenant_id = a.tenant_id and le.id = a.legal_entity_id
            where ${where} order by le.code, a.code`,
          params as never[]
        )
      ).rows as any[]
      return rows.map((a) => ({
        id: a.id as string,
        code: a.code as string,
        name: a.name as string,
        currency: String(a.currency).trim(),
        status: a.status as string,
        balance: money(dbCents(a.balance)),
        legalEntity: { id: a.legal_entity_id as string, code: a.le_code as string },
        lastStatementTo: (a.last_to as string) ?? null,
        unreconciledLines: Number(a.open_lines),
        pendingReceipts: Number(a.pending),
      }))
    })
  }

  /**
   * Área de trabalho de uma conta: resumo, regras, linhas e movimentos por conciliar (os mais antigos primeiro, até
   * 500 de cada), recebimentos pendentes e, por linha, a proposta automática, a ambiguidade ou os candidatos próximos.
   */
  workspace(context: TenantContext, accountId: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const a = await accountOf(scope, s, accountId)
      const { rules, view } = await rulesOf(scope, a.id)
      const lines = await openLines(scope, a.id, WORKSPACE_LIMIT)
      const txs = await openTransactions(scope, a.id, WORKSPACE_LIMIT)
      const recLines = lines.map(asLine)
      const recTxs = txs.map(asTx)
      const auto = autoMatch(recLines, recTxs, rules)
      const proposal = new Map(auto.matches.map((m) => [m.lineId, m]))
      const ambiguity = new Map(auto.ambiguous.map((m) => [m.lineId, m]))
      const pending = (
        await scope.trx.rawQuery(
          `select p.*, p.value_date::text as vd, u.full_name as creator from finance_payments p
             left join users u on u.id = p.created_by
            where p.tenant_id = ? and p.financial_account_id = ? and p.direction = 'IN' and p.status = 'PENDING'
            order by p.value_date, p.id limit 200`,
          [context.tenantId, a.id]
        )
      ).rows as any[]
      const manage = covers(s.manage, a.legal_entity_id)
      const total = await counts(scope, a.id)
      return {
        account: {
          id: a.id as string,
          code: a.code as string,
          name: a.name as string,
          currency: String(a.currency).trim(),
          status: a.status as string,
          balance: money(dbCents(a.balance)),
          legalEntity: { id: a.legal_entity_id as string, code: a.le_code as string },
        },
        rules: view,
        summary: await summaryOf(scope, a.id),
        lines: {
          total: total.lines,
          items: lines.map((l, i) => {
            const p = proposal.get(l.id)
            const amb = ambiguity.get(l.id)
            return {
              ...lineView(l),
              proposal: p ? { transactionId: p.transactionId, criteria: p.criteria } : null,
              ambiguity: amb ? { reason: amb.reason, candidateIds: amb.candidateIds } : null,
              candidates:
                p || amb ? [] : exactCandidates(recLines[i], recTxs, rules).map((x) => x.id),
              near: p ? [] : nearCandidates(recLines[i], recTxs, rules),
            }
          }),
        },
        transactions: { total: total.transactions, items: txs.map(txView) },
        pendingReceipts: pending.map((p) => ({
          id: p.id as string,
          version: Number(p.version),
          partyLabel: p.party_label as string,
          amount: money(dbCents(p.amount)),
          valueDate: p.vd as string,
          method: p.method as string,
          reference: (p.reference as string) ?? null,
          createdBy: (p.creator as string) ?? null,
          canExecute:
            manage && covers(s.confirm, a.legal_entity_id) && p.created_by !== context.userId,
        })),
        can: { manage },
      }
    })
  }

  /** Define as regras da conta (janela de datas e tolerância de montante). */
  saveRules(context: TenantContext, accountId: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const a = await accountOf(scope, s, accountId, true)
      mustManage(s, a)
      const { rules, issues } = normalizeRules(raw)
      fail(issues)
      const t = context.tenantId
      const cur = (
        await scope.trx.rawQuery(
          `select * from finance_reconciliation_rules where tenant_id = ? and financial_account_id = ? for update`,
          [t, a.id]
        )
      ).rows[0] as any
      if (cur) {
        if (Number(raw.expectedVersion) !== Number(cur.version))
          throw ApiError.versionConflict(Number(cur.version))
        await scope.trx.rawQuery(
          `update finance_reconciliation_rules set date_window_days = ?, amount_tolerance = ?, version = version + 1,
              updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
          [rules.dateWindowDays, money(rules.amountTolerance), context.userId, t, cur.id] as never[]
        )
      } else
        await scope.trx.rawQuery(
          `insert into finance_reconciliation_rules (tenant_id, financial_account_id, date_window_days, amount_tolerance,
              created_by, updated_by) values (?, ?, ?, ?, ?, ?)`,
          [
            t,
            a.id,
            rules.dateWindowDays,
            money(rules.amountTolerance),
            context.userId,
            context.userId,
          ] as never[]
        )
      await audit(scope, {
        action: 'finance_reconciliation.rules_updated',
        entityType: 'financial_account',
        entityId: a.id,
        metadata: {
          dateWindowDays: rules.dateWindowDays,
          amountTolerance: money(rules.amountTolerance),
        },
      })
      return (await rulesOf(scope, a.id)).view
    })
  }

  /** Conciliação automática da conta: só as ligações 1:1 únicas e explicáveis; o resto fica para revisão. */
  auto(context: TenantContext, accountId: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const a = await accountOf(scope, s, accountId, true)
      mustManage(s, a)
      const { rules } = await rulesOf(scope, a.id)
      const lines = (await openLines(scope, a.id, AUTO_LIMIT)).map(asLine)
      const txs = (await openTransactions(scope, a.id, AUTO_LIMIT)).map(asTx)
      const { matches, ambiguous } = autoMatch(lines, txs, rules)
      const byLine = new Map(lines.map((l) => [l.id, l]))
      const byTx = new Map(txs.map((x) => [x.id, x]))
      const ids: string[] = []
      for (const m of matches)
        ids.push(
          await insertReconciliation(
            scope,
            a,
            'AUTO',
            { ...m.criteria, dateWindowDays: rules.dateWindowDays },
            [byLine.get(m.lineId)!],
            [byTx.get(m.transactionId)!],
            null
          )
        )
      if (ids.length)
        await audit(scope, {
          action: 'finance_reconciliation.auto',
          entityType: 'financial_account',
          entityId: a.id,
          metadata: {
            matched: ids.length,
            ambiguous: ambiguous.length,
            dateWindowDays: rules.dateWindowDays,
            reconciliations: ids.slice(0, 50),
          },
        })
      return {
        matched: ids.length,
        ambiguous: ambiguous.length,
        unmatched: lines.length - ids.length - ambiguous.length,
        reconciliationIds: ids,
      }
    })
  }

  /**
   * Conciliação manual 1:N, que tem de fechar sem diferença. Os recebimentos pendentes escolhidos são executados aqui
   * (outra pessoa com `finance.payments.confirm`), e o movimento de cada um entra na conciliação.
   */
  match(context: TenantContext, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const issues: ErrorDetail[] = []
      const lineIds = uuidList(raw.lineIds, 'lineIds', issues)
      const txIds = uuidList(raw.transactionIds, 'transactionIds', issues)
      const paymentIds = uuidList(raw.paymentIds, 'paymentIds', issues)
      const note =
        typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, 300) : null
      fail(issues)
      const t = context.tenantId
      const head = await accountOf(scope, s, raw.accountId)
      mustManage(s, head)
      // Recebimentos primeiro (a mesma ordem de bloqueio da execução: pagamento → conta).
      const payments = paymentIds.length
        ? ((
            await scope.trx.rawQuery(
              `select * from finance_payments where tenant_id = ? and id = any(?::uuid[]) order by id for update`,
              [t, paymentIds]
            )
          ).rows as any[])
        : []
      const a = await accountOf(scope, s, head.id, true)
      for (const id of paymentIds) {
        const p = payments.find((x) => x.id === id)
        if (!p || p.financial_account_id !== a.id)
          throw ApiError.validation([
            {
              path: 'paymentIds',
              code: 'NOT_FOUND',
              message: 'Recebimento que não é desta conta.',
            },
          ])
        if (p.direction !== 'IN')
          throw ApiError.conflict('NOT_A_RECEIPT', 'Só os recebimentos pendentes se conciliam.')
        if (p.status !== 'PENDING')
          throw ApiError.conflict('INVALID_STATE', 'O recebimento já não está pendente.')
        if (!covers(s.confirm, a.legal_entity_id))
          throw denied('Não executa recebimentos desta entidade.')
        if (p.created_by === context.userId)
          throw ApiError.conflict(
            'SELF_CONFIRMATION',
            'Quem registou o recebimento não o executa (nem ao conciliar).'
          )
      }
      const lines = lineIds.length
        ? ((
            await scope.trx.rawQuery(
              `select l.*, l.booking_date::text as bd, l.value_date::text as vd from finance_bank_statement_lines l
                where l.tenant_id = ? and l.id = any(?::uuid[])`,
              [t, lineIds]
            )
          ).rows as any[])
        : []
      const txs = txIds.length
        ? ((
            await scope.trx.rawQuery(
              `select x.*, x.value_date::text as vd from treasury_transactions x
                where x.tenant_id = ? and x.id = any(?::uuid[])`,
              [t, txIds]
            )
          ).rows as any[])
        : []
      if (
        lines.length !== lineIds.length ||
        lines.some((l) => l.financial_account_id !== a.id || !l.active)
      )
        fail([
          {
            path: 'lineIds',
            code: 'NOT_FOUND',
            message: 'Linha que não é de um extracto activo desta conta.',
          },
        ])
      if (txs.length !== txIds.length || txs.some((x) => x.financial_account_id !== a.id))
        fail([
          {
            path: 'transactionIds',
            code: 'NOT_FOUND',
            message: 'Movimento que não é desta conta.',
          },
        ])
      if (txs.some((x) => x.status !== 'CONFIRMED'))
        throw ApiError.conflict(
          'TRANSACTION_NOT_CONFIRMED',
          'Só os movimentos confirmados se conciliam (confirme-os primeiro na tesouraria).'
        )
      // A forma e as somas conferem antes de tudo o resto (e antes de executar qualquer recebimento).
      const recLines = lines.map(asLine)
      const planned: RecTx[] = [
        ...txs.map(asTx),
        ...payments.map((p) => ({
          id: p.id,
          direction: 'IN' as const,
          amount: dbCents(p.amount),
          date: day(p.value_date),
          reference: p.reference,
        })),
      ]
      fail(checkGroup(recLines, planned))
      const taken = (
        await scope.trx.rawQuery(
          `select 1 from finance_reconciliation_items where tenant_id = ? and active
             and (statement_line_id = any(?::uuid[]) or transaction_id = any(?::uuid[])) limit 1`,
          [t, lineIds, txIds]
        )
      ).rows[0]
      if (taken)
        throw ApiError.conflict(
          'ALREADY_RECONCILED',
          'Uma das linhas ou dos movimentos já está noutra conciliação.'
        )
      const executed: RecTx[] = []
      for (const p of payments) {
        await executePaymentIn(scope, p)
        const x = (
          await scope.trx.rawQuery(
            `select x.*, x.value_date::text as vd from treasury_transactions x
              where x.tenant_id = ? and x.payment_id = ?`,
            [t, p.id]
          )
        ).rows[0] as any
        executed.push(asTx(x))
      }
      const allTx = [...txs.map(asTx), ...executed]
      const id = await insertReconciliation(
        scope,
        a,
        'MANUAL',
        {
          manual: true,
          lines: recLines.length,
          transactions: allTx.length,
          executedReceipts: executed.length,
        },
        recLines,
        allTx,
        note
      )
      await audit(scope, {
        action: 'finance_reconciliation.matched',
        entityType: 'finance_reconciliation',
        entityId: id,
        metadata: {
          accountId: a.id,
          lines: recLines.length,
          transactions: allTx.length,
          executedReceipts: payments.map((p) => p.id),
          total: money(recLines.reduce((x, l) => x + lineSigned(l), 0n)),
        },
      })
      return recDetail(scope, id, s)
    })
  }

  list(
    context: TenantContext,
    f: { accountId?: string; status?: string; limit: number; offset: number }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = visible(s)
      if (les !== null && !les.length) throw denied('Não pode consultar a conciliação.')
      const params: unknown[] = [context.tenantId]
      let where = 'r.tenant_id = ?'
      if (les !== null) {
        where += ` and r.legal_entity_id in (${les.map(() => '?').join(', ')})`
        params.push(...les)
      }
      if (f.accountId) ((where += ' and r.financial_account_id = ?'), params.push(f.accountId))
      if (f.status) ((where += ' and r.status = ?'), params.push(f.status))
      const total = (
        (
          await scope.trx.rawQuery(
            `select count(*)::int as n from finance_reconciliations r where ${where}`,
            params as never[]
          )
        ).rows[0] as any
      ).n as number
      const rows = (
        await scope.trx.rawQuery(
          `${REC_SELECT} where ${where} order by r.created_at desc, r.id limit ? offset ?`,
          [...params, f.limit, f.offset] as never[]
        )
      ).rows as any[]
      return { total, items: rows.map((r) => recView(r, s)) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      return recDetail(scope, id, await scopesOf(scope))
    })
  }

  /**
   * Desfaz uma conciliação, com motivo: as linhas e os movimentos voltam a estar por conciliar. Um recebimento
   * executado ao conciliar continua executado (a liquidação corrige-se pelos estornos, não aqui).
   */
  undo(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const s = await scopesOf(scope)
      const t = context.tenantId
      const head = (
        await scope.trx.rawQuery(
          `select financial_account_id, legal_entity_id from finance_reconciliations where tenant_id = ? and id = ?`,
          [t, id]
        )
      ).rows[0] as any
      if (!head || !canRead(s, head.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, head.legal_entity_id))
        throw denied('Não desfaz conciliações desta entidade.')
      await scope.trx.rawQuery(
        `select id from financial_accounts where tenant_id = ? and id = ? for update`,
        [t, head.financial_account_id]
      )
      const r = (
        await scope.trx.rawQuery(
          `select * from finance_reconciliations where tenant_id = ? and id = ? for update`,
          [t, id]
        )
      ).rows[0] as any
      if (Number(raw.expectedVersion) !== Number(r.version))
        throw ApiError.versionConflict(Number(r.version))
      if (r.status !== 'ACTIVE')
        throw ApiError.conflict('INVALID_STATE', 'A conciliação já foi desfeita.')
      const reason = reasonOf(raw.reason)
      if (!reason)
        fail([{ path: 'reason', code: 'REQUIRED', message: 'Motivo (pelo menos 5 caracteres).' }])
      await scope.trx.rawQuery(
        `update finance_reconciliation_items set active = false, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and reconciliation_id = ? and active`,
        [context.userId, t, id]
      )
      await scope.trx.rawQuery(
        `update finance_reconciliations set status = 'UNDONE', undo_reason = ?, undone_by = ?, undone_at = now(),
            version = version + 1, updated_at = now(), updated_by = ? where tenant_id = ? and id = ?`,
        [reason, context.userId, context.userId, t, id] as never[]
      )
      await audit(scope, {
        action: 'finance_reconciliation.undone',
        entityType: 'finance_reconciliation',
        entityId: id,
        metadata: { reason, method: r.method },
      })
      return recDetail(scope, id, s)
    })
  }
}
