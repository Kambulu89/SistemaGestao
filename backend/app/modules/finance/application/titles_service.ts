import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { permissionScope, type PermissionScope } from '#modules/rbac/index'
import { salesTitleSources } from '#modules/sales/index'
import { procurementTitleSources } from '#modules/procurement/index'
import { payrollObligations } from '#modules/hr/index'
import { dbCents, dbRate, money, toFunctional } from '#modules/finance/domain/treasury'
import {
  AGING_BUCKETS,
  type AgingBucket,
  agingOf,
  normalizePlan,
  type OriginType,
  PAYROLL_PARTY,
  schedule,
  type TitleKind,
} from '#modules/finance/domain/titles'

/*
 * Carteira de títulos (Prompt 11, bloco 11.2). Permissões no âmbito da entidade legal: `finance.titles.read` consulta
 * a carteira e a antiguidade; `finance.titles.manage` sincroniza e replaneia prestações (com motivo).
 *
 * Cada documento de origem validado gera um título uma única vez (índice único): factura de venda emitida → a receber;
 * obrigação de compra e obrigação salarial → a pagar. As Finanças leem-nos pelos contratos das origens; os factos ficam
 * fixos e só os ajustes (notas) e o liquidado são copiados de novo em cada sincronização, enquanto os pagamentos
 * vivem nas origens (até à 11.3). A sincronização corre antes de cada consulta da carteira, pelo comando
 * `finance:sync-titles` e a pedido.
 */

const today = () => new Date().toISOString().slice(0, 10)
const DATE = /^\d{4}-\d{2}-\d{2}$/
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10)
const covers = (s: PermissionScope, le: string) => s.tenant || s.legalEntityIds.has(le)
const fail = (issues: ErrorDetail[]) => {
  if (issues.length) throw ApiError.validation(issues)
}

async function scopesOf(scope: TenantScope) {
  return {
    read: await permissionScope(scope, 'finance.titles.read'),
    manage: await permissionScope(scope, 'finance.titles.manage'),
  }
}
type Scopes = Awaited<ReturnType<typeof scopesOf>>
const canRead = (s: Scopes, le: string) => covers(s.read, le) || covers(s.manage, le)

/** Entidades que o pedido vê (todas as da empresa com âmbito de empresa). */
async function entitiesOf(scope: TenantScope, s: Scopes, only?: string) {
  const t = scope.context.tenantId
  const all = (
    (
      await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ? order by code`, [
        t,
      ])
    ).rows as any[]
  ).map((r) => r.id as string)
  if (only) {
    if (!isUuid(only) || !all.includes(only) || !canRead(s, only)) throw ApiError.notFound()
    return [only]
  }
  const visible = all.filter((le) => canRead(s, le))
  if (!visible.length && !s.read.tenant && !s.manage.tenant)
    throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar a carteira de títulos.')
  return visible
}

interface Source {
  originType: OriginType
  originId: string
  ref: string
  partnerId: string | null
  partyLabel: string
  issueDate: string
  dueDate: string
  currency: string
  exchangeRate: string | null
  amount: string
  adjustments: string
  settled: string
}

async function sourcesOf(scope: TenantScope, le: string): Promise<Source[]> {
  const f = (
    await scope.trx.rawQuery(
      `select functional_currency from legal_entities where tenant_id = ? and id = ?`,
      [scope.context.tenantId, le]
    )
  ).rows[0] as any
  if (!f) return []
  const functional = String(f.functional_currency).trim()
  const payroll = (await payrollObligations(scope, { legalEntityId: le })).map((o) => {
    const issue = day(o.period)
    const due = o.dueDate && o.dueDate >= issue ? o.dueDate : issue
    return {
      originType: 'PAYROLL_OBLIGATION' as const,
      originId: o.id,
      ref: `${o.runCode} · ${o.kind}`,
      partnerId: null,
      partyLabel: PAYROLL_PARTY[o.kind] ?? o.kind,
      issueDate: issue,
      dueDate: due,
      currency: String(o.currency).trim(),
      exchangeRate: String(o.currency).trim() === functional ? '1' : null,
      amount: money(dbCents(o.amount)),
      adjustments: '0.00',
      settled: money(dbCents(o.paidAmount)),
    }
  })
  return [
    ...(await salesTitleSources(scope, le)),
    ...(await procurementTitleSources(scope, le)),
    ...payroll,
  ]
}

/** Copia as origens para a carteira (idempotente): cria o que falta com o plano 1 e actualiza ajustes e liquidado. */
export async function syncTitles(scope: TenantScope, les: string[]) {
  const t = scope.context.tenantId
  let created = 0
  let updated = 0
  for (const le of les) {
    // Estado actual da carteira, lido sem bloqueio: só se escreve o que é novo ou mudou. Um `insert … on conflict do
    // update … where` bloqueia a linha mesmo quando nada muda, e com isso cada consulta esperava pelas outras.
    const current = new Map<string, any>(
      (
        (
          await scope.trx.rawQuery(
            `select origin_type, origin_id, adjustments, settled, status from finance_titles
              where tenant_id = ? and legal_entity_id = ?`,
            [t, le]
          )
        ).rows as any[]
      ).map((x) => [`${x.origin_type}:${x.origin_id}`, x])
    )
    for (const s of await sourcesOf(scope, le)) {
      const total = dbCents(s.amount) + dbCents(s.adjustments)
      const status = total - dbCents(s.settled) <= 0n ? 'SETTLED' : 'OPEN'
      const kind: TitleKind = s.originType === 'SALES_INVOICE' ? 'RECEIVABLE' : 'PAYABLE'
      const was = current.get(`${s.originType}:${s.originId}`)
      if (
        was &&
        dbCents(was.adjustments) === dbCents(s.adjustments) &&
        dbCents(was.settled) === dbCents(s.settled) &&
        was.status === status
      )
        continue
      const r = (
        await scope.trx.rawQuery(
          `insert into finance_titles (tenant_id, legal_entity_id, kind, origin_type, origin_id, origin_ref, partner_id,
              party_label, issue_date, due_date, currency, exchange_rate, amount, adjustments, settled, status,
              created_by, updated_by)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           on conflict (tenant_id, origin_type, origin_id) do update
             set adjustments = excluded.adjustments, settled = excluded.settled, status = excluded.status,
                 synced_at = now(), updated_at = now()
             where finance_titles.adjustments <> excluded.adjustments or finance_titles.settled <> excluded.settled
                or finance_titles.status <> excluded.status
           returning id, (xmax = 0) as inserted`,
          [
            t,
            le,
            kind,
            s.originType,
            s.originId,
            s.ref.slice(0, 120),
            s.partnerId,
            s.partyLabel.slice(0, 200),
            s.issueDate,
            s.dueDate,
            s.currency,
            s.exchangeRate,
            s.amount,
            s.adjustments,
            s.settled,
            status,
            scope.context.userId,
            scope.context.userId,
          ] as never[]
        )
      ).rows[0] as any
      if (!r) continue
      if (r.inserted) {
        created++
        if (total > 0n)
          await scope.trx.rawQuery(
            `insert into finance_title_installments (tenant_id, title_id, plan_no, seq, due_date, amount, created_by, updated_by)
             values (?, ?, 1, 1, ?, ?, ?, ?)`,
            [
              t,
              r.id,
              s.dueDate,
              money(total),
              scope.context.userId,
              scope.context.userId,
            ] as never[]
          )
      } else updated++
    }
  }
  return { created, updated }
}

/** Calendário do plano em vigor de vários títulos (uma consulta). */
async function plans(scope: TenantScope, titles: any[]) {
  if (!titles.length) return new Map<string, any[]>()
  const rows = (
    await scope.trx.rawQuery(
      `select i.title_id, i.seq, i.due_date::text as d, i.amount from finance_title_installments i
         join finance_titles t on t.tenant_id = i.tenant_id and t.id = i.title_id and t.plan_no = i.plan_no
        where i.tenant_id = ? and i.title_id = any(?::uuid[]) order by i.title_id, i.seq`,
      [scope.context.tenantId, titles.map((x) => x.id)] as never[]
    )
  ).rows as any[]
  const out = new Map<string, any[]>()
  for (const r of rows) {
    if (!out.has(r.title_id)) out.set(r.title_id, [])
    out.get(r.title_id)!.push({ seq: Number(r.seq), dueDate: r.d, amount: dbCents(r.amount) })
  }
  return out
}

function computed(x: any, plan: any[], asOf: string) {
  const total = dbCents(x.amount) + dbCents(x.adjustments)
  const settled = dbCents(x.settled)
  const rows = schedule(
    plan.length ? plan : [{ seq: 1, dueDate: day(x.due_date), amount: total }],
    total,
    settled,
    asOf
  )
  const open = rows.reduce((s, r) => s + r.open, 0n)
  const next = rows.find((r) => r.open > 0n) ?? null
  const rate = x.exchange_rate === null ? null : dbRate(x.exchange_rate)
  return {
    total,
    settled,
    open,
    rows,
    nextDue: next?.dueDate ?? null,
    daysOverdue: rows.reduce((m, r) => (r.daysOverdue > m ? r.daysOverdue : m), 0),
    functionalOpen: rate === null ? null : toFunctional(open, rate),
  }
}

function titleView(x: any, c: ReturnType<typeof computed>) {
  return {
    id: x.id as string,
    version: Number(x.version),
    legalEntity: { id: x.legal_entity_id as string, code: x.le_code as string },
    kind: x.kind as TitleKind,
    originType: x.origin_type as OriginType,
    originId: x.origin_id as string,
    originRef: x.origin_ref as string,
    partnerId: (x.partner_id as string) ?? null,
    party: x.party_label as string,
    issueDate: day(x.issue_date),
    dueDate: day(x.due_date),
    currency: String(x.currency).trim(),
    exchangeRate: x.exchange_rate === null ? null : String(x.exchange_rate),
    amount: money(dbCents(x.amount)),
    adjustments: money(dbCents(x.adjustments)),
    total: money(c.total),
    settled: money(c.settled),
    open: money(c.open),
    functionalOpen: c.functionalOpen === null ? null : money(c.functionalOpen),
    status: c.open <= 0n ? 'SETTLED' : c.daysOverdue > 0 ? 'OVERDUE' : 'OPEN',
    nextDue: c.nextDue,
    daysOverdue: c.daysOverdue,
    planNo: Number(x.plan_no),
    installments: c.rows.length,
    syncedAt: new Date(x.synced_at).toISOString(),
  }
}

const TITLE_SELECT = `select t.*, le.code as le_code from finance_titles t
  join legal_entities le on le.tenant_id = t.tenant_id and le.id = t.legal_entity_id`

export class FinanceTitleService {
  list(
    context: TenantContext,
    f: {
      kind?: string
      legalEntityId?: string
      status?: string
      partnerId?: string
      originType?: string
      q?: string
      limit: number
      offset: number
    }
  ) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entitiesOf(scope, s, f.legalEntityId)
      await syncTitles(scope, les)
      if (!les.length) return { total: 0, items: [] }
      const params: unknown[] = [context.tenantId, ...les]
      let where = `t.tenant_id = ? and t.legal_entity_id in (${les.map(() => '?').join(', ')})`
      if (f.kind) ((where += ' and t.kind = ?'), params.push(f.kind))
      if (f.originType) ((where += ' and t.origin_type = ?'), params.push(f.originType))
      if (f.partnerId && isUuid(f.partnerId))
        ((where += ' and t.partner_id = ?'), params.push(f.partnerId))
      if (f.status === 'SETTLED') where += " and t.status = 'SETTLED'"
      else if (f.status === 'OPEN' || f.status === 'OVERDUE') where += " and t.status = 'OPEN'"
      if (f.q) {
        const like = `%${f.q.toLowerCase()}%`
        where += ' and (lower(t.origin_ref) like ? or lower(t.party_label) like ?)'
        params.push(like, like)
      }
      const asOf = today()
      const rows = (
        await scope.trx.rawQuery(
          `${TITLE_SELECT} where ${where} order by t.due_date, t.origin_ref`,
          params as never[]
        )
      ).rows as any[]
      // "Vencido" depende do calendário (prestações): filtra-se depois de calculado.
      const p = await plans(scope, rows)
      let items = rows.map((x) => titleView(x, computed(x, p.get(x.id) ?? [], asOf)))
      if (f.status === 'OVERDUE') items = items.filter((i) => i.status === 'OVERDUE')
      return { total: items.length, items: items.slice(f.offset, f.offset + f.limit) }
    })
  }

  get(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const x0 = (
        await scope.trx.rawQuery(
          `select legal_entity_id from finance_titles where tenant_id = ? and id = ?`,
          [context.tenantId, id]
        )
      ).rows[0] as any
      if (!x0) throw ApiError.notFound()
      const s = await scopesOf(scope)
      if (!canRead(s, x0.legal_entity_id)) throw ApiError.notFound()
      await syncTitles(scope, [x0.legal_entity_id])
      return detail(scope, id, s)
    })
  }

  /** Novo plano de prestações (substitui o anterior, que fica no histórico). */
  replan(context: TenantContext, id: string, raw: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      if (!isUuid(id)) throw ApiError.notFound()
      const x = (
        await scope.trx.rawQuery(
          `select * from finance_titles where tenant_id = ? and id = ? for update`,
          [context.tenantId, id]
        )
      ).rows[0] as any
      if (!x) throw ApiError.notFound()
      const s = await scopesOf(scope)
      if (!canRead(s, x.legal_entity_id)) throw ApiError.notFound()
      if (!covers(s.manage, x.legal_entity_id))
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não gere a carteira desta entidade.')
      if (Number(raw.expectedVersion) !== Number(x.version))
        throw ApiError.versionConflict(Number(x.version))
      const total = dbCents(x.amount) + dbCents(x.adjustments)
      if (total - dbCents(x.settled) <= 0n)
        throw ApiError.conflict(
          'TITLE_SETTLED',
          'O título está liquidado: não há prestações a replanear.'
        )
      const v = normalizePlan(raw, { total, issueDate: day(x.issue_date) })
      fail(v.issues)
      const plan = Number(x.plan_no) + 1
      for (const i of v.installments)
        await scope.trx.rawQuery(
          `insert into finance_title_installments (tenant_id, title_id, plan_no, seq, due_date, amount, reason, created_by, updated_by)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            context.tenantId,
            id,
            plan,
            i.seq,
            i.dueDate,
            money(i.amount),
            v.reason,
            context.userId,
            context.userId,
          ] as never[]
        )
      await scope.trx.rawQuery(
        `update finance_titles set plan_no = ?, version = version + 1, updated_at = now(), updated_by = ?
          where tenant_id = ? and id = ?`,
        [plan, context.userId, context.tenantId, id] as never[]
      )
      await audit(scope, {
        action: 'finance_title.replanned',
        entityType: 'finance_title',
        entityId: id,
        metadata: { plan, installments: v.installments.length, reason: v.reason },
      })
      return detail(scope, id, s)
    })
  }

  /** Antiguidade (pelas prestações) por entidade e moeda, com o valor funcional e a posição líquida por contraparte. */
  aging(context: TenantContext, f: { kind?: string; legalEntityId?: string; asOf?: string }) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entitiesOf(scope, s, f.legalEntityId)
      await syncTitles(scope, les)
      const asOf = f.asOf && DATE.test(f.asOf) ? f.asOf : today()
      if (!les.length) return { asOf, groups: [], partners: [] }
      const params: unknown[] = [context.tenantId, ...les]
      let where = `t.tenant_id = ? and t.legal_entity_id in (${les.map(() => '?').join(', ')}) and t.status = 'OPEN'`
      if (f.kind) ((where += ' and t.kind = ?'), params.push(f.kind))
      const rows = (await scope.trx.rawQuery(`${TITLE_SELECT} where ${where}`, params as never[]))
        .rows as any[]
      const p = await plans(scope, rows)
      const groups = new Map<string, any>()
      const partners = new Map<string, any>()
      for (const x of rows) {
        const c = computed(x, p.get(x.id) ?? [], asOf)
        const cur = String(x.currency).trim()
        const k = `${x.legal_entity_id}|${x.kind}|${cur}`
        if (!groups.has(k))
          groups.set(k, {
            legalEntity: { id: x.legal_entity_id, code: x.le_code },
            kind: x.kind,
            currency: cur,
            titles: 0,
            buckets: Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0n])),
            open: 0n,
            functionalOpen: 0n,
            withoutRate: 0,
          })
        const g = groups.get(k)
        g.titles++
        g.open += c.open
        const a = agingOf(c.rows)
        for (const b of AGING_BUCKETS) g.buckets[b] += a[b as AgingBucket]
        if (c.functionalOpen === null) g.withoutRate++
        else g.functionalOpen += c.functionalOpen
        // Posição por contraparte (o mesmo terceiro pode ser cliente e fornecedor): a receber − a pagar.
        if (x.partner_id) {
          const pk = `${x.partner_id}|${cur}`
          if (!partners.has(pk))
            partners.set(pk, {
              partnerId: x.partner_id,
              party: x.party_label,
              currency: cur,
              receivable: 0n,
              payable: 0n,
            })
          const pp = partners.get(pk)
          if (x.kind === 'RECEIVABLE') pp.receivable += c.open
          else pp.payable += c.open
        }
      }
      return {
        asOf,
        groups: [...groups.values()].map((g) => ({
          legalEntity: g.legalEntity,
          kind: g.kind as TitleKind,
          currency: g.currency,
          titles: g.titles,
          open: money(g.open),
          buckets: Object.fromEntries(
            Object.entries(g.buckets).map(([b, v]) => [b, money(v as bigint)])
          ) as Record<AgingBucket, string>,
          functionalOpen: money(g.functionalOpen),
          withoutRate: g.withoutRate,
        })),
        partners: [...partners.values()]
          .map((pp) => ({
            partnerId: pp.partnerId as string,
            party: pp.party as string,
            currency: pp.currency as string,
            receivable: money(pp.receivable),
            payable: money(pp.payable),
            net: money((pp.receivable as bigint) - (pp.payable as bigint)),
          }))
          .sort((a, b) => a.party.localeCompare(b.party)),
      }
    })
  }

  /** Sincronizar a pedido (quem gere a carteira) as entidades que vê. */
  sync(context: TenantContext, legalEntityId?: string) {
    return runInTenant(context, async (scope) => {
      const s = await scopesOf(scope)
      const les = await entitiesOf(scope, s, legalEntityId)
      const managed = les.filter((le) => covers(s.manage, le))
      if (!managed.length)
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não gere a carteira de títulos.')
      const r = await syncTitles(scope, managed)
      await audit(scope, {
        action: 'finance_title.synced',
        entityType: 'finance_title',
        entityId: null,
        metadata: { entities: managed.length, ...r },
      })
      return r
    })
  }
}

async function detail(scope: TenantScope, id: string, s: Scopes) {
  const t = scope.context.tenantId
  const x = (
    await scope.trx.rawQuery(`${TITLE_SELECT} where t.tenant_id = ? and t.id = ?`, [t, id])
  ).rows[0] as any
  const all = (
    await scope.trx.rawQuery(
      `select i.*, i.due_date::text as d, u.full_name from finance_title_installments i left join users u on u.id = i.created_by
        where i.tenant_id = ? and i.title_id = ? order by i.plan_no desc, i.seq`,
      [t, id]
    )
  ).rows as any[]
  const current = all
    .filter((i) => Number(i.plan_no) === Number(x.plan_no))
    .map((i) => ({ seq: Number(i.seq), dueDate: i.d as string, amount: dbCents(i.amount) }))
  const c = computed(x, current, today())
  const history = new Map<number, any>()
  for (const i of all) {
    const n = Number(i.plan_no)
    if (!history.has(n))
      history.set(n, {
        planNo: n,
        reason: (i.reason as string) ?? null,
        createdAt: new Date(i.created_at).toISOString(),
        createdBy: (i.full_name as string) ?? null,
        installments: [],
      })
    history
      .get(n)
      .installments.push({ seq: Number(i.seq), dueDate: i.d, amount: money(dbCents(i.amount)) })
  }
  return {
    ...titleView(x, c),
    schedule: c.rows.map((r) => ({
      seq: r.seq,
      dueDate: r.dueDate,
      amount: money(r.amount),
      paid: money(r.paid),
      open: money(r.open),
      daysOverdue: r.daysOverdue,
      bucket: r.bucket,
    })),
    plans: [...history.values()],
    can: { replan: covers(s.manage, x.legal_entity_id) && c.open > 0n },
  }
}

/** Contrato para os próximos blocos (pagamentos, previsão): títulos em aberto de uma entidade. */
export async function openTitles(scope: TenantScope, legalEntityId: string, kind?: TitleKind) {
  await syncTitles(scope, [legalEntityId])
  const params: unknown[] = [scope.context.tenantId, legalEntityId]
  let where = `t.tenant_id = ? and t.legal_entity_id = ? and t.status = 'OPEN'`
  if (kind) ((where += ' and t.kind = ?'), params.push(kind))
  const rows = (
    await scope.trx.rawQuery(
      `${TITLE_SELECT} where ${where} order by t.due_date`,
      params as never[]
    )
  ).rows as any[]
  const p = await plans(scope, rows)
  return rows.map((x) => titleView(x, computed(x, p.get(x.id) ?? [], today())))
}

/**
 * Títulos a receber em aberto das entidades indicadas, com o calendário efectivo das prestações à data (para a
 * cobrança, 11.8). Sincroniza a carteira antes.
 */
export async function receivableSchedules(scope: TenantScope, les: string[], asOf: string) {
  if (!les.length) return []
  await syncTitles(scope, les)
  const rows = (
    await scope.trx.rawQuery(
      `${TITLE_SELECT} where t.tenant_id = ? and t.kind = 'RECEIVABLE' and t.status = 'OPEN'
          and t.legal_entity_id = any(?::uuid[]) order by t.due_date, t.id`,
      [scope.context.tenantId, les]
    )
  ).rows as any[]
  const p = await plans(scope, rows)
  return rows.map((x) => {
    const c = computed(x, p.get(x.id) ?? [], asOf)
    return { title: titleView(x, c), rows: c.rows }
  })
}

/**
 * Títulos em aberto (a receber e a pagar) de uma entidade com o calendário efectivo das prestações à data (para a
 * previsão de tesouraria, 11.10a). Sincroniza a carteira antes.
 */
export async function titleSchedules(scope: TenantScope, legalEntityId: string, asOf: string) {
  await syncTitles(scope, [legalEntityId])
  const rows = (
    await scope.trx.rawQuery(
      `${TITLE_SELECT} where t.tenant_id = ? and t.status = 'OPEN' and t.legal_entity_id = ?
        order by t.due_date, t.id`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows as any[]
  const p = await plans(scope, rows)
  return rows.map((x) => {
    const c = computed(x, p.get(x.id) ?? [], asOf)
    return {
      title: titleView(x, c),
      rows: c.rows.map((r) => ({ seq: r.seq, dueDate: r.dueDate, open: r.open })),
    }
  })
}
