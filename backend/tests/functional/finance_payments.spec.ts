import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  as,
  cleanDatabase,
  createRole,
  memberWithRoles,
  signIn,
  tenantWithAdmin,
  type Session,
} from '#tests/support/fixtures'

const S = '/api/v1/sales'
const T = '/api/v1/finance/titles'
const P = '/api/v1/finance/payments'
const F = '/api/v1/finance'
const owner = () => db.connection('owner')
const ok = (r: any, status = 201) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const code = (r: any) => r.body().error?.code
const paths = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.path)
const today = () => new Date().toISOString().slice(0, 10)
// Valores fiscais ilustrativos de teste, não taxas legais.
const SOURCE = 'Fonte de teste — não é diploma real'

async function member(client: any, admin: Session, roleCode: string, permissions: string[]) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  ok(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      scopeType: 'TENANT',
    }),
    200
  )
  return as(client, m.session)
}

async function setup(client: any) {
  const { tenant, admin } = await tenantWithAdmin()
  const s = await signIn(client, admin.email, tenant.id)
  const api = as(client, s)
  const le = ok(
    await api.post('/api/v1/organization/legal-entities', {
      code: 'LEA',
      legalName: 'Entidade A, Lda.',
      taxId: '5000000931',
      countryCode: 'AO',
      functionalCurrency: 'AOA',
    })
  )
  const clerk = await member(client, s, 'cobranca', [
    'sales.receipts.manage',
    'sales.invoices.manage',
    'sales.invoices.issue',
  ])
  const treasurer = await member(client, s, 'tesouraria', ['sales.receipts.confirm'])
  const confirmer = await member(client, s, 'fiscal_conf', ['sales.fiscal.confirm'])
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
      salePrice: '500',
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
  const year = Number(today().slice(0, 4))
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
      validFrom: `${year - 1}-01-01`,
      legalSource: SOURCE,
    })
  )
  ok(
    await confirmer.post(`${S}/fiscal/tax-rates/${t10.rates[0].id}/confirm`, {
      expectedVersion: t10.rates[0].version,
    }),
    200
  )
  const series: Record<string, any> = {}
  for (const [kind, c, prefix] of [
    ['INVOICE', 'FT', 'FT A/'],
    ['INVOICE_RECEIPT', 'FR', 'FR A/'],
    ['RECEIPT', 'RC', 'RC A/'],
  ]) {
    const x = ok(
      await api.post(`${S}/fiscal/series`, {
        legalEntityId: le.id,
        documentKind: kind,
        fiscalCode: c,
        code: c,
        fiscalYear: year,
        prefix,
      })
    )
    series[kind] = ok(
      await api.post(`${S}/fiscal/series/${x.id}/activate`, { expectedVersion: x.version }),
      200
    )
  }
  const bank = (
    await owner().rawQuery(
      `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, iban, currency, is_default, status)
       values (?, ?, 'Entidade A', 'Banco de teste', 'AO06000000000000000000000', 'AOA', true, 'ACTIVE') returning id`,
      [tenant.id, le.id]
    )
  ).rows[0]
  const invoice = async (qty: string, kind = 'INVOICE') => {
    let i = ok(
      await clerk.post(`${S}/invoices`, {
        legalEntityId: le.id,
        customerId: c1.id,
        invoiceDate: today(),
        documentKind: kind,
        lines: [{ productId: sv.id, quantity: qty, taxCodeIds: [t10.id] }],
      })
    )
    if (kind === 'INVOICE')
      i = ok(await clerk.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }), 200)
    return i
  }
  const leB = ok(
    await api.post('/api/v1/organization/legal-entities', {
      code: 'LEB',
      legalName: 'Entidade B, Lda.',
      taxId: '5000000932',
      countryCode: 'AO',
      functionalCurrency: 'AOA',
    })
  )
  // O cliente também é fornecedor (o mesmo terceiro): obrigação de compra na entidade A, vencida há 45 dias, e outra
  // na entidade B — inseridas directamente (o ciclo de compras está coberto no Prompt 09).
  const partnerId = (
    await owner().rawQuery(`select partner_id from customers where id = ?`, [c1.id])
  ).rows[0].partner_id
  const supplier = (
    await owner().rawQuery(
      `insert into suppliers (tenant_id, partner_id, supplier_type, currency, status) values (?, ?, 'GOODS', 'AOA', 'APPROVED') returning id`,
      [tenant.id, partnerId]
    )
  ).rows[0]
  const payable = async (
    entity: string,
    ref: string,
    amount: string,
    invoiceDate: string,
    due: string
  ) => {
    const po = (
      await owner().rawQuery(
        `insert into purchase_orders (tenant_id, legal_entity_id, supplier_id, currency, order_date) values (?, ?, ?, 'AOA', ?) returning id`,
        [tenant.id, entity, supplier.id, invoiceDate]
      )
    ).rows[0]
    const inv = (
      await owner().rawQuery(
        `insert into purchase_invoices (tenant_id, legal_entity_id, supplier_id, order_id, invoice_number, invoice_number_key,
           invoice_date, due_date, currency, declared_total) values (?, ?, ?, ?, ?, ?, ?, ?, 'AOA', ?) returning id`,
        [tenant.id, entity, supplier.id, po.id, ref, ref.toLowerCase(), invoiceDate, due, amount]
      )
    ).rows[0]
    return (
      await owner().rawQuery(
        `insert into procurement_payables (tenant_id, legal_entity_id, supplier_id, order_id, invoice_id, currency, amount,
           exchange_rate, due_date) values (?, ?, ?, ?, ?, 'AOA', ?, 1, ?) returning id`,
        [tenant.id, entity, supplier.id, po.id, inv.id, amount, due]
      )
    ).rows[0]
  }
  const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
  const pA = await payable(le.id, 'FF-77', '5000', ago(75), ago(45))
  const pB = await payable(leB.id, 'FF-88', '700', ago(10), ago(5))
  // Obrigações salariais de um lote (líquido e IRT) na entidade A.
  const period = (
    await owner().rawQuery(
      `insert into payroll_periods (tenant_id, legal_entity_id, period) values (?, ?, ?) returning id`,
      [tenant.id, le.id, `${ago(40).slice(0, 7)}-01`]
    )
  ).rows[0]
  const run = (
    await owner().rawQuery(
      `insert into payroll_runs (tenant_id, period_id, code, kind) values (?, ?, 'PS-QA', 'REGULAR') returning id`,
      [tenant.id, period.id]
    )
  ).rows[0]
  for (const [kind, amount] of [
    ['NET_PAY', '300000'],
    ['IRT', '20000'],
  ])
    await owner().rawQuery(
      `insert into payroll_obligations (tenant_id, run_id, kind, currency, amount, due_date) values (?, ?, ?, 'AOA', ?, ?)`,
      [tenant.id, run.id, kind, amount, today()]
    )
  const reader = await member(client, s, 'leitor_cart', [
    'finance.titles.read',
    'finance.payments.read',
  ])
  const manager = await member(client, s, 'gestor_cart', ['finance.titles.manage'])
  const preparer = await member(client, s, 'prep_pag', [
    'finance.payments.manage',
    'finance.titles.read',
  ])
  const executor = await member(client, s, 'exec_pag', [
    'finance.payments.confirm',
    'finance.treasury.confirm',
  ])
  // Conta bancária financeira sobre a conta bancária da entidade A, com 10 000 de saldo inicial confirmado.
  let bk = ok(
    await api.post(`${F}/accounts`, {
      legalEntityId: le.id,
      kind: 'BANK',
      code: 'BCO',
      name: 'Banco',
      bankAccountId: bank.id,
      openingBalance: '10000',
      openingDate: ago(80),
    })
  )
  const opening = ok(await api.get(`${F}/transactions?accountId=${bk.id}`), 200)[0]
  ok(
    await executor.post(`${F}/transactions/${opening.id}/confirm`, {
      expectedVersion: opening.version,
    }),
    200
  )
  bk = ok(await api.get(`${F}/accounts/${bk.id}`), 200)
  const cx = ok(
    await api.post(`${F}/accounts`, {
      legalEntityId: le.id,
      kind: 'CASH',
      code: 'CX',
      name: 'Caixa',
      currency: 'AOA',
    })
  )
  ok(await api.post(`${F}/accounts/${cx.id}/sessions`, { counted: '0' }), 200)
  const titles = async (kind: string) => ok(await reader.get(`${T}?kind=${kind}`), 200)
  const balance = async (id: string) => ok(await api.get(`${F}/accounts/${id}`), 200).balance
  return {
    bk,
    cx,
    preparer,
    executor,
    titles,
    balance,
    tenant,
    s,
    api,
    le,
    leB,
    clerk,
    treasurer,
    sv,
    c1,
    t10,
    series,
    bank,
    invoice,
    partnerId,
    pA,
    pB,
    reader,
    manager,
    ago,
  }
}

let seq = 0
const key = () => `pag-${Date.now()}-${++seq}`

test.group('Finanças | pagamentos e recebimentos (11.3)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('recebimento de várias facturas com adiantamento: registo ≠ execução, sem sobrepagamento, liquida nas vendas', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const a = await o.invoice('2') // 1 100
    const b = await o.invoice('1') // 550
    const rec = await o.titles('RECEIVABLE')
    const ta = rec.find((t: any) => t.originId === a.id)
    const tb = rec.find((t: any) => t.originId === b.id)
    const pay = await o.titles('PAYABLE')
    const base = {
      accountId: o.bk.id,
      direction: 'IN',
      method: 'TRANSFER',
      reference: 'TRF-001',
      valueDate: today(),
      amount: '2000',
      allocations: [
        { titleId: ta.id, amount: '1100' },
        { titleId: tb.id, amount: '550' },
      ],
    }
    // Validações: sem afectação, excedente não aceite, acima do em aberto, título do outro sentido, sem permissão.
    assert.include(
      paths(await o.preparer.post(P, { ...base, requestKey: key(), allocations: [] })),
      'allocations'
    )
    assert.include(paths(await o.preparer.post(P, { ...base, requestKey: key() })), 'amount')
    assert.include(
      paths(
        await o.preparer.post(P, {
          ...base,
          requestKey: key(),
          amount: '1200',
          allocations: [{ titleId: ta.id, amount: '1200' }],
        })
      ),
      'allocations.0.amount'
    )
    assert.include(
      paths(
        await o.preparer.post(P, {
          ...base,
          requestKey: key(),
          amount: '5000',
          allocations: [
            { titleId: pay.find((t: any) => t.originRef === 'FF-77').id, amount: '5000' },
          ],
        })
      ),
      'allocations.0.titleId'
    )
    assert.include(
      paths(
        await o.preparer.post(P, {
          ...base,
          requestKey: key(),
          accountId: o.cx.id,
          acceptAdvance: true,
        })
      ),
      'method'
    )
    assert.equal(
      (await o.reader.post(P, { ...base, requestKey: key(), acceptAdvance: true })).status(),
      403
    )
    // Registo: pendente, idempotente; nada muda até à execução.
    const body = { ...base, requestKey: 'rec-fin-0001', acceptAdvance: true }
    let p = ok(await o.preparer.post(P, body))
    assert.equal(ok(await o.preparer.post(P, body)).id, p.id)
    assert.equal(
      code(await o.preparer.post(P, { ...body, amount: '2001' })),
      'IDEMPOTENCY_MISMATCH'
    )
    assert.deepInclude(p, {
      status: 'PENDING',
      amount: '2000.00',
      advance: '350.00',
      party: 'CLI-1 — Cliente Um',
    })
    assert.equal(await o.balance(o.bk.id), '10000.00')
    assert.equal(ok(await o.api.get(`${S}/invoices/${a.id}`), 200).collectionStatus, 'UNPAID')
    // Quem registou não executa; sem permissão também não; duas execuções em simultâneo: uma passa.
    assert.equal(
      (await o.preparer.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version })).status(),
      403
    )
    const own = ok(await o.api.post(P, { ...body, requestKey: 'rec-fin-admin' }))
    assert.equal(
      code(await o.api.post(`${P}/${own.id}/confirm`, { expectedVersion: own.version })),
      'SELF_CONFIRMATION'
    )
    ok(
      await o.api.post(`${P}/${own.id}/cancel`, {
        expectedVersion: own.version,
        reason: 'Registo de teste',
      }),
      200
    )
    const runs = await Promise.all(
      [1, 2].map(() => o.executor.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version }))
    )
    assert.deepEqual(runs.map((r) => r.status()).sort(), [200, 409])
    p = runs.find((r) => r.status() === 200)!.body().data
    assert.equal(p.status, 'CONFIRMED')
    assert.isTrue(p.allocations.every((x: any) => x.originSettlementId))
    // Nas vendas: um recibo numerado, registado por quem preparou e confirmado por quem executou; facturas pagas;
    // o excedente é adiantamento do cliente.
    const receipt = ok(await o.api.get(`${S}/receipts/${p.allocations[0].originSettlementId}`), 200)
    assert.deepInclude(receipt, {
      status: 'CONFIRMED',
      amount: '2000.00',
      advanceTotal: '350.00',
      allocatedTotal: '1650.00',
    })
    assert.match(receipt.number, /^RC A\//)
    const who = (
      await owner().rawQuery(
        `select r.created_by = p.created_by as same_creator, r.confirmed_by = p.confirmed_by as same_confirmer
           from sales_receipts r, finance_payments p where r.id = ? and p.id = ?`,
        [receipt.id, p.id]
      )
    ).rows[0]
    assert.deepEqual(who, { same_creator: true, same_confirmer: true })
    assert.equal(ok(await o.api.get(`${S}/invoices/${a.id}`), 200).collectionStatus, 'PAID')
    // Na conta e na carteira.
    assert.equal(await o.balance(o.bk.id), '12000.00')
    const tx = ok(await o.api.get(`${F}/transactions/${p.treasuryTransactionId}`), 200)
    assert.deepInclude(tx, {
      kind: 'SETTLEMENT',
      direction: 'IN',
      status: 'CONFIRMED',
      paymentId: p.id,
    })
    assert.isFalse(tx.can.reverse)
    assert.equal(
      code(
        await o.executor.post(`${F}/transactions/${tx.id}/reverse`, {
          expectedVersion: tx.version,
          reason: 'Tentativa',
        })
      ),
      'SETTLEMENT_MOVEMENT'
    )
    assert.deepEqual(
      (await o.titles('RECEIVABLE')).map((t: any) => [t.originRef, t.status]),
      [
        [a.number, 'SETTLED'],
        [b.number, 'SETTLED'],
      ]
    )
    // Uma só liquidação contabilística (a das vendas): a tesouraria não lança a liquidação.
    const ev = (
      await owner().rawQuery(
        `select (select count(*)::int from sales_accounting_events where tenant_id = ? and event = 'RECEIPT') as sales,
                (select count(*)::int from finance_accounting_events where tenant_id = ? and transaction_id = ?) as finance`,
        [o.tenant.id, o.tenant.id, tx.id]
      )
    ).rows[0]
    assert.deepEqual(ev, { sales: 1, finance: 0 })

    // Duas cobranças pendentes da mesma factura (550): executadas em simultâneo, só uma cabe.
    const c = await o.invoice('1')
    const tc = (await o.titles('RECEIVABLE')).find((t: any) => t.originId === c.id)
    const two: any[] = []
    for (const k of ['rec-fin-0002', 'rec-fin-0003'])
      two.push(
        ok(
          await o.preparer.post(P, {
            ...base,
            requestKey: k,
            amount: '550',
            allocations: [{ titleId: tc.id, amount: '550' }],
          })
        )
      )
    const both = await Promise.all(
      two.map((x) => o.executor.post(`${P}/${x.id}/confirm`, { expectedVersion: x.version }))
    )
    assert.deepEqual(both.map((r) => r.status()).sort(), [200, 409])
    assert.equal(both.find((r) => r.status() === 409)!.body().error.code, 'OVER_PAYMENT')
    assert.equal(await o.balance(o.bk.id), '12550.00')
    // O que ficou pendente cancela-se com motivo; confirmado/cancelado é fixo na base.
    const left = two.find((x) => both[two.indexOf(x)].status() === 409)!
    assert.include(
      paths(await o.preparer.post(`${P}/${left.id}/cancel`, { expectedVersion: left.version })),
      'reason'
    )
    const cancelled = ok(
      await o.preparer.post(`${P}/${left.id}/cancel`, {
        expectedVersion: left.version,
        reason: 'Já recebido',
      }),
      200
    )
    assert.equal(cancelled.status, 'CANCELLED')
    for (const sql of [
      `update finance_payments set amount = 1 where id = ?`,
      `delete from finance_payments where id = ?`,
      `update finance_payment_allocations set amount = 1 where payment_id = ?`,
    ]) {
      let refused = false
      try {
        await owner().rawQuery(sql, [p.id])
      } catch {
        refused = true
      }
      assert.isTrue(refused, sql)
    }
  })

  test('pagamentos a fornecedor e salários: conta bancária, saldo, atomicidade; liquidações passam para as Finanças', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const pay = await o.titles('PAYABLE')
    const ff = pay.find((t: any) => t.originRef === 'FF-77') // 5 000, vencida
    const irt = pay.find((t: any) => t.originRef === 'PS-QA · IRT') // 20 000
    const net = pay.find((t: any) => t.originRef === 'PS-QA · NET_PAY') // 300 000
    const out = (extra: Record<string, unknown>) =>
      o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'OUT',
        method: 'TRANSFER',
        reference: 'PAG-01',
        valueDate: today(),
        ...extra,
      })
    // Fornecedor: só de conta bancária; tudo afectado; títulos da mesma contraparte.
    assert.include(
      paths(
        await out({
          accountId: o.cx.id,
          method: 'CASH',
          amount: '100',
          allocations: [{ titleId: ff.id, amount: '100' }],
        })
      ),
      'allocations.0.titleId'
    )
    assert.include(
      paths(await out({ amount: '3000', allocations: [{ titleId: ff.id, amount: '2000' }] })),
      'amount'
    )
    assert.include(
      paths(
        await out({
          amount: '2100',
          allocations: [
            { titleId: ff.id, amount: '2000' },
            { titleId: irt.id, amount: '100' },
          ],
        })
      ),
      'allocations.1.titleId'
    )
    assert.include(
      paths(
        await out({ reference: '', amount: '1', allocations: [{ titleId: ff.id, amount: '1' }] })
      ),
      'reference'
    )
    // Atomicidade: a data anterior à factura é recusada pelas Compras na execução — nada fica feito.
    const early = ok(
      await out({
        valueDate: o.ago(80),
        amount: '2000',
        allocations: [{ titleId: ff.id, amount: '2000' }],
      })
    )
    const r0 = await o.executor.post(`${P}/${early.id}/confirm`, { expectedVersion: early.version })
    assert.equal(r0.status(), 422)
    assert.equal(ok(await o.api.get(`${P}/${early.id}`), 200).status, 'PENDING')
    assert.equal(await o.balance(o.bk.id), '10000.00')
    assert.equal(
      (
        await owner().rawQuery(
          `select count(*)::int as n from procurement_payments where tenant_id = ?`,
          [o.tenant.id]
        )
      ).rows[0].n,
      0
    )
    // Parcial e depois o resto: a obrigação de compra liquida-se; quem registou nas Compras é quem preparou.
    let p1 = ok(await out({ amount: '2000', allocations: [{ titleId: ff.id, amount: '2000' }] }))
    p1 = ok(await o.executor.post(`${P}/${p1.id}/confirm`, { expectedVersion: p1.version }), 200)
    let t = ok(await o.reader.get(`${T}/${ff.id}`), 200)
    assert.deepInclude(t, { settled: '2000.00', open: '3000.00' })
    let p2 = ok(await out({ amount: '3000', allocations: [{ titleId: ff.id, amount: '3000' }] }))
    p2 = ok(await o.executor.post(`${P}/${p2.id}/confirm`, { expectedVersion: p2.version }), 200)
    t = ok(await o.reader.get(`${T}/${ff.id}`), 200)
    assert.equal(t.status, 'SETTLED')
    const pp = (
      await owner().rawQuery(
        `select pp.amount::text, pp.created_by = fp.created_by as same from procurement_payments pp, finance_payments fp
          where pp.id = ? and fp.id = ?`,
        [p2.allocations[0].originSettlementId, p2.id]
      )
    ).rows[0]
    assert.deepEqual(pp, { amount: '3000.00', same: true })
    assert.equal(await o.balance(o.bk.id), '5000.00')
    // Salários: IRT pago; o líquido de 300 000 não tem saldo.
    let p3 = ok(await out({ amount: '20000', allocations: [{ titleId: irt.id, amount: '20000' }] }))
    assert.equal(
      code(await o.executor.post(`${P}/${p3.id}/confirm`, { expectedVersion: p3.version })),
      'INSUFFICIENT_FUNDS'
    )
    const p4 = ok(
      await out({ amount: '300000', allocations: [{ titleId: net.id, amount: '300000' }] })
    )
    assert.equal(
      code(await o.executor.post(`${P}/${p4.id}/confirm`, { expectedVersion: p4.version })),
      'INSUFFICIENT_FUNDS'
    )
    p3 = ok(
      await o.preparer.post(`${P}/${p3.id}/cancel`, {
        expectedVersion: p3.version,
        reason: 'Sem saldo hoje',
      }),
      200
    )
    const p5 = ok(await out({ amount: '5000', allocations: [{ titleId: irt.id, amount: '5000' }] }))
    ok(await o.executor.post(`${P}/${p5.id}/confirm`, { expectedVersion: p5.version }), 200)
    const ob = (
      await owner().rawQuery(
        `select paid_amount::text as paid from payroll_obligations where id = ?`,
        [irt.originId]
      )
    ).rows[0]
    assert.equal(ob.paid, '5000.00')
    assert.equal(await o.balance(o.bk.id), '0.00')

    // Liquidações passam para as Finanças: as origens recusam o registo directo; as Finanças continuam.
    let st = ok(await o.api.get(`${F}/settings`), 200).find(
      (x: any) => x.legalEntity.id === o.le.id
    )
    assert.deepInclude(st, { settlementInFinance: false, version: 0 })
    assert.equal(
      (
        await o.reader.put(`${F}/settings/${o.le.id}`, {
          expectedVersion: 0,
          settlementInFinance: true,
        })
      ).status(),
      403
    )
    ok(
      await o.api.put(`${F}/settings/${o.le.id}`, {
        expectedVersion: 0,
        settlementInFinance: true,
      }),
      200
    )
    st = ok(await o.api.get(`${F}/settings`), 200).find((x: any) => x.legalEntity.id === o.le.id)
    assert.deepInclude(st, { settlementInFinance: true, version: 1 })
    const inv = await o.invoice('1')
    const direct = await o.clerk.post(`${S}/receipts`, {
      requestKey: 'rec-direct-0001',
      legalEntityId: o.le.id,
      customerId: o.c1.id,
      amount: '550',
      method: 'CASH',
      receivedDate: today(),
      allocations: [{ invoiceId: inv.id, amount: '550' }],
    })
    assert.equal(code(direct), 'SETTLEMENT_IN_FINANCE')
    const payable = ok(await o.api.get(`/api/v1/procurement/payables/${ff.originId}`), 200)
    assert.equal(
      code(
        await o.api.post(`/api/v1/procurement/payables/${ff.originId}/payments`, {
          expectedVersion: payable.version,
          amount: '1',
          paidOn: today(),
          bankAccountId: o.bank.id,
          reference: 'X',
        })
      ),
      'SETTLEMENT_IN_FINANCE'
    )
    // Na outra entidade continua o registo directo nas origens (a definição é por entidade).
    assert.isFalse(
      ok(await o.api.get(`${F}/settings`), 200).find((x: any) => x.legalEntity.id === o.leB.id)
        .settlementInFinance
    )
    // Pelas Finanças a factura recebe-se (em numerário, na caixa aberta).
    const tinv = (await o.titles('RECEIVABLE')).find((x: any) => x.originId === inv.id)
    let p6 = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.cx.id,
        direction: 'IN',
        method: 'CASH',
        valueDate: today(),
        amount: '550',
        allocations: [{ titleId: tinv.id, amount: '550' }],
      })
    )
    p6 = ok(await o.executor.post(`${P}/${p6.id}/confirm`, { expectedVersion: p6.version }), 200)
    assert.equal(await o.balance(o.cx.id), '550.00')
    assert.equal(ok(await o.api.get(`${S}/invoices/${inv.id}`), 200).collectionStatus, 'PAID')

    // Âmbito e outra empresa.
    assert.lengthOf(ok(await o.reader.get(P), 200), 7)
    const nobody = await member(client, o.s, 'sem_pag', ['sales.customers.read'])
    assert.equal((await nobody.get(P)).status(), 403)
    const other = await tenantWithAdmin()
    const B = as(client, await signIn(client, other.admin.email, other.tenant.id))
    assert.equal((await B.get(`${P}/${p6.id}`)).status(), 404)
    assert.equal(
      (await B.post(`${P}/${p4.id}/confirm`, { expectedVersion: p4.version })).status(),
      404
    )
    assert.lengthOf(ok(await B.get(P), 200), 0)
  })
})
