import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { runInTenant } from '#modules/tenancy/index'
import { receivePurchase } from '#modules/inventory/index'
import {
  cleanDatabase,
  createRole,
  memberWithRoles,
  as,
  type Session,
} from '#tests/support/fixtures'
import { ledger, ok } from '#tests/support/accounting'

const S = '/api/v1/sales'
const A = '/api/v1/accounting'
const I = `${S}/integration`
const owner = () => db.connection('owner')
const code = (r: any) => r.body().error?.code
const res = (r: any, status = 200) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
// Datas dentro do exercício de 2026 aberto pelo `ledger` (nunca futuras).
const D1 = '2026-06-10'
const D2 = '2026-06-20'
const SOURCE = 'Fonte de teste — não é diploma real'

async function member(client: any, admin: Session, roleCode: string, permissions: string[]) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  res(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      scopeType: 'TENANT',
    })
  )
  return as(client, m.session)
}

async function setup(client: any) {
  const L = await ledger(client)
  const { api, le } = L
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
  const receivables = await acc('31', 'ASSET', c3.id, true)
  const stockAcc = await acc('32', 'ASSET', c3.id, true)
  const c2 = await acc('2', 'LIABILITY', null)
  const vat = await acc('24', 'LIABILITY', c2.id, true)
  const advances = await acc('25', 'LIABILITY', c2.id, true)
  const grir = await acc('22', 'LIABILITY', c2.id, true)
  const services = await acc('72', 'REVENUE', L.c7.id, true)
  const c6 = await acc('6', 'EXPENSE', null)
  const cogs = await acc('61', 'EXPENSE', c6.id, true)
  const fxLoss = await acc('69', 'EXPENSE', c6.id, true)
  const fxGain = await acc('79', 'REVENUE', L.c7.id, true)
  const rule = (source: string, event: string, lines: any[]) =>
    api.post(`${A}/posting-rules`, {
      legalEntityId: le.id,
      code: `${source}_${event}`.slice(0, 20),
      name: `${source} ${event}`,
      source,
      event,
      journalId: L.journal.id,
      autoPost: true,
      validFrom: '2026-01-01',
      lines,
    })
  const docLines = (dr: 'DEBIT' | 'CREDIT') => {
    const cr = dr === 'DEBIT' ? 'CREDIT' : 'DEBIT'
    return [
      { side: dr, accountId: receivables.id, amountKey: 'receivable' },
      { side: cr, accountId: L.sales.id, amountKey: 'revenue_goods' },
      { side: cr, accountId: services.id, amountKey: 'revenue_services' },
      { side: cr, accountId: vat.id, amountKey: 'tax_t10' },
    ]
  }
  const rules = {
    invoice: () => rule('SALES', 'INVOICE', docLines('DEBIT')),
    others: async () => {
      ok(await rule('SALES', 'CREDIT_NOTE', docLines('CREDIT')))
      ok(
        await rule('SALES', 'RECEIPT', [
          { side: 'DEBIT', accountId: L.cash.id, amountKey: 'received' },
          { side: 'CREDIT', accountId: receivables.id, amountKey: 'receivable' },
          { side: 'CREDIT', accountId: advances.id, amountKey: 'advance' },
          { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
          { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        ])
      )
      ok(
        await rule('SALES', 'ADVANCE', [
          { side: 'DEBIT', accountId: advances.id, amountKey: 'advance' },
          { side: 'CREDIT', accountId: receivables.id, amountKey: 'receivable' },
          { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
          { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        ])
      )
      ok(
        await rule('SALES', 'REFUND', [
          { side: 'DEBIT', accountId: receivables.id, amountKey: 'receivable' },
          { side: 'CREDIT', accountId: L.cash.id, amountKey: 'paid' },
          { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
          { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        ])
      )
      // Inventário: a expedição de venda lança o custo (nunca as vendas).
      ok(
        await rule('INVENTORY', 'ISSUE_SALE', [
          { side: 'DEBIT', accountId: cogs.id, amountKey: 'value' },
          { side: 'CREDIT', accountId: stockAcc.id, amountKey: 'value' },
        ])
      )
      ok(
        await rule('INVENTORY', 'RECEIPT_PURCHASE', [
          { side: 'DEBIT', accountId: stockAcc.id, amountKey: 'value' },
          { side: 'CREDIT', accountId: grir.id, amountKey: 'value' },
        ])
      )
    },
  }
  const viewer = await member(client, L.s, 'leitor_int', ['sales.integration.read'])
  const fiscal = await member(client, L.s, 'fiscal_conf', [
    'sales.fiscal.confirm',
    'sales.receipts.confirm',
    'sales.notes.issue',
  ])
  const uom = ok(
    await api.post('/api/v1/inventory/settings/uoms', {
      code: 'UN',
      name: 'Unidade',
      category: 'UNIT',
    })
  )
  const sv = ok(
    await api.post('/api/v1/inventory/products', {
      sku: 'INST',
      name: 'Instalação',
      productType: 'SERVICE',
      baseUomId: uom.id,
      currency: 'AOA',
      salePrice: '1000',
    })
  )
  const pump = ok(
    await api.post('/api/v1/inventory/products', {
      sku: 'BOMBA',
      name: 'Bomba',
      productType: 'STOCKABLE',
      baseUomId: uom.id,
      currency: 'AOA',
      salePrice: '100',
    })
  )
  const wh = ok(
    await api.post('/api/v1/inventory/warehouses', {
      code: 'ARM',
      name: 'Armazém',
      legalEntityId: le.id,
      warehouseType: 'MAIN',
    })
  )
  const c1 = ok(
    await api.post(`${S}/customers`, {
      currency: 'AOA',
      paymentTermsDays: 30,
      partner: {
        code: 'CLI-1',
        name: 'Cliente Um',
        partnerType: 'ORGANIZATION',
        taxId: '5417000071',
        countryCode: 'AO',
      },
    })
  )
  let t10 = ok(
    await api.post(`${S}/fiscal/tax-codes`, {
      countryCode: 'AO',
      code: 'T10',
      name: 'Imposto de teste',
      kind: 'TAX',
      taxType: 'VAT',
    })
  )
  t10 = ok(
    await api.post(`${S}/fiscal/tax-codes/${t10.id}/rates`, {
      rate: '10',
      validFrom: '2026-01-01',
      legalSource: SOURCE,
    })
  )
  res(
    await fiscal.post(`${S}/fiscal/tax-rates/${t10.rates[0].id}/confirm`, {
      expectedVersion: t10.rates[0].version,
    })
  )
  for (const [kind, c] of [
    ['INVOICE', 'FT'],
    ['RECEIPT', 'RC'],
    ['CREDIT_NOTE', 'NC'],
  ]) {
    const x = ok(
      await api.post(`${S}/fiscal/series`, {
        legalEntityId: le.id,
        documentKind: kind,
        fiscalCode: c,
        code: c,
        fiscalYear: 2026,
        prefix: `${c} A/`,
      })
    )
    res(await api.post(`${S}/fiscal/series/${x.id}/activate`, { expectedVersion: x.version }))
  }
  ok(
    await api.post('/api/v1/document-series', {
      legalEntityId: le.id,
      documentType: 'SALES_ORDER',
      code: 'EV',
      prefix: 'EV-',
    })
  )
  const invoice = async (date: string, qty: string) => {
    const i = ok(
      await api.post(`${S}/invoices`, {
        legalEntityId: le.id,
        customerId: c1.id,
        invoiceDate: date,
        lines: [{ productId: sv.id, quantity: qty, taxCodeIds: [t10.id] }],
      })
    )
    return res(await api.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }))
  }
  const events = async (documentId: string) => res(await viewer.get(`${I}/document/${documentId}`))
  const balance = async (accountId: string) => {
    const r = await owner().rawQuery(
      `select coalesce(sum(l.debit), 0) - coalesce(sum(l.credit), 0) as b from journal_lines l
         join journal_entries e on e.tenant_id = l.tenant_id and e.id = l.entry_id
        where l.account_id = ? and e.status = 'POSTED'`,
      [accountId]
    )
    return Number(r.rows[0].b).toFixed(2)
  }
  return {
    ...L,
    receivables,
    vat,
    advances,
    cogs,
    rules,
    viewer,
    fiscal,
    sv,
    pump,
    wh,
    c1,
    t10,
    invoice,
    events,
    balance,
  }
}

test.group('Vendas | integração contabilística ponta a ponta (10.12)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('factura, recibo, adiantamento, nota de crédito e reembolso: um lançamento cada, falhas repetíveis', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    // Sem regra: a factura é emitida na mesma e o evento fica falhado (não bloqueia o documento).
    const a = await o.invoice(D1, '1') // 1 000 + 10 % = 1 100
    assert.equal(a.status, 'ISSUED')
    let ev = await o.events(a.id)
    assert.deepEqual([ev.length, ev[0].event, ev[0].status], [1, 'INVOICE', 'FAILED'])
    assert.isNotNull(ev[0].error)
    // Quem só consulta não repete.
    assert.equal(
      (
        await o.viewer.post(`${I}/events/${ev[0].id}/retry`, { expectedVersion: ev[0].version })
      ).status(),
      403
    )
    ok(await o.rules.invoice())
    await o.rules.others()
    const retried = res(
      await o.api.post(`${I}/events/${ev[0].id}/retry`, { expectedVersion: ev[0].version })
    )
    assert.deepEqual(
      [
        retried.status,
        retried.total,
        retried.amounts.receivable,
        retried.amounts.revenue_services,
        retried.amounts.tax_t10,
      ],
      ['POSTED', '1100.00', '1100.00', '1000.00', '100.00']
    )
    assert.isNotNull(retried.entry.number)
    // Repetir um contabilizado é recusado; nunca há dois lançamentos.
    assert.equal(
      code(
        await o.api.post(`${I}/events/${retried.id}/retry`, { expectedVersion: retried.version })
      ),
      'INVALID_STATE'
    )

    // Recibo de 1 500: 1 100 saldam a factura, 400 ficam como adiantamento.
    let rc = res(
      await o.api.post(`${S}/receipts`, {
        requestKey: 'rec-000001',
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        amount: '1500',
        method: 'CASH',
        receivedDate: D1,
        allocations: [{ invoiceId: a.id, amount: '1100' }],
      }),
      201
    )
    rc = res(await o.fiscal.post(`${S}/receipts/${rc.id}/confirm`, { expectedVersion: rc.version }))
    ev = await o.events(rc.id)
    assert.deepEqual(
      [
        ev[0].event,
        ev[0].status,
        ev[0].amounts.received,
        ev[0].amounts.received_cash,
        ev[0].amounts.receivable,
        ev[0].amounts.advance,
        ev[0].amounts.fx_gain,
      ],
      ['RECEIPT', 'POSTED', '1500.00', '1500.00', '1100.00', '400.00', '0.00']
    )
    // Segunda factura (550) paga com o adiantamento.
    const b = await o.invoice(D2, '0.5')
    rc = res(
      await o.api.post(`${S}/receipts/${rc.id}/apply-advance`, {
        expectedVersion: rc.version,
        invoiceId: b.id,
        amount: '400',
      })
    )
    const adv = (
      await owner().rawQuery(`select id from sales_advance_applications where receipt_id = ?`, [
        rc.id,
      ])
    ).rows[0]
    ev = await o.events(adv.id)
    assert.deepEqual(
      [ev[0].event, ev[0].status, ev[0].amounts.advance, ev[0].amounts.receivable],
      ['ADVANCE', 'POSTED', '400.00', '400.00']
    )
    // Nota de crédito de 100 + 10 % sobre a factura paga, e reembolso do crédito.
    let nc = ok(
      await o.api.post(`${S}/notes`, {
        kind: 'CREDIT',
        invoiceId: a.id,
        reasonCode: 'DISCOUNT',
        reason: 'Desconto acordado',
        noteDate: D2,
        lines: [{ invoiceLineId: a.lines[0].id, mode: 'VALUE', amount: '100' }],
      })
    )
    nc = res(await o.fiscal.post(`${S}/notes/${nc.id}/issue`, { expectedVersion: nc.version }))
    ev = await o.events(nc.id)
    assert.deepEqual(
      [ev[0].event, ev[0].status, ev[0].amounts.receivable, ev[0].amounts.tax_t10],
      ['CREDIT_NOTE', 'POSTED', '110.00', '10.00']
    )
    nc = res(
      await o.api.post(`${S}/notes/${nc.id}/refunds`, {
        requestKey: 'ref-000001',
        amount: '110',
        method: 'CASH',
        refundDate: D2,
      }),
      201
    )
    nc = res(
      await o.fiscal.post(`${S}/refunds/${nc.refunds[0].id}/confirm`, {
        expectedVersion: nc.refunds[0].version,
      })
    )
    ev = await o.events(nc.refunds[0].id)
    assert.deepEqual(
      [ev[0].event, ev[0].status, ev[0].amounts.paid_cash],
      ['REFUND', 'POSTED', '110.00']
    )

    // O razão bate com as vendas: a receber = em dívida da 2.ª factura (550 − 400 = 150); imposto 100 + 50 − 10 = 140.
    assert.equal(await o.balance(o.receivables.id), '150.00')
    assert.equal(await o.balance(o.vat.id), '-140.00')
    assert.equal(await o.balance(o.advances.id), '0.00')
    assert.equal(await o.balance(o.cash.id), String((1500 - 110).toFixed(2)))
    // Idempotência ponta a ponta: um evento por facto, um evento no motor por evento.
    const dup = await owner().rawQuery(
      `select count(*)::int as n, count(distinct idempotency_key)::int as k from sales_accounting_events`
    )
    assert.deepEqual([dup.rows[0].n, dup.rows[0].k], [6, 6])
    const pe = await owner().rawQuery(
      `select count(*)::int as n from posting_events where source = 'SALES' and status <> 'FAILED'`
    )
    assert.equal(pe.rows[0].n, 6)
    // Lista com contagens; liquidações para as finanças (recebimento e reembolso confirmados).
    const list = await o.viewer.get(`${I}/events`)
    assert.deepEqual(list.body().meta.counts, { POSTED: 6 })
    const st = res(
      await o.viewer.get(`${I}/settlements?legalEntityId=${o.le.id}&from=2026-01-01&to=2026-12-31`)
    )
    assert.deepEqual(
      st.map((x: any) => [x.kind, x.direction, x.amount, x.method]),
      [
        ['RECEIPT', 'IN', '1500.00', 'CASH'],
        ['REFUND', 'OUT', '110.00', 'CASH'],
      ]
    )
    // Base: contabilizado não muda nem se apaga.
    for (const sql of [
      `update sales_accounting_events set amounts = '{}' where status = 'POSTED'`,
      `update sales_accounting_events set status = 'FAILED', error = 'x' where status = 'POSTED'`,
      `delete from sales_accounting_events`,
    ])
      await assert.rejects(() => owner().rawQuery(sql))
  })

  test('mercadoria: o custo é do Inventário (na expedição), a receita das Vendas (na factura), sem duplicar', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    ok(await o.rules.invoice())
    await o.rules.others()
    const me = (
      await owner().rawQuery(
        `select m.id, m.user_id from tenant_memberships m where m.tenant_id = (select tenant_id from legal_entities where id = ?) limit 1`,
        [o.le.id]
      )
    ).rows[0]
    const tenantId = (
      await owner().rawQuery(`select tenant_id from legal_entities where id = ?`, [o.le.id])
    ).rows[0].tenant_id
    await runInTenant(
      { tenantId, userId: me.user_id, membershipId: me.id, requestId: 'teste' },
      (scope) =>
        receivePurchase(scope, {
          idempotencyKey: 'stock-inicial-1',
          warehouseId: o.wh.id,
          orderRef: 'PO-1',
          documentRef: 'GR-1',
          lines: [{ productId: o.pump.id, quantity: '10', unitCost: '60' }],
        })
    )
    let so = ok(
      await o.api.post(`${S}/orders`, {
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        warehouseId: o.wh.id,
        orderDate: D1,
        lines: [{ productId: o.pump.id, quantity: '3', taxRate: '10' }],
      })
    )
    so = res(await o.api.post(`${S}/orders/${so.id}/submit`, { expectedVersion: so.version }))
    const deliver = {
      requestKey: 'entrega-0001',
      deliveryDate: D1,
      lines: [{ lineId: so.lines[0].id, quantity: '3' }],
    }
    so = res(
      await o.api.post(`${S}/orders/${so.id}/deliver`, { ...deliver, expectedVersion: so.version })
    )
    // Repetir a mesma expedição não sai do stock nem contabiliza duas vezes.
    so = res(
      await o.api.post(`${S}/orders/${so.id}/deliver`, { ...deliver, expectedVersion: so.version })
    )
    const inv = await owner().rawQuery(
      `select event, status, total from inventory_accounting_events where event = 'ISSUE_SALE'`
    )
    assert.deepEqual(
      inv.rows.map((x: any) => [x.event, x.status, Number(x.total).toFixed(2)]),
      [['ISSUE_SALE', 'POSTED', '180.00']]
    )
    let i = ok(
      await o.api.post(`${S}/invoices`, {
        orderId: so.id,
        invoiceDate: D2,
        lines: [{ orderLineId: so.lines[0].id, quantity: '3', taxCodeIds: [o.t10.id] }],
      })
    )
    i = res(await o.api.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }))
    const ev = await o.events(i.id)
    assert.deepEqual(
      [
        ev.length,
        ev[0].amounts.revenue_goods,
        ev[0].amounts.revenue_services,
        ev[0].amounts.receivable,
      ],
      [1, '300.00', '0.00', '330.00']
    )
    assert.notProperty(ev[0].amounts, 'value')
    assert.equal(await o.balance(o.cogs.id), '180.00')
    assert.equal(await o.balance(o.sales.id), '-300.00')
  })
})
