import db from '@adonisjs/lucid/services/db'
import { as, createRole, memberWithRoles, type Session } from '#tests/support/fixtures'
import { ledger, ok } from '#tests/support/accounting'

/*
 * Empresa de teste para o orçamento (11.9b/11.9c): livro com contas de stock, recepções por facturar, fornecedores,
 * consumos, serviços e diferenças de preço; regras do Inventário (recepção e saída para o centro de custo) e das
 * Compras (factura e nota de crédito com o centro de custo do evento); Compras e Inventário prontos a usar; quem
 * aprova (compras, requisições internas, orçamento e contabilidade) e um leitor do orçamento só da entidade.
 */

export const P = '/api/v1/procurement'
export const A = '/api/v1/accounting'
export const I = '/api/v1/inventory'
export const ORG = '/api/v1/organization'
export const BG = '/api/v1/finance/budgets'
export const V = '/api/v1/finance/budget-versions'
export const owner = () => db.connection('owner')
export const code = (r: any) => r.body().error?.code
export const today = () => new Date().toISOString().slice(0, 10)
export const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
let seq = 0
export const key = () => `k-${Date.now()}-${++seq}`

export async function member(
  client: any,
  admin: Session,
  roleCode: string,
  permissions: string[],
  scope: { scopeType: string; scopeId?: string } = { scopeType: 'TENANT' }
) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  ok(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      ...scope,
    }),
    200
  )
  return as(client, m.session)
}

export async function setup(client: any) {
  const L = await ledger(client)
  const { api, le } = L
  // Exercício do ano corrente (o livro de teste cria 2026).
  const year = new Date().getFullYear()
  const fy =
    year === 2026
      ? L.year
      : ok(
          await api.post(`${A}/fiscal-years`, {
            legalEntityId: le.id,
            code: String(year),
            startDate: `${year}-01-01`,
            endDate: `${year}-12-31`,
          })
        )
  const acc = async (c: string, nature: string, parentId: string | null, postable = false) =>
    ok(
      await api.post(`${A}/accounts`, {
        chartId: L.chart.id,
        code: c,
        name: `Conta ${c}`,
        level: parentId ? 'ACCOUNT' : 'CLASS',
        nature,
        parentId,
        ...(postable ? { postable: true } : {}),
      })
    )
  const c3 = await acc('3', 'ASSET', null)
  const stockAcc = await acc('32', 'ASSET', c3.id, true)
  const vat = await acc('34', 'ASSET', c3.id, true)
  const c2 = await acc('2', 'LIABILITY', null)
  const grir = await acc('22', 'LIABILITY', c2.id, true)
  const suppliers = await acc('23', 'LIABILITY', c2.id, true)
  const c6 = await acc('6', 'EXPENSE', null)
  const consumption = await acc('61', 'EXPENSE', c6.id, true)
  const services = await acc('62', 'EXPENSE', c6.id, true)
  const variance = await acc('68', 'EXPENSE', c6.id, true)
  const rule = (source: string, event: string, lines: any[], autoPost = true) =>
    api.post(`${A}/posting-rules`, {
      legalEntityId: le.id,
      code: `${source}_${event}`.slice(0, 20),
      name: `${source} ${event}`,
      source,
      event,
      journalId: L.journal.id,
      autoPost,
      validFrom: '2026-01-01',
      lines,
    })
  const invoiceRule = (autoPost = true) =>
    rule(
      'PROCUREMENT',
      'INVOICE',
      [
        { side: 'DEBIT', accountId: grir.id, amountKey: 'goodsReceived' },
        {
          side: 'DEBIT',
          accountId: variance.id,
          amountKey: 'priceVarianceUp',
          useEventCostCenter: true,
        },
        { side: 'DEBIT', accountId: services.id, amountKey: 'services', useEventCostCenter: true },
        { side: 'DEBIT', accountId: vat.id, amountKey: 'tax' },
        { side: 'CREDIT', accountId: suppliers.id, amountKey: 'payable' },
        {
          side: 'CREDIT',
          accountId: variance.id,
          amountKey: 'priceVarianceDown',
          useEventCostCenter: true,
        },
      ],
      autoPost
    )
  const creditRule = () =>
    rule('PROCUREMENT', 'CREDIT_NOTE', [
      { side: 'DEBIT', accountId: suppliers.id, amountKey: 'payable' },
      {
        side: 'DEBIT',
        accountId: variance.id,
        amountKey: 'priceVarianceDown',
        useEventCostCenter: true,
      },
      { side: 'CREDIT', accountId: grir.id, amountKey: 'goodsReceived' },
      {
        side: 'CREDIT',
        accountId: variance.id,
        amountKey: 'priceVarianceUp',
        useEventCostCenter: true,
      },
      { side: 'CREDIT', accountId: services.id, amountKey: 'services', useEventCostCenter: true },
      { side: 'CREDIT', accountId: vat.id, amountKey: 'tax' },
    ])
  ok(
    await rule('INVENTORY', 'RECEIPT_PURCHASE', [
      { side: 'DEBIT', accountId: stockAcc.id, amountKey: 'cls_mercadorias' },
      { side: 'CREDIT', accountId: grir.id, amountKey: 'value' },
    ])
  )
  // Saída do armazém para o centro de custo da requisição interna: consumo com o centro de custo (D1a).
  ok(
    await rule('INVENTORY', 'ISSUE_CONSUMPTION', [
      { side: 'DEBIT', accountId: consumption.id, amountKey: 'value', useEventCostCenter: true },
      { side: 'CREDIT', accountId: stockAcc.id, amountKey: 'cls_mercadorias' },
    ])
  )
  const dept = ok(
    await api.post(`${ORG}/departments`, {
      code: 'MANUT',
      name: 'Manutenção',
      legalEntityId: le.id,
    })
  )
  const cc = ok(
    await api.post(`${ORG}/cost-centers`, { code: 'CC1', name: 'Oficina', legalEntityId: le.id })
  )
  const un = ok(
    await api.post(`${I}/settings/uoms`, { code: 'UN', name: 'Unidade', category: 'UNIT' })
  )
  const cat = ok(
    await api.post(`${I}/settings/categories`, {
      code: 'MERC',
      name: 'Mercadorias',
      accountingClass: 'MERCADORIAS',
    })
  )
  const pump = ok(
    await api.post(`${I}/products`, {
      sku: 'BOMBA',
      name: 'Bomba de água',
      productType: 'STOCKABLE',
      baseUomId: un.id,
      categoryId: cat.id,
    })
  )
  const service = ok(
    await api.post(`${I}/products`, {
      sku: 'REPAR',
      name: 'Reparação',
      productType: 'SERVICE',
      baseUomId: un.id,
    })
  )
  const wh = ok(
    await api.post(`${I}/warehouses`, {
      code: 'ARM-A',
      name: 'Armazém A',
      legalEntityId: le.id,
      warehouseType: 'MAIN',
    })
  )
  const approver = await member(client, L.s, 'aprova', [
    'procurement.suppliers.approve',
    'procurement.requisitions.approve',
    'procurement.orders.approve',
    'inventory.requisitions.approve',
    'finance.budgets.read',
    'finance.budgets.approve',
    'accounting.read',
    'accounting.approve',
    'accounting.post',
    'accounting.reverse',
  ])
  let sup = ok(
    await api.post(`${P}/suppliers`, {
      supplierType: 'GOODS',
      currency: 'AOA',
      paymentTermsDays: 30,
      partner: {
        code: 'FORN-1',
        name: 'Fornecedor 1',
        partnerType: 'ORGANIZATION',
        taxId: '5417000061',
        countryCode: 'AO',
      },
    })
  )
  sup = ok(
    await api.post(`${P}/suppliers/${sup.id}/submit`, { expectedVersion: sup.version, items: [] }),
    200
  )
  sup = ok(
    await approver.post(`${P}/suppliers/${sup.id}/approve`, { expectedVersion: sup.version }),
    200
  )
  for (const [t, c] of [
    ['PURCHASE_REQUISITION', 'RC'],
    ['PURCHASE_ORDER', 'OC'],
    ['PURCHASE_RECEIPT', 'RE'],
    ['PURCHASE_INVOICE', 'FF'],
    ['PURCHASE_CREDIT_NOTE', 'NC'],
    ['PURCHASE_RETURN', 'DV'],
    ['STOCK_REQUISITION', 'RQ'],
  ])
    ok(
      await api.post('/api/v1/document-series', {
        legalEntityId: le.id,
        documentType: t,
        code: c,
        prefix: `${c}-`,
      })
    )
  ok(
    await api.post(`${P}/approval-levels`, {
      code: 'CHEFIA',
      name: 'Chefia',
      sequence: 1,
      minAmount: '0',
    })
  )
  ok(await api.put(`${P}/tolerances`, { pricePct: '5' }), 200)
  const reader = await member(client, L.s, 'orc_le', ['finance.budgets.read'], {
    scopeType: 'LEGAL_ENTITY',
    scopeId: le.id,
  })
  const opts = ok(await api.get(`${BG}/options?legalEntityId=${le.id}`), 200)[0]
  const periods = opts.fiscalYears.find((y: any) => y.id === fy.id).periods
  const thisMonth = periods.find((p: any) => p.startDate <= today() && today() <= p.endDate)

  /** Orçamento activo com as linhas dadas (o administrador prepara, quem aprova aprova e activa). */
  const budget = async (
    lines: { accountId: string; amount: string }[],
    control: 'BLOCK' | 'WARN' = 'BLOCK'
  ) => {
    const b = ok(
      await api.post(BG, {
        legalEntityId: le.id,
        fiscalYearId: fy.id,
        code: 'ORC',
        name: 'Orçamento',
        control,
      })
    )
    let v = b.versions[0]
    v = ok(
      await api.put(`${V}/${v.id}/lines`, {
        expectedVersion: v.version,
        lines: lines.map((l) => ({ ...l, costCenterId: cc.id, periodId: thisMonth.id })),
      }),
      200
    )
    v = ok(await api.post(`${V}/${v.id}/submit`, { expectedVersion: v.version }), 200)
    v = ok(await approver.post(`${V}/${v.id}/approve`, { expectedVersion: v.version }), 200)
    ok(await approver.post(`${V}/${v.id}/activate`, { expectedVersion: v.version }), 200)
    return b
  }
  const requisition = async (productId: string, quantity: string, price: string) => {
    let req = ok(
      await api.post(`${P}/requisitions`, {
        departmentId: dept.id,
        costCenterId: cc.id,
        neededBy: day(20),
        purpose: 'Manutenção da estação de bombagem',
        lines: [{ productId, quantity, estimatedUnitPrice: price }],
      })
    )
    req = ok(
      await api.post(`${P}/requisitions/${req.id}/submit`, { expectedVersion: req.version }),
      200
    )
    return ok(
      await approver.post(`${P}/requisitions/${req.id}/approve`, { expectedVersion: req.version }),
      200
    )
  }
  const order = async (lines: any[], extra: Record<string, unknown> = {}) => {
    let po = ok(
      await api.post(`${P}/orders`, {
        legalEntityId: le.id,
        supplierId: sup.id,
        warehouseId: wh.id,
        costCenterId: cc.id,
        lines,
        ...extra,
      })
    )
    po = ok(await api.post(`${P}/orders/${po.id}/submit`, { expectedVersion: po.version }), 200)
    po = ok(
      await approver.post(`${P}/orders/${po.id}/approve`, { expectedVersion: po.version }),
      200
    )
    return ok(await api.post(`${P}/orders/${po.id}/issue`, { expectedVersion: po.version }), 200)
  }
  const receive = async (po: any, quantity: string) => {
    const rc = ok(
      await api.post(`${P}/receipts`, {
        orderId: po.id,
        lines: [{ orderLineId: po.lines[0].id, quantity }],
      })
    )
    return ok(
      await api.post(`${P}/receipts/${rc.id}/confirm`, { expectedVersion: rc.version }),
      200
    )
  }
  const invoice = async (
    po: any,
    number: string,
    quantity: string,
    unitPrice: string,
    total: string
  ) => {
    const inv = ok(
      await api.post(`${P}/invoices`, {
        orderId: po.id,
        invoiceNumber: number,
        invoiceDate: today(),
        declaredTotal: total,
        lines: [{ orderLineId: po.lines[0].id, quantity, unitPrice }],
      })
    )
    return ok(
      await api.post(`${P}/invoices/${inv.id}/validate`, { expectedVersion: inv.version }),
      200
    )
  }
  const report = async (b: any, who = reader) => ok(await who.get(`${BG}/${b.id}/report`), 200)
  const ccTotals = async (b: any) =>
    (await report(b)).costCenters.find((c: any) => c.costCenter.code === 'CC1')?.totals
  const reconciliation = async (b: any) => ok(await reader.get(`${BG}/${b.id}/reconciliation`), 200)
  const entryOf = async (documentId: string) =>
    (
      await owner().rawQuery(
        `select pe.entry_id from procurement_accounting_events e join posting_events pe on pe.id = e.posting_event_id
          where e.document_id = ?`,
        [documentId]
      )
    ).rows[0]?.entry_id as string | undefined
  return {
    ...L,
    fy,
    accounts: { stockAcc, grir, suppliers, consumption, services, variance },
    invoiceRule,
    creditRule,
    rule,
    dept,
    cc,
    pump,
    service,
    wh,
    sup,
    approver,
    reader,
    periods,
    thisMonth,
    budget,
    requisition,
    order,
    receive,
    invoice,
    report,
    ccTotals,
    reconciliation,
    entryOf,
  }
}
