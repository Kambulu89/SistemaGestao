import { ApiError } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { toCsv, type ExportColumn, type ExportRow } from '#shared/export/tabular'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { entryExpenseSplit, expenseRulesWithoutCostCenter } from '#modules/accounting/index'
import { executionInputs } from '#modules/finance/application/budget_execution_inputs'
import {
  canRead,
  scopesOf,
  storedLines,
  type Scopes,
} from '#modules/finance/application/budgets_service'
import { buildExecution } from '#modules/finance/domain/budget_execution'
import { dbCents, money } from '#modules/finance/domain/treasury'

/*
 * Execução e reconciliação do orçamento (Prompt 11, bloco 11.9b, D-087). Só leitura, com `finance.budgets.read`
 * (ou manage/approve) no âmbito da entidade do orçamento; um orçamento fora do âmbito ou de outra empresa dá 404.
 *
 * - Relatório: orçado / comprometido / trânsito / realizado / disponível / desvio por conta × centro de custo × mês,
 *   por centro de custo (controlo anual) e por conta sem centro de custo.
 * - Reconciliação Compras ↔ razão: regras de gastos sem centro de custo (P1-2), cada factura/nota com a parte de
 *   gastos e de stock, o estado contabilístico e o que o razão tem com e sem o centro de custo, e os bens em stock
 *   por centro de custo (comprados vs. saídos do armazém, D1a/P1-3).
 * - Exportação CSV do relatório, auditada; textos neutralizados contra fórmulas, números exactos.
 */

async function budgetFor(scope: TenantScope, id: string, s: Scopes) {
  if (!isUuid(id)) throw ApiError.notFound()
  const b = (
    await scope.trx.rawQuery(
      `select b.*, le.code as le_code, fy.code as fy_code from finance_budgets b
         join legal_entities le on le.tenant_id = b.tenant_id and le.id = b.legal_entity_id
         join fiscal_years fy on fy.tenant_id = b.tenant_id and fy.id = b.fiscal_year_id
        where b.tenant_id = ? and b.id = ?`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as any
  if (!b || !canRead(s, b.legal_entity_id)) throw ApiError.notFound()
  return b
}

/** A versão pedida (do mesmo orçamento), ou a activa/fechada, ou a mais recente. */
async function versionFor(scope: TenantScope, b: any, versionId?: string) {
  if (versionId !== undefined && !isUuid(versionId)) throw ApiError.notFound()
  const rows = (
    await scope.trx.rawQuery(
      `select id, number, status, currency, control from finance_budget_versions
        where tenant_id = ? and budget_id = ? order by number desc`,
      [scope.context.tenantId, b.id]
    )
  ).rows as any[]
  const v = versionId
    ? rows.find((r) => r.id === versionId)
    : (rows.find((r) => r.id === b.active_version_id) ?? rows[0])
  if (!v) throw ApiError.notFound()
  return {
    id: v.id as string,
    number: Number(v.number),
    status: v.status as string,
    currency: String(v.currency).trim(),
    control: v.control as string,
  }
}

async function labels(scope: TenantScope, accountIds: string[], costCenterIds: string[]) {
  const t = scope.context.tenantId
  const accounts = new Map<string, { id: string; code: string; name: string; nature: string }>()
  const centers = new Map<string, { id: string; code: string; name: string }>()
  if (accountIds.length)
    for (const r of (
      await scope.trx.rawQuery(
        `select id, code, name, nature from accounts where tenant_id = ? and id = any(?::uuid[])`,
        [t, accountIds]
      )
    ).rows as any[])
      accounts.set(r.id, { id: r.id, code: r.code, name: r.name, nature: r.nature })
  if (costCenterIds.length)
    for (const r of (
      await scope.trx.rawQuery(
        `select id, code, name from cost_centers where tenant_id = ? and id = any(?::uuid[])`,
        [t, costCenterIds]
      )
    ).rows as any[])
      centers.set(r.id, { id: r.id, code: r.code, name: r.name })
  return { accounts, centers }
}

async function reportOf(scope: TenantScope, b: any, versionId?: string) {
  const version = await versionFor(scope, b, versionId)
  const input = await executionInputs(scope, b.legal_entity_id, b.fiscal_year_id)
  const lines = await storedLines(scope, version.id)
  const x = buildExecution({
    periods: input.periods,
    lines,
    actuals: input.actuals,
    commitments: input.commitments,
    documents: input.documents,
  })
  const { accounts, centers } = await labels(
    scope,
    [...new Set(x.accounts.map((r) => r.accountId))],
    [
      ...new Set([
        ...x.costCenters.map((r) => r.costCenterId),
        ...x.accounts.flatMap((r) => (r.costCenterId ? [r.costCenterId] : [])),
      ]),
    ]
  )
  const cc = (id: string | null) => (id ? (centers.get(id) ?? { id, code: '?', name: '' }) : null)
  const acc = (id: string) => accounts.get(id) ?? { id, code: '?', name: '', nature: 'EXPENSE' }
  const byCode = (a: string, b2: string) => a.localeCompare(b2)
  return {
    budget: {
      id: b.id as string,
      code: b.code as string,
      name: b.name as string,
      status: b.status as string,
      legalEntity: { id: b.legal_entity_id as string, code: b.le_code as string },
      fiscalYear: {
        id: b.fiscal_year_id as string,
        code: b.fy_code as string,
        startDate: input.fiscalYear.startDate,
        endDate: input.fiscalYear.endDate,
      },
    },
    version,
    periods: input.periods.map((p) => ({ id: p.id, number: p.number, name: p.name })),
    accounts: x.accounts
      .map((r) => ({ ...r, account: acc(r.accountId), costCenter: cc(r.costCenterId) }))
      .sort((a, b2) =>
        a.account.code === b2.account.code
          ? byCode(a.costCenter?.code ?? '', b2.costCenter?.code ?? '')
          : byCode(a.account.code, b2.account.code)
      ),
    costCenters: x.costCenters
      .map((r) => ({ ...r, costCenter: cc(r.costCenterId)! }))
      .sort((a, b2) => byCode(a.costCenter.code, b2.costCenter.code)),
    withoutCostCenter: x.withoutCostCenter
      .map((r) => ({ ...r, account: acc(r.accountId) }))
      .sort((a, b2) => byCode(a.account.code, b2.account.code)),
    totals: x.totals,
  }
}

const sumCents = (xs: string[]) => xs.reduce((a, v) => a + dbCents(v), 0n)

export class FinanceBudgetExecutionService {
  report(context: TenantContext, id: string, f: { versionId?: string }) {
    return runInTenant(context, async (scope) => {
      const b = await budgetFor(scope, id, await scopesOf(scope))
      return reportOf(scope, b, f.versionId)
    })
  }

  /** Reconciliação Compras ↔ razão para o exercício do orçamento. */
  reconciliation(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const b = await budgetFor(scope, id, await scopesOf(scope))
      const input = await executionInputs(scope, b.legal_entity_id, b.fiscal_year_id)
      const docs = input.rawDocuments
      const split = await entryExpenseSplit(scope, [
        ...new Set(docs.flatMap((d) => (d.entryId ? [d.entryId] : []))),
      ])
      const { centers } = await labels(
        scope,
        [],
        [
          ...new Set([
            ...docs.map((d) => d.costCenterId),
            ...input.actuals.flatMap((a) => (a.costCenterId ? [a.costCenterId] : [])),
          ]),
        ]
      )
      const cc = (ccId: string) => centers.get(ccId) ?? { id: ccId, code: '?', name: '' }
      const documents = docs.map((d) => {
        const parts = d.entryId && !d.inTransit ? (split.get(d.entryId) ?? []) : []
        const withCc = sumCents(
          parts.filter((p) => p.costCenterId === d.costCenterId).map((p) => p.amount)
        )
        const without = sumCents(parts.filter((p) => !p.costCenterId).map((p) => p.amount))
        const other = sumCents(
          parts
            .filter((p) => p.costCenterId && p.costCenterId !== d.costCenterId)
            .map((p) => p.amount)
        )
        const expense = dbCents(d.expensePart)
        const flags: string[] = []
        if (d.inTransit) flags.push('IN_TRANSIT')
        if (d.accountingStatus === 'REVERSED') flags.push('REVERSED')
        if (!d.inTransit && expense !== 0n && withCc === 0n)
          flags.push('POSTED_WITHOUT_COST_CENTER')
        else if (!d.inTransit && withCc !== expense) flags.push('EXPENSE_DIFFERS')
        if (dbCents(d.stockPart) !== 0n) flags.push('STOCK')
        return {
          type: d.sourceType,
          id: d.sourceId,
          ref: d.ref,
          date: d.date,
          costCenter: cc(d.costCenterId),
          actual: d.actual,
          expensePart: d.expensePart,
          stockPart: d.stockPart,
          accountingStatus: d.accountingStatus,
          ledger: {
            withCostCenter: money(withCc),
            withoutCostCenter: money(without),
            otherCostCenter: money(other),
          },
          flags,
        }
      })
      // Bens em stock por centro de custo: o que as facturas saldaram nas recepções vs. o que saiu do armazém.
      const stock = new Map<string, { purchased: bigint; issued: bigint }>()
      const st = (ccId: string) => {
        let s = stock.get(ccId)
        if (!s) stock.set(ccId, (s = { purchased: 0n, issued: 0n }))
        return s
      }
      for (const d of docs)
        if (dbCents(d.stockPart) !== 0n) st(d.costCenterId).purchased += dbCents(d.stockPart)
      for (const a of input.actuals)
        if (a.source === 'INVENTORY' && a.nature === 'EXPENSE' && a.costCenterId)
          st(a.costCenterId).issued += a.amount
      return {
        budget: {
          id: b.id as string,
          code: b.code as string,
          legalEntity: { id: b.legal_entity_id, code: b.le_code },
        },
        rulesWithoutCostCenter: await expenseRulesWithoutCostCenter(scope, b.legal_entity_id),
        documents,
        stock: [...stock.entries()]
          .map(([ccId, s]) => ({
            costCenter: cc(ccId),
            purchased: money(s.purchased),
            issuedToCostCenter: money(s.issued),
          }))
          .sort((a, b2) => a.costCenter.code.localeCompare(b2.costCenter.code)),
        summary: {
          documents: documents.length,
          inTransit: documents.filter((d) => d.flags.includes('IN_TRANSIT')).length,
          postedWithoutCostCenter: documents.filter((d) =>
            d.flags.includes('POSTED_WITHOUT_COST_CENTER')
          ).length,
          expenseDiffers: documents.filter((d) => d.flags.includes('EXPENSE_DIFFERS')).length,
        },
      }
    })
  }

  /** CSV do relatório (uma linha por conta/centro e mês com valores, mais o total do exercício), auditado. */
  export(context: TenantContext, id: string, f: { versionId?: string }) {
    return runInTenant(context, async (scope) => {
      const b = await budgetFor(scope, id, await scopesOf(scope))
      const r = await reportOf(scope, b, f.versionId)
      const columns: ExportColumn[] = [
        { key: 'section', label: 'Secção' },
        { key: 'account', label: 'Conta' },
        { key: 'accountName', label: 'Nome da conta' },
        { key: 'costCenter', label: 'Centro de custo' },
        { key: 'costCenterName', label: 'Nome do centro de custo' },
        { key: 'period', label: 'Período' },
        { key: 'budget', label: 'Orçado', type: 'number' },
        { key: 'committed', label: 'Comprometido', type: 'number' },
        { key: 'inTransit', label: 'Em trânsito', type: 'number' },
        { key: 'actual', label: 'Realizado', type: 'number' },
        { key: 'available', label: 'Disponível', type: 'number' },
        { key: 'variance', label: 'Desvio', type: 'number' },
      ]
      const rows: ExportRow[] = []
      for (const a of r.accounts) {
        const base = {
          section: a.nature === 'EXPENSE' ? 'Gastos' : 'Rendimentos',
          account: a.account.code,
          accountName: a.account.name,
          costCenter: a.costCenter?.code ?? '',
          costCenterName: a.costCenter?.name ?? '',
        }
        r.periods.forEach((p, i) => {
          if (dbCents(a.budget[i]) === 0n && dbCents(a.actual[i]) === 0n) return
          rows.push({
            ...base,
            period: p.name,
            budget: a.budget[i],
            actual: a.actual[i],
            variance: money(dbCents(a.budget[i]) - dbCents(a.actual[i])),
          })
        })
        rows.push({ ...base, period: 'Exercício', ...a.totals })
      }
      for (const c of r.costCenters)
        rows.push({
          section: 'Centro de custo (controlo anual)',
          costCenter: c.costCenter.code,
          costCenterName: c.costCenter.name,
          period: 'Exercício',
          ...c.totals,
        })
      for (const w of r.withoutCostCenter)
        rows.push({
          section: 'Gastos sem centro de custo',
          account: w.account.code,
          accountName: w.account.name,
          period: 'Exercício',
          ...w.totals,
        })
      await audit(scope, {
        action: 'finance_budget.report_exported',
        entityType: 'finance_budget',
        entityId: b.id,
        metadata: { versionId: r.version.id, format: 'csv', rows: rows.length },
      })
      return {
        buffer: toCsv(columns, rows),
        fileName: `orcamento-${r.budget.code}-v${r.version.number}.csv`,
        contentType: 'text/csv; charset=utf-8',
      }
    })
  }
}
