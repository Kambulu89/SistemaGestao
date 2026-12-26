import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  as,
  cleanDatabase,
  createRole,
  memberWithRoles,
  type Session,
} from '#tests/support/fixtures'
import { ledger, ok } from '#tests/support/accounting'

/*
 * Execução do orçamento (11.9b): comprometido e realizado em trânsito das Compras, realizado do razão, relatório,
 * reconciliação Compras ↔ razão e exportação CSV — com os fluxos reais das Compras, do Inventário e da Contabilidade.
 */

const P = '/api/v1/procurement'
const A = '/api/v1/accounting'
const I = '/api/v1/inventory'
const ORG = '/api/v1/organization'
const BG = '/api/v1/finance/budgets'
const V = '/api/v1/finance/budget-versions'
const owner = () => db.connection('owner')
const code = (r: any) => r.body().error?.code
const today = () => new Date().toISOString().slice(0, 10)
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
let seq = 0
const key = () => `k-${Date.now()}-${++seq}`

async function member(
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

async function setup(client: any) {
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
  const budget = async (lines: { accountId: string; amount: string }[]) => {
    const b = ok(
      await api.post(BG, {
        legalEntityId: le.id,
        fiscalYearId: fy.id,
        code: 'ORC',
        name: 'Orçamento',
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

test.group('finanças | execução do orçamento (11.9b)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('serviço: requisição → ordem → factura em trânsito (falhada, rascunho) → razão; nota de crédito; estorno', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const b = await x.budget([
      { accountId: x.accounts.services.id, amount: '10000' },
      { accountId: x.accounts.consumption.id, amount: '5000' },
    ])
    const expect = async (t: Record<string, string>) => assert.deepInclude(await x.ccTotals(b), t)

    const req = await x.requisition(x.service.id, '1', '2000')
    await expect({
      budget: '15000.00',
      committed: '2000.00',
      inTransit: '0.00',
      actual: '0.00',
      available: '13000.00',
    })
    // A ordem tira à requisição o que encomenda: o comprometido não duplica.
    const po = await x.order([
      { requisitionLineId: req.lines[0].id, quantity: '1', unitPrice: '2000' },
    ])
    await expect({ committed: '2000.00', available: '13000.00' })
    await x.receive(po, '1')
    await expect({ committed: '2000.00', available: '13000.00' })

    // Factura validada sem regra de contabilização: evento FALHADO → em trânsito (o disponível não sobe).
    const inv = await x.invoice(po, 'FT-1', '1', '2000', '2000.00')
    await expect({ committed: '0.00', inTransit: '2000.00', actual: '0.00', available: '13000.00' })
    let rec = await x.reconciliation(b)
    let doc = rec.documents.find((d: any) => d.id === inv.id)
    assert.deepInclude(doc, {
      accountingStatus: 'FAILED',
      expensePart: '2000.00',
      stockPart: '0.00',
    })
    assert.include(doc.flags, 'IN_TRANSIT')

    // Regra sem lançamento automático: o evento fica em RASCUNHO e continua em trânsito.
    ok(await x.invoiceRule(false))
    const payable = ok(await x.api.get(`${P}/payables`), 200).find(
      (p: any) => p.invoice?.id === inv.id
    )
    ok(await x.api.post(`${P}/payables/${payable.id}/accounting/retry`, {}), 200)
    await expect({ committed: '0.00', inTransit: '2000.00', actual: '0.00', available: '13000.00' })
    rec = await x.reconciliation(b)
    assert.equal(rec.documents.find((d: any) => d.id === inv.id).accountingStatus, 'DRAFTED')

    // O rascunho é contabilizado na Contabilidade (por outra pessoa): sai do trânsito e entra no razão, uma só vez.
    const entryId = (await x.entryOf(inv.id))!
    let entry = ok(await x.api.get(`${A}/entries/${entryId}`), 200)
    entry = ok(
      await x.api.post(`${A}/entries/${entryId}/submit`, { expectedVersion: entry.version }),
      200
    )
    entry = ok(
      await x.approver.post(`${A}/entries/${entryId}/approve`, { expectedVersion: entry.version }),
      200
    )
    ok(
      await x.approver.post(`${A}/entries/${entryId}/post`, { expectedVersion: entry.version }),
      200
    )
    await expect({ committed: '0.00', inTransit: '0.00', actual: '2000.00', available: '13000.00' })
    rec = await x.reconciliation(b)
    doc = rec.documents.find((d: any) => d.id === inv.id)
    assert.deepInclude(doc, { accountingStatus: 'POSTED' })
    assert.deepEqual(doc.ledger, {
      withCostCenter: '2000.00',
      withoutCostCenter: '0.00',
      otherCostCenter: '0.00',
    })
    assert.deepEqual(doc.flags, [])
    const row = (await x.report(b)).accounts.find(
      (r: any) => r.account.code === '62' && r.costCenter?.code === 'CC1'
    )
    const m = x.periods.findIndex((p: any) => p.id === x.thisMonth.id)
    assert.equal(row.budget[m], '10000.00')
    assert.equal(row.actual[m], '2000.00')
    assert.deepEqual(row.totals, { budget: '10000.00', actual: '2000.00', variance: '8000.00' })

    // Nota de crédito de 500 (contabilizada): o realizado desce no razão.
    ok(await x.creditRule())
    let cn = ok(
      await x.api.post(`${P}/credit-notes`, {
        invoiceId: inv.id,
        creditNoteNumber: 'NC-1',
        reason: 'Desconto comercial',
        declaredTotal: '500.00',
        lines: [{ invoiceLineId: inv.lines[0].id, kind: 'PRICE', netAmount: '500' }],
      })
    )
    cn = ok(
      await x.api.post(`${P}/credit-notes/${cn.id}/validate`, { expectedVersion: cn.version }),
      200
    )
    await expect({ inTransit: '0.00', actual: '1500.00', available: '13500.00' })
    rec = await x.reconciliation(b)
    assert.deepInclude(
      rec.documents.find((d: any) => d.id === cn.id),
      {
        type: 'CREDIT_NOTE',
        expensePart: '-500.00',
        accountingStatus: 'POSTED',
      }
    )

    // Estorno do lançamento da factura: o razão perde os 2 000, a factura volta ao trânsito — disponível igual.
    ok(await x.approver.post(`${A}/entries/${entryId}/reverse`, { date: today() }))
    await expect({ inTransit: '2000.00', actual: '-500.00', available: '13500.00' })
    rec = await x.reconciliation(b)
    doc = rec.documents.find((d: any) => d.id === inv.id)
    assert.equal(doc.accountingStatus, 'REVERSED')
    assert.includeMembers(doc.flags, ['IN_TRANSIT', 'REVERSED'])
    // A regra da factura leva o centro de custo do evento: não aparece nos alertas P1-2.
    assert.notInclude(
      rec.rulesWithoutCostCenter.map((r: any) => r.event),
      'INVOICE'
    )
    // Os compromissos novos guardam a data do documento.
    const undated = (
      await owner().rawQuery(
        `select count(*)::int as n from procurement_commitments where document_date is null`
      )
    ).rows[0].n
    assert.equal(undated, 0)
  })

  test('bem em stock (D1a): comprometido até à factura, que salda as recepções; consumo quando sai para o centro de custo', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    ok(await x.invoiceRule())
    const b = await x.budget([{ accountId: x.accounts.consumption.id, amount: '5000' }])
    const expect = async (t: Record<string, string>) => assert.deepInclude(await x.ccTotals(b), t)

    const req = await x.requisition(x.pump.id, '4', '1000')
    await expect({ committed: '4000.00', available: '1000.00' })
    const po = await x.order([
      { requisitionLineId: req.lines[0].id, quantity: '4', unitPrice: '1000' },
    ])
    await expect({ committed: '4000.00', available: '1000.00' })
    // A recepção põe em stock (stock contra recepções por facturar): não é gasto; continua comprometido.
    await x.receive(po, '4')
    await expect({ committed: '4000.00', inTransit: '0.00', actual: '0.00', available: '1000.00' })
    // A factura salda as recepções: nem gasto nem trânsito; o stock só conta quando sair.
    const inv = await x.invoice(po, 'FT-2', '4', '1000', '4000.00')
    await expect({ committed: '0.00', inTransit: '0.00', actual: '0.00', available: '5000.00' })
    let rec = await x.reconciliation(b)
    assert.deepInclude(
      rec.documents.find((d: any) => d.id === inv.id),
      {
        accountingStatus: 'POSTED',
        expensePart: '0.00',
        stockPart: '4000.00',
      }
    )
    assert.deepInclude(rec.stock[0], { purchased: '4000.00', issuedToCostCenter: '0.00' })

    // Saída do armazém para o centro de custo (requisição interna): consumo de 3 000 no razão com o centro.
    let rq = ok(
      await x.api.post(`${I}/requisitions`, {
        warehouseId: x.wh.id,
        departmentId: x.dept.id,
        costCenterId: x.cc.id,
        purpose: 'Substituição das bombas',
        lines: [{ productId: x.pump.id, quantity: '3' }],
      })
    )
    rq = ok(
      await x.api.post(`${I}/requisitions/${rq.id}/submit`, { expectedVersion: rq.version }),
      200
    )
    rq = ok(
      await x.approver.post(`${I}/requisitions/${rq.id}/approve`, { expectedVersion: rq.version }),
      200
    )
    rq = ok(
      await x.api.post(`${I}/requisitions/${rq.id}/pick`, {
        expectedVersion: rq.version,
        lines: [{ lineId: rq.lines[0].id, pickedQuantity: '3' }],
      }),
      200
    )
    ok(
      await x.api.post(`${I}/requisitions/${rq.id}/issue`, {
        expectedVersion: rq.version,
        idempotencyKey: key(),
        lines: [{ lineId: rq.lines[0].id, quantity: '3' }],
      }),
      200
    )
    await expect({ committed: '0.00', inTransit: '0.00', actual: '3000.00', available: '2000.00' })
    rec = await x.reconciliation(b)
    assert.deepInclude(rec.stock[0], { purchased: '4000.00', issuedToCostCenter: '3000.00' })
    const row = (await x.report(b)).accounts.find(
      (r: any) => r.account.code === '61' && r.costCenter?.code === 'CC1'
    )
    assert.deepEqual(row.totals, { budget: '5000.00', actual: '3000.00', variance: '2000.00' })
  })

  test('moeda estrangeira, abertura e apuramento ignorados, linhas antigas sem data e alerta P1-2', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    ok(await x.invoiceRule())
    const b = await x.budget([{ accountId: x.accounts.services.id, amount: '20000' }])
    // Ordem e factura em USD a 912,3456: o comprometido e o realizado entram na moeda funcional, ao cêntimo.
    ok(
      await x.api.post('/api/v1/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'AOA',
        rate: '912.3456',
        validOn: day(-1),
      })
    )
    const po = await x.order([{ productId: x.service.id, quantity: '1', unitPrice: '10.55' }], {
      currency: 'USD',
    })
    assert.equal((await x.ccTotals(b)).committed, '9625.25') // 10,55 × 912,3456 = 9 625,24608
    await x.receive(po, '1')
    await x.invoice(po, 'FT-USD', '1', '10.55', '10.55')
    assert.deepInclude(await x.ccTotals(b), {
      committed: '0.00',
      inTransit: '0.00',
      actual: '9625.25',
      available: '10374.75',
    })

    // Lançamentos nos períodos de abertura e de encerramento (apuramento) não contam no realizado.
    const fy = (
      await owner().rawQuery(
        `select p.id, p.kind, p.start_date::text as d from fiscal_periods p where p.fiscal_year_id = ? and p.kind <> 'NORMAL'`,
        [x.fy.id]
      )
    ).rows as any[]
    let n = 100
    for (const p of fy) {
      const e = (
        await owner().rawQuery(
          `insert into journal_entries (tenant_id, legal_entity_id, chart_id, fiscal_year_id, period_id, journal_id,
              entry_date, description, currency, source, status)
           values (?, ?, ?, ?, ?, ?, ?, 'Fora dos períodos normais', 'AOA', ?, 'DRAFT') returning id`,
          [
            x.s.tenantId,
            x.le.id,
            x.chart.id,
            x.fy.id,
            p.id,
            x.journal.id,
            p.d,
            p.kind === 'CLOSING' ? 'YEAR_CLOSE' : 'OPENING_BALANCE',
          ]
        )
      ).rows[0].id
      await owner().rawQuery(
        `insert into journal_lines (tenant_id, entry_id, line_no, account_id, cost_center_id, debit, credit,
            debit_functional, credit_functional)
         values (?, ?, 1, ?, ?, 0, 9625.25, 0, 9625.25), (?, ?, 2, ?, null, 9625.25, 0, 9625.25, 0)`,
        [x.s.tenantId, e, x.accounts.services.id, x.cc.id, x.s.tenantId, e, x.cash.id]
      )
      await owner().rawQuery(
        `update journal_entries set status = 'POSTED', number = ?, total_debit = 9625.25, total_credit = 9625.25
          where id = ?`,
        [`X/${n++}`, e]
      )
    }
    assert.equal((await x.ccTotals(b)).actual, '9625.25')

    // Linha antiga do livro (anterior ao 11.9b, sem data): conta em 1 de Janeiro do seu ano.
    const year = Number(x.fy.startDate?.slice(0, 4) ?? new Date().getFullYear())
    await owner().rawQuery(
      `alter table procurement_commitments drop constraint procurement_commitments_document_date_check`
    )
    try {
      await owner().rawQuery(
        `insert into procurement_commitments (tenant_id, legal_entity_id, cost_center_id, fiscal_year, kind, source_type,
            source_id, amount) values (?, ?, ?, ?, 'COMMITMENT', 'ORDER', gen_random_uuid(), 100)`,
        [x.s.tenantId, x.le.id, x.cc.id, year]
      )
    } finally {
      await owner().rawQuery(
        `alter table procurement_commitments add constraint procurement_commitments_document_date_check
           check (document_date is not null) not valid`
      )
    }
    const r = await x.report(b)
    const c = r.costCenters.find((y: any) => y.costCenter.code === 'CC1')
    assert.equal(c.committed[0], '100.00')
    assert.equal(c.totals.committed, '100.00')
    // As linhas novas continuam obrigadas a ter data.
    await assert.rejects(() =>
      owner().rawQuery(
        `insert into procurement_commitments (tenant_id, legal_entity_id, cost_center_id, fiscal_year, kind, source_type,
            source_id, amount) values (?, ?, ?, ?, 'COMMITMENT', 'ORDER', gen_random_uuid(), 1)`,
        [x.s.tenantId, x.le.id, x.cc.id, year]
      )
    )

    // Regra de gastos sem centro de custo: aparece nos alertas.
    ok(
      await x.rule('INVENTORY', 'ADJUSTMENT_LOSS', [
        { side: 'DEBIT', accountId: x.accounts.variance.id, amountKey: 'value' },
        { side: 'CREDIT', accountId: x.accounts.stockAcc.id, amountKey: 'cls_mercadorias' },
      ])
    )
    const rec = await x.reconciliation(b)
    const alert = rec.rulesWithoutCostCenter.find((a: any) => a.event === 'ADJUSTMENT_LOSS')
    assert.equal(alert.lines[0].accountCode, '68')
  })

  test('exportação CSV autorizada e auditada, sem fórmulas e com negativos; âmbito por entidade e permissões', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const b = await x.budget([{ accountId: x.accounts.services.id, amount: '1000' }])
    // Centro de custo com nome malicioso e realizado negativo (estorno de gasto) para o CSV.
    ok(
      await x.api.post(`${ORG}/cost-centers`, {
        code: 'CC2',
        name: '=HYPERLINK("http://x")',
        legalEntityId: x.le.id,
      })
    )
    const cc2 = (await owner().rawQuery(`select id from cost_centers where code = 'CC2'`)).rows[0]
      .id
    const reviewer = x.approver
    let e = ok(
      await x.api.post(`${A}/entries`, {
        legalEntityId: x.le.id,
        journalId: x.journal.id,
        entryDate: today(),
        description: 'Correcção',
        lines: [
          { accountId: x.cash.id, debit: '250' },
          { accountId: x.accounts.services.id, credit: '250', costCenterId: cc2 },
        ],
      })
    )
    e = ok(await x.api.post(`${A}/entries/${e.id}/submit`, { expectedVersion: e.version }), 200)
    e = ok(await reviewer.post(`${A}/entries/${e.id}/approve`, { expectedVersion: e.version }), 200)
    ok(await reviewer.post(`${A}/entries/${e.id}/post`, { expectedVersion: e.version }), 200)

    const res = await x.reader.get(`${BG}/${b.id}/report/export`)
    res.assertStatus(200)
    assert.include(res.header('content-type'), 'text/csv')
    assert.include(res.header('content-disposition'), 'orcamento-ORC-v1.csv')
    const csv = (res.text() || res.body().toString()).replace(/^\uFEFF/, '')
    const lines: string[] = csv.trim().split(/\r\n/)
    assert.equal(
      lines[0],
      'Secção;Conta;Nome da conta;Centro de custo;Nome do centro de custo;Período;Orçado;Comprometido;Em trânsito;Realizado;Disponível;Desvio'
    )
    // O nome que começa por "=" sai neutralizado (apóstrofo) e entre aspas; o negativo sai como número.
    const malicious = lines.filter((l) => l.includes('HYPERLINK'))
    assert.isAbove(malicious.length, 0)
    for (const l of malicious) {
      assert.include(l, `;"'=HYPERLINK(""http://x"")";`)
      assert.notMatch(l, /;=HYPERLINK/)
    }
    assert.isTrue(malicious.some((l) => l.includes(';-250,00;')))
    const audited = (
      await owner().rawQuery(
        `select count(*)::int as n from audit_events where action = 'finance_budget.report_exported' and entity_id = ?`,
        [b.id]
      )
    ).rows[0].n
    assert.equal(audited, 1)

    // Outra entidade: sem acesso ao relatório, à reconciliação nem à exportação (404, como se não existisse).
    const le2 = ok(
      await x.api.post(`${ORG}/legal-entities`, {
        code: 'LE2',
        legalName: 'Entidade Dois, Lda.',
        taxId: '5000000002',
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
    const onlyB = await member(client, x.s, 'orc_b', ['finance.budgets.read'], {
      scopeType: 'LEGAL_ENTITY',
      scopeId: le2.id,
    })
    for (const url of [
      `${BG}/${b.id}/report`,
      `${BG}/${b.id}/reconciliation`,
      `${BG}/${b.id}/report/export`,
    ])
      (await onlyB.get(url)).assertStatus(404)
    // Sem nenhuma permissão de orçamentos: recusado.
    const none = await member(client, x.s, 'nada', ['accounting.read'])
    for (const url of [`${BG}/${b.id}/report`, `${BG}/${b.id}/report/export`])
      assert.include([403, 404], (await none.get(url)).status())
    // Versão de outro orçamento ou inválida: 404 / 422.
    assert.equal((await x.reader.get(`${BG}/${b.id}/report?versionId=${le2.id}`)).status(), 404)
    assert.equal(code(await x.reader.get(`${BG}/${b.id}/report?versionId=x`)), 'VALIDATION_ERROR')
    assert.equal(
      (
        await owner().rawQuery(
          `select count(*)::int as n from audit_events where action = 'finance_budget.report_exported'`
        )
      ).rows[0].n,
      1
    )
  })
})
