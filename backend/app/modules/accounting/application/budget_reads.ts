import type { TenantScope } from '#modules/tenancy/index'

/*
 * Leituras da Contabilidade para o orçamento das Finanças (11.9, D-086). Só leitura, na moeda funcional.
 *
 * - Contas orçamentáveis: contas movimentáveis e activas de gastos ou rendimentos do plano activo da entidade.
 * - Exercícios da entidade com os seus períodos NORMAL (as linhas do orçamento são por período NORMAL).
 * - Realizado: linhas de lançamentos contabilizados (POSTED) em períodos NORMAL do exercício — a abertura (OPENING) e o
 *   apuramento de resultados (CLOSING, origem YEAR_CLOSE) ficam de fora, como na demonstração de resultados. O sinal é
 *   o natural da conta: débito − crédito nos gastos, crédito − débito nos rendimentos.
 */

export interface BudgetableAccount {
  id: string
  code: string
  name: string
  nature: 'EXPENSE' | 'REVENUE'
  requiresCostCenter: boolean
}

export async function budgetableAccounts(scope: TenantScope, legalEntityId: string) {
  const r = await scope.trx.rawQuery(
    `select a.id, a.code, a.name, a.nature, a.requires_cost_center from accounts a
       join account_charts c on c.tenant_id = a.tenant_id and c.id = a.chart_id
      where a.tenant_id = ? and c.legal_entity_id = ? and c.status = 'ACTIVE' and a.status = 'ACTIVE'
        and a.postable and a.nature in ('EXPENSE','REVENUE')
      order by a.code`,
    [scope.context.tenantId, legalEntityId]
  )
  return (r.rows as any[]).map((a): BudgetableAccount => ({
    id: a.id,
    code: a.code,
    name: a.name,
    nature: a.nature,
    requiresCostCenter: Boolean(a.requires_cost_center),
  }))
}

export interface FiscalYearForBudget {
  id: string
  code: string
  startDate: string
  endDate: string
  status: string
  periods: { id: string; number: number; name: string; startDate: string; endDate: string }[]
}

/** Exercícios da entidade (mais recentes primeiro) com os períodos NORMAL; `fiscalYearId` limita a um. */
export async function fiscalYearsForBudget(
  scope: TenantScope,
  legalEntityId: string,
  fiscalYearId?: string
): Promise<FiscalYearForBudget[]> {
  const t = scope.context.tenantId
  const years = (
    await scope.trx.rawQuery(
      `select id, code, start_date::text as s, end_date::text as e, status from fiscal_years
        where tenant_id = ? and legal_entity_id = ?${fiscalYearId ? ' and id = ?' : ''}
        order by start_date desc`,
      (fiscalYearId ? [t, legalEntityId, fiscalYearId] : [t, legalEntityId]) as never[]
    )
  ).rows as any[]
  if (!years.length) return []
  const periods = (
    await scope.trx.rawQuery(
      `select id, fiscal_year_id, number, name, start_date::text as s, end_date::text as e from fiscal_periods
        where tenant_id = ? and fiscal_year_id = any(?::uuid[]) and kind = 'NORMAL' order by number`,
      [t, years.map((y) => y.id)]
    )
  ).rows as any[]
  return years.map((y) => ({
    id: y.id,
    code: y.code,
    startDate: y.s,
    endDate: y.e,
    status: y.status,
    periods: periods
      .filter((p) => p.fiscal_year_id === y.id)
      .map((p) => ({
        id: p.id,
        number: Number(p.number),
        name: p.name,
        startDate: p.s,
        endDate: p.e,
      })),
  }))
}

export interface BudgetActual {
  accountId: string
  costCenterId: string | null
  periodId: string
  nature: 'EXPENSE' | 'REVENUE'
  /** Origem do lançamento (`PROCUREMENT`, `INVENTORY`, `MANUAL`, …), para a reconciliação. */
  source: string
  /** Valor no sentido natural da conta, moeda funcional, 2 casas (texto). */
  amount: string
}

/**
 * Realizado contabilizado do exercício nas contas de gastos e rendimentos, por conta, centro de custo, período e
 * origem: só lançamentos POSTED, só períodos NORMAL (sem abertura nem apuramento, nem a origem YEAR_CLOSE). Um estorno
 * é um lançamento POSTED com os lados trocados, por isso o realizado do original e do estorno somam zero.
 */
export async function budgetActuals(
  scope: TenantScope,
  legalEntityId: string,
  fiscalYearId: string
): Promise<BudgetActual[]> {
  const r = await scope.trx.rawQuery(
    `select l.account_id, l.cost_center_id, e.period_id, a.nature, e.source,
            round(sum(case when a.nature = 'EXPENSE' then l.debit_functional - l.credit_functional
                           else l.credit_functional - l.debit_functional end), 2)::text as amount
       from journal_lines l
       join journal_entries e on e.tenant_id = l.tenant_id and e.id = l.entry_id
       join fiscal_periods p on p.tenant_id = e.tenant_id and p.id = e.period_id
       join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
      where l.tenant_id = ? and e.legal_entity_id = ? and e.fiscal_year_id = ? and e.status = 'POSTED'
        and p.kind = 'NORMAL' and e.source <> 'YEAR_CLOSE' and a.nature in ('EXPENSE','REVENUE')
      group by l.account_id, l.cost_center_id, e.period_id, a.nature, e.source`,
    [scope.context.tenantId, legalEntityId, fiscalYearId]
  )
  return (r.rows as any[]).map((x) => ({
    accountId: x.account_id,
    costCenterId: x.cost_center_id ?? null,
    periodId: x.period_id,
    nature: x.nature,
    source: x.source,
    amount: x.amount,
  }))
}

export interface ExpenseRuleWithoutCostCenter {
  ruleId: string
  code: string
  name: string
  source: string
  event: string
  lines: { lineNo: number; accountCode: string; accountName: string; amountKey: string }[]
}

/**
 * Regras de contabilização activas da entidade com linhas em contas de gastos que não levam centro de custo (nem o do
 * evento, nem um fixo): o que lançam fica no razão sem centro de custo e não entra no consumo do centro (P1-2).
 */
export async function expenseRulesWithoutCostCenter(
  scope: TenantScope,
  legalEntityId: string
): Promise<ExpenseRuleWithoutCostCenter[]> {
  const rows = (
    await scope.trx.rawQuery(
      `select r.id, r.code, r.name, r.source, r.event, l.line_no, a.code as a_code, a.name as a_name, l.amount_key
         from posting_rules r
         join posting_rule_lines l on l.tenant_id = r.tenant_id and l.rule_id = r.id
         join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
        where r.tenant_id = ? and r.legal_entity_id = ? and r.status = 'ACTIVE'
          and (r.valid_to is null or r.valid_to >= current_date)
          and a.nature = 'EXPENSE' and not l.use_event_cost_center and l.cost_center_id is null
        order by r.source, r.event, r.code, l.line_no`,
      [scope.context.tenantId, legalEntityId]
    )
  ).rows as any[]
  const out = new Map<string, ExpenseRuleWithoutCostCenter>()
  for (const x of rows) {
    let rule = out.get(x.id)
    if (!rule)
      out.set(
        x.id,
        (rule = {
          ruleId: x.id,
          code: x.code,
          name: x.name,
          source: x.source,
          event: x.event,
          lines: [],
        })
      )
    rule.lines.push({
      lineNo: Number(x.line_no),
      accountCode: x.a_code,
      accountName: x.a_name,
      amountKey: x.amount_key,
    })
  }
  return [...out.values()]
}

/** Gastos de cada lançamento (moeda funcional, débito − crédito) por centro de custo; `null` = sem centro de custo. */
export async function entryExpenseSplit(scope: TenantScope, entryIds: string[]) {
  const out = new Map<string, { costCenterId: string | null; amount: string }[]>()
  if (!entryIds.length) return out
  const rows = (
    await scope.trx.rawQuery(
      `select l.entry_id, l.cost_center_id, round(sum(l.debit_functional - l.credit_functional), 2)::text as amount
         from journal_lines l join accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
        where l.tenant_id = ? and l.entry_id = any(?::uuid[]) and a.nature = 'EXPENSE'
        group by l.entry_id, l.cost_center_id`,
      [scope.context.tenantId, entryIds]
    )
  ).rows as any[]
  for (const x of rows)
    out.set(x.entry_id, [
      ...(out.get(x.entry_id) ?? []),
      { costCenterId: x.cost_center_id ?? null, amount: x.amount },
    ])
  return out
}
