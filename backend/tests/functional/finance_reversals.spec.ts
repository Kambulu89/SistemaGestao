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
const key = () => `est-${Date.now()}-${++seq}`
const RV = '/api/v1/finance/payment-reversals'

async function extra(client: any, o: Awaited<ReturnType<typeof setup>>) {
  const reverser = await member(client, o.s, 'estorna_pag', [
    'finance.payments.reverse',
    'finance.payments.manage',
    'finance.titles.read',
  ])
  return { reverser }
}
const request = (who: any, paymentId: string, reason = 'Pagamento em duplicado') =>
  who.post(`${P}/${paymentId}/reversal`, { requestKey: key(), reason })
const accountingEvent = async (table: string, event: string) =>
  (await owner().rawQuery(`select count(*)::int as n from ${table} where event = ?`, [event]))
    .rows[0].n

test.group('Finanças | estorno de pagamentos executados (11.7a)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('recebimento de vendas: pedido com motivo, execução por outra pessoa, recibo anulado e facturas em dívida', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const { reverser } = await extra(client, o)
    const a = await o.invoice('2') // 1 100
    const b = await o.invoice('1') // 550
    const rec = await o.titles('RECEIVABLE')
    const ta = rec.find((t: any) => t.originId === a.id)
    const tb = rec.find((t: any) => t.originId === b.id)
    let p = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'IN',
        method: 'TRANSFER',
        reference: 'TRF-EST-1',
        valueDate: today(),
        amount: '2000',
        acceptAdvance: true,
        allocations: [
          { titleId: ta.id, amount: '1100' },
          { titleId: tb.id, amount: '550' },
        ],
      })
    )
    // Pendente não se estorna (cancela-se).
    assert.equal(code(await request(o.preparer, p.id)), 'INVALID_STATE')
    p = ok(await o.executor.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version }), 200)
    assert.equal(await o.balance(o.bk.id), '12000.00')
    const receiptId = p.allocations[0].originSettlementId
    assert.isTrue(ok(await o.preparer.get(`${P}/${p.id}`), 200).canRequestReversal)
    assert.isFalse(p.canRequestReversal) // quem executou não tem permissão de pedir

    // Pedido: motivo obrigatório, permissão, idempotência; um pedido activo por pagamento.
    assert.include(
      paths(await o.preparer.post(`${P}/${p.id}/reversal`, { requestKey: key(), reason: 'x' })),
      'reason'
    )
    assert.equal((await request(o.reader, p.id)).status(), 403)
    const body = { requestKey: 'est-rec-0001', reason: 'Transferência devolvida pelo banco' }
    let rv = ok(await o.preparer.post(`${P}/${p.id}/reversal`, body))
    assert.equal(ok(await o.preparer.post(`${P}/${p.id}/reversal`, body)).id, rv.id)
    assert.equal(code(await request(o.preparer, p.id)), 'REVERSAL_EXISTS')
    assert.deepInclude(rv, { status: 'PENDING', reason: 'Transferência devolvida pelo banco' })
    assert.deepInclude(rv.payment, { status: 'CONFIRMED', amount: '2000.00', direction: 'IN' })
    // Pedir não mexe em nada.
    assert.equal(await o.balance(o.bk.id), '12000.00')
    const detail = ok(await o.preparer.get(`${P}/${p.id}`), 200)
    assert.equal(detail.reversal.id, rv.id)
    assert.isFalse(detail.canRequestReversal)

    // Quem pediu não executa; sem permissão 403; duas execuções em simultâneo: uma passa.
    assert.equal(
      (await o.preparer.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version })).status(),
      403
    )
    const runs = await Promise.all(
      [1, 2].map(() => reverser.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version }))
    )
    assert.deepEqual(runs.map((r) => r.status()).sort(), [200, 409])
    rv = runs.find((r) => r.status() === 200)!.body().data
    assert.deepInclude(rv, { status: 'EXECUTED' })
    assert.isNotNull(rv.treasuryTransactionId)

    // Efeitos: pagamento estornado, conta devolvida, recibo anulado com motivo, facturas em dívida, títulos em aberto.
    const after = ok(await o.preparer.get(`${P}/${p.id}`), 200)
    assert.equal(after.status, 'REVERSED')
    assert.equal(await o.balance(o.bk.id), '10000.00')
    const receipt = ok(await o.api.get(`${S}/receipts/${receiptId}`), 200)
    assert.equal(receipt.status, 'REVERSED')
    for (const inv of [a, b])
      assert.equal(ok(await o.api.get(`${S}/invoices/${inv.id}`), 200).collectionStatus, 'UNPAID')
    const open = await o.titles('RECEIVABLE')
    assert.deepEqual(
      [ta, tb].map((x) => open.find((t: any) => t.id === x.id).open),
      ['1100.00', '550.00']
    )
    const tx = ok(await o.api.get(`${F}/transactions/${rv.treasuryTransactionId}`), 200)
    assert.deepInclude(tx, {
      kind: 'REVERSAL',
      direction: 'OUT',
      amount: '2000.00',
      status: 'CONFIRMED',
    })
    assert.equal(await accountingEvent('sales_accounting_events', 'RECEIPT_REVERSAL'), 1)
    // Executado é fixo; o pagamento estornado também; um recibo anulado não volta a confirmado.
    assert.equal(code(await request(o.preparer, p.id)), 'INVALID_STATE')
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_payments set status = 'CONFIRMED' where id = ?`, [p.id]),
      /PAYMENT_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_payment_reversals set reason = 'x' where id = ?`, [rv.id]),
      /REVERSAL_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update sales_receipts set status = 'CONFIRMED' where id = ?`, [
          receiptId,
        ]),
      /RECEIPT_FIXED/
    )
    // Adiantamento já usado: a origem recusaria; o pedido é recusado logo.
    const c = await o.invoice('1')
    const tc = (await o.titles('RECEIVABLE')).find((t: any) => t.originId === c.id)
    let p2 = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'IN',
        method: 'TRANSFER',
        reference: 'TRF-EST-2',
        valueDate: today(),
        amount: '1000',
        acceptAdvance: true,
        allocations: [{ titleId: tc.id, amount: '550' }],
      })
    )
    p2 = ok(await o.executor.post(`${P}/${p2.id}/confirm`, { expectedVersion: p2.version }), 200)
    const r2 = ok(await o.api.get(`${S}/receipts/${p2.allocations[0].originSettlementId}`), 200)
    // Fora do estorno, o recebido de uma factura continua a não poder descer.
    await assert.rejects(
      () => owner().rawQuery(`update sales_invoices set paid_total = 0 where id = ?`, [c.id]),
      /PAYMENT_FIXED|sales_invoices/
    )

    ok(
      await o.clerk.post(`${S}/receipts/${r2.id}/apply-advance`, {
        expectedVersion: r2.version,
        invoiceId: a.id,
        amount: '100',
      }),
      200
    )
    assert.equal(code(await request(o.preparer, p2.id)), 'ADVANCE_USED')

    // Conta corrente: o recibo estornado aparece e é anulado pelo estorno; o saldo bate com os documentos.
    const customerId = (
      await owner().rawQuery(`select customer_id from sales_invoices where id = ?`, [a.id])
    ).rows[0].customer_id
    const account = ok(await o.api.get(`${S}/customers/${customerId}/statement`), 200).groups[0]
    const kinds = account.movements.map((m: any) => m.kind)
    assert.equal(kinds.filter((k: string) => k === 'RECEIPT_REVERSAL').length, 1)
    const documents = (
      await owner().rawQuery(
        `select (select coalesce(sum(payable_total + debited_total - credited_total - paid_total), 0)
                   from sales_invoices where customer_id = ? and status in ('ISSUED','CORRECTED'))
              - (select coalesce(sum(advance_total - advance_used - advance_refunded), 0)
                   from sales_receipts where customer_id = ? and status = 'CONFIRMED') as balance`,
        [customerId, customerId]
      )
    ).rows[0].balance
    assert.equal(Number(account.closing), Number(documents))

    // Auditoria.
    const actions = (
      await owner().rawQuery(
        `select distinct action from audit_events where tenant_id = ? and action in
          ('finance_payment.reversal_requested','finance_payment.reversed','sales_receipt.reversed')`,
        [o.tenant.id]
      )
    ).rows.map((x: any) => x.action)
    assert.sameMembers(actions, [
      'finance_payment.reversal_requested',
      'finance_payment.reversed',
      'sales_receipt.reversed',
    ])
  })

  test('compras e salários: recusa, anulação, estorno nas origens, saldo insuficiente e outra empresa', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const { reverser } = await extra(client, o)
    const pay = await o.titles('PAYABLE')
    const tp = pay.find((t: any) => t.originRef === 'FF-77')
    const irt = pay.find((t: any) => t.originRef === 'PS-QA · IRT')
    const out = async (titleId: string, amount: string, reference: string) => {
      const x = ok(
        await o.preparer.post(P, {
          requestKey: key(),
          accountId: o.bk.id,
          direction: 'OUT',
          method: 'TRANSFER',
          reference,
          valueDate: today(),
          amount,
          allocations: [{ titleId, amount }],
        })
      )
      return ok(await o.executor.post(`${P}/${x.id}/confirm`, { expectedVersion: x.version }), 200)
    }
    const ps = await out(tp.id, '3000', 'PAG-FF-77')
    const pi = await out(irt.id, '5000', 'PAG-IRT')
    assert.equal(await o.balance(o.bk.id), '2000.00')

    // Quem pede não recusa nem executa o seu (anula-o); outra pessoa recusa com motivo; depois pede-se de novo.
    let rv = ok(await request(reverser, ps.id))
    assert.equal(
      code(
        await reverser.post(`${RV}/${rv.id}/reject`, {
          expectedVersion: rv.version,
          reason: 'Não pode recusar o seu',
        })
      ),
      'SELF_REVERSAL'
    )
    assert.equal(
      code(await reverser.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version })),
      'SELF_REVERSAL'
    )
    rv = ok(
      await reverser.post(`${RV}/${rv.id}/cancel`, {
        expectedVersion: rv.version,
        reason: 'Pedido por engano',
      }),
      200
    )
    assert.equal(rv.status, 'CANCELLED')
    rv = ok(await request(o.preparer, ps.id))
    rv = ok(
      await reverser.post(`${RV}/${rv.id}/reject`, {
        expectedVersion: rv.version,
        reason: 'O fornecedor confirmou o recebimento',
      }),
      200
    )
    assert.equal(rv.status, 'REJECTED')
    rv = ok(await request(o.preparer, ps.id))
    assert.equal(
      (
        await reverser.post(`${RV}/${rv.id}/cancel`, {
          expectedVersion: rv.version,
          reason: 'Não é seu',
        })
      ).status(),
      403
    )
    rv = ok(
      await o.preparer.post(`${RV}/${rv.id}/cancel`, {
        expectedVersion: rv.version,
        reason: 'Pedido por engano',
      }),
      200
    )
    assert.equal(rv.status, 'CANCELLED')
    assert.equal(await o.balance(o.bk.id), '2000.00')

    // Estorno do pagamento ao fornecedor: linha negativa nas Compras, obrigação em aberto, evento de estorno.
    rv = ok(await request(o.preparer, ps.id, 'Transferência rejeitada pelo banco'))
    rv = ok(await reverser.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version }), 200)
    assert.equal(await o.balance(o.bk.id), '5000.00')
    const payable = (
      await owner().rawQuery(
        `select paid_amount::text as paid, status from procurement_payables where id = ?`,
        [o.pA.id]
      )
    ).rows[0]
    assert.deepEqual(payable, { paid: '0.00', status: 'OPEN' })
    const lines = (
      await owner().rawQuery(
        `select amount::text as amount, reversal_of_id from procurement_payments where payable_id = ? order by amount`,
        [o.pA.id]
      )
    ).rows
    assert.deepEqual(
      lines.map((l: any) => [l.amount, !!l.reversal_of_id]),
      [
        ['-3000.00', true],
        ['3000.00', false],
      ]
    )
    assert.equal(await accountingEvent('procurement_accounting_events', 'PAYMENT_REVERSAL'), 1)
    // Uma linha de estorno por pagamento (base).
    await assert.rejects(
      () =>
        owner().rawQuery(
          `insert into procurement_payments (tenant_id, payable_id, bank_account_id, paid_on, amount, exchange_rate,
             amount_functional, reference, reversal_of_id)
           select tenant_id, payable_id, bank_account_id, paid_on, -amount, exchange_rate, -amount_functional, reference, id
             from procurement_payments where payable_id = ? and reversal_of_id is null`,
          [o.pA.id]
        ),
      /procurement_payments_reversal_unique/
    )

    const supplierId = (
      await owner().rawQuery(`select supplier_id from procurement_payables where id = ?`, [o.pA.id])
    ).rows[0].supplier_id
    const account = ok(
      await o.api.get(`/api/v1/procurement/suppliers/${supplierId}/statement`),
      200
    ).groups[0]
    assert.deepEqual(
      account.movements
        .filter((m: any) => m.kind !== 'INVOICE')
        .map((m: any) => [m.kind, m.debit, m.credit]),
      [
        ['PAYMENT', '3000.00', '0.00'],
        ['PAYMENT_REVERSAL', '0.00', '3000.00'],
      ]
    )
    assert.equal(account.closing, account.movements.find((m: any) => m.kind === 'INVOICE').credit)

    // Estorno do IRT: linha negativa no RH, obrigação por pagar outra vez.
    rv = ok(await request(o.preparer, pi.id))
    rv = ok(await reverser.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version }), 200)
    assert.equal(await o.balance(o.bk.id), '10000.00')
    const obligation = (
      await owner().rawQuery(
        `select paid_amount::text as paid from payroll_obligations where kind = 'IRT'`
      )
    ).rows[0]
    assert.equal(obligation.paid, '0.00')
    const irtOpen = (await o.titles('PAYABLE')).find((t: any) => t.id === irt.id)
    assert.equal(irtOpen.open, '20000.00')

    // Saldo insuficiente: o dinheiro do recebimento já saiu da conta; nada muda.
    const inv = await o.invoice('1')
    const ti = (await o.titles('RECEIVABLE')).find((t: any) => t.originId === inv.id)
    let r = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'IN',
        method: 'TRANSFER',
        reference: 'TRF-EST-3',
        valueDate: today(),
        amount: '550',
        allocations: [{ titleId: ti.id, amount: '550' }],
      })
    )
    r = ok(await o.executor.post(`${P}/${r.id}/confirm`, { expectedVersion: r.version }), 200)
    const cat = ok(
      await o.api.post(`${F}/categories`, { code: 'GERAL', name: 'Geral', direction: 'BOTH' })
    )
    const m = ok(
      await o.api.post(`${F}/transactions`, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'OUT',
        amount: '10500',
        valueDate: today(),
        categoryId: cat.id,
        description: 'Saída de teste',
      })
    )
    ok(
      await o.executor.post(`${F}/transactions/${m.id}/confirm`, { expectedVersion: m.version }),
      200
    )
    assert.equal(await o.balance(o.bk.id), '50.00')
    rv = ok(await request(o.preparer, r.id))
    assert.equal(
      code(await reverser.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version })),
      'INSUFFICIENT_FUNDS'
    )
    assert.equal(ok(await o.preparer.get(`${P}/${r.id}`), 200).status, 'CONFIRMED')
    assert.equal(ok(await o.api.get(`${S}/invoices/${inv.id}`), 200).collectionStatus, 'PAID')

    // Lista e outra empresa.
    assert.lengthOf(ok(await reverser.get(`${RV}?status=EXECUTED`), 200), 2)
    const other = await tenantWithAdmin()
    const so = await signIn(client, other.admin.email, other.tenant.id)
    const B = as(client, so)
    assert.equal((await B.get(`${RV}/${rv.id}`)).status(), 404)
    assert.equal(
      (
        await B.post(`${P}/${r.id}/reversal`, { requestKey: key(), reason: 'Outra empresa' })
      ).status(),
      404
    )
    assert.lengthOf(ok(await B.get(RV), 200), 0)
  })
})
