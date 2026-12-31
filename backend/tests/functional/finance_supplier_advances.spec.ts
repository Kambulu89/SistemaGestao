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
const key = () => `adf-${Date.now()}-${++seq}`
const A = '/api/v1/finance/supplier-advances'
const RV = '/api/v1/finance/payment-reversals'

test.group('Finanças | adiantamentos a fornecedores (11.7c)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('pagar, aplicar a facturas, saldo protegido, estorno só sem aplicações, fixo na base', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const reverser = await member(client, o.s, 'estorna_adf', ['finance.payments.reverse'])
    const supplierId = (
      await owner().rawQuery(`select id from suppliers where partner_id = ?`, [o.partnerId])
    ).rows[0].id
    const body = (x: Record<string, unknown> = {}) => ({
      requestKey: key(),
      accountId: o.bk.id,
      supplierId,
      amount: '2000',
      valueDate: today(),
      method: 'TRANSFER',
      reference: 'ADF-001',
      ...x,
    })
    // Validações, permissão, fornecedor homologado, idempotência.
    assert.include(paths(await o.preparer.post(A, body({ reference: '' }))), 'reference')
    assert.equal((await o.reader.post(A, body())).status(), 403)
    await owner().rawQuery(`update suppliers set status = 'SUSPENDED' where id = ?`, [supplierId])
    assert.equal(code(await o.preparer.post(A, body())), 'SUPPLIER_NOT_APPROVED')
    await owner().rawQuery(`update suppliers set status = 'APPROVED' where id = ?`, [supplierId])
    const req = body({ requestKey: 'adf-reg-00001' })
    assert.deepEqual(
      ok(await o.preparer.get(`${A}/options`), 200).suppliers.map((x: any) => x.id),
      [supplierId]
    )
    const reg = ok(await o.preparer.post(A, req))
    assert.equal(ok(await o.preparer.post(A, req)).paymentId, reg.paymentId)
    // Pendente: a conta não mexe; quem registou não executa; outra pessoa executa.
    let p = ok(await o.preparer.get(`${P}/${reg.paymentId}`), 200)
    assert.deepInclude(p, { status: 'PENDING', direction: 'OUT', isSupplierAdvance: true })
    assert.equal(await o.balance(o.bk.id), '10000.00')
    assert.equal(
      (await o.preparer.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version })).status(),
      403
    )
    p = ok(await o.executor.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version }), 200)
    assert.equal(await o.balance(o.bk.id), '8000.00')
    assert.deepInclude(p.supplierAdvance, { status: 'OPEN', applied: '0.00', balance: '2000.00' })
    const events = async (e: string) =>
      (
        await owner().rawQuery(
          `select count(*)::int as n from finance_accounting_events where event = ?`,
          [e]
        )
      ).rows[0].n
    assert.equal(await events('SUPPLIER_ADVANCE'), 1)

    // Aplicar: só quem gere; até ao saldo; só facturas deste fornecedor nesta entidade.
    let v = ok(await o.reader.get(`${A}/${p.supplierAdvance.id}`), 200)
    assert.deepEqual(
      v.openInvoices.map((x: any) => [x.originRef, x.open]),
      [['FF-77', '5000.00']]
    )
    const tA = v.openInvoices[0].titleId
    const tB = (await o.titles('PAYABLE')).find((t: any) => t.originRef === 'FF-88')
    assert.equal(
      (
        await o.reader.post(`${A}/${v.id}/apply`, {
          titleId: tA,
          amount: '1',
          expectedVersion: v.version,
        })
      ).status(),
      403
    )
    assert.equal(
      code(
        await o.preparer.post(`${A}/${v.id}/apply`, {
          titleId: tA,
          amount: '2000.01',
          expectedVersion: v.version,
        })
      ),
      'OVER_ADVANCE'
    )
    assert.include(
      paths(
        await o.preparer.post(`${A}/${v.id}/apply`, {
          titleId: tB.id,
          amount: '1',
          expectedVersion: v.version,
        })
      ),
      'titleId'
    )
    v = ok(
      await o.preparer.post(`${A}/${v.id}/apply`, {
        titleId: tA,
        amount: '1500',
        expectedVersion: v.version,
      }),
      200
    )
    assert.deepInclude(v, { applied: '1500.00', balance: '500.00' })
    assert.equal(v.applications[0].originRef, 'FF-77')
    // Nas Compras: pago 1 500 sem conta bancária, com a referência do adiantamento; evento ADVANCE_APPLIED.
    const payable = (
      await owner().rawQuery(
        `select paid_amount::text as paid, status from procurement_payables where id = ?`,
        [o.pA.id]
      )
    ).rows[0]
    assert.deepEqual(payable, { paid: '1500.00', status: 'PARTIALLY_PAID' })
    const pay = (
      await owner().rawQuery(
        `select bank_account_id, advance_ref from procurement_payments where payable_id = ?`,
        [o.pA.id]
      )
    ).rows[0]
    assert.deepEqual([pay.bank_account_id, pay.advance_ref], [null, v.id])
    assert.equal(
      (
        await owner().rawQuery(
          `select count(*)::int as n from procurement_accounting_events where event = 'ADVANCE_APPLIED'`
        )
      ).rows[0].n,
      1
    )
    assert.equal(await o.balance(o.bk.id), '8000.00') // aplicar não mexe na conta
    assert.equal((await o.titles('PAYABLE')).find((t: any) => t.id === tA).open, '3500.00')

    // Saldo protegido: duas aplicações de 300 ao mesmo tempo com 500 de saldo — uma passa.
    const runs = await Promise.all(
      [1, 2].map(() =>
        o.preparer.post(`${A}/${v.id}/apply`, {
          titleId: tA,
          amount: '300',
          expectedVersion: v.version,
        })
      )
    )
    assert.deepEqual(runs.map((r) => r.status()).sort(), [200, 409])
    v = ok(await o.reader.get(`${A}/${v.id}`), 200)
    assert.deepInclude(v, { applied: '1800.00', balance: '200.00' })

    // Estorno: com aplicações, recusado; outro adiantamento sem aplicações estorna-se e o saldo é anulado.
    assert.equal(
      code(
        await o.preparer.post(`${P}/${p.id}/reversal`, {
          requestKey: key(),
          reason: 'Pagamento indevido',
        })
      ),
      'ADVANCE_USED'
    )
    const reg2 = ok(await o.preparer.post(A, body({ amount: '400', reference: 'ADF-002' })))
    let p2 = ok(await o.preparer.get(`${P}/${reg2.paymentId}`), 200)
    p2 = ok(await o.executor.post(`${P}/${p2.id}/confirm`, { expectedVersion: p2.version }), 200)
    assert.equal(await o.balance(o.bk.id), '7600.00')
    let rv = ok(
      await o.preparer.post(`${P}/${p2.id}/reversal`, {
        requestKey: key(),
        reason: 'Fornecedor devolveu',
      })
    )
    rv = ok(await reverser.post(`${RV}/${rv.id}/execute`, { expectedVersion: rv.version }), 200)
    assert.equal(rv.status, 'EXECUTED')
    assert.equal(await o.balance(o.bk.id), '8000.00')
    const v2 = ok(await o.reader.get(`${A}/${p2.supplierAdvance.id}`), 200)
    assert.deepInclude(v2, { status: 'REVERSED', balance: '400.00' })
    assert.equal(await events('SUPPLIER_ADVANCE_REVERSAL'), 1)
    assert.equal(
      code(
        await o.preparer.post(`${A}/${v2.id}/apply`, {
          titleId: tA,
          amount: '1',
          expectedVersion: v2.version,
        })
      ),
      'INVALID_STATE'
    )
    // Lista: só os com saldo em aberto.
    assert.deepEqual(
      ok(await o.reader.get(`${A}?status=OPEN`), 200).map((x: any) => x.balance),
      ['200.00']
    )

    // Conta corrente do fornecedor: os adiantamentos (e o estorno) movimentam; aplicá-los às facturas não.
    const account = ok(
      await o.api.get(`/api/v1/procurement/suppliers/${supplierId}/statement`),
      200
    ).groups[0]
    assert.deepEqual(
      account.movements
        .filter((m: any) => m.kind !== 'INVOICE')
        .map((m: any) => [m.kind, m.debit, m.credit]),
      [
        ['ADVANCE', '2000.00', '0.00'],
        ['ADVANCE', '400.00', '0.00'],
        ['ADVANCE_REVERSAL', '0.00', '400.00'],
      ]
    )
    const documents = (
      await owner().rawQuery(
        `select (select coalesce(sum(amount - credited_amount - paid_amount), 0) from procurement_payables
                  where supplier_id = ? and legal_entity_id = ?)
              - (select coalesce(sum(amount - applied), 0) from finance_supplier_advances
                  where supplier_id = ? and legal_entity_id = ? and status = 'OPEN') as balance`,
        [supplierId, account.legalEntity.id, supplierId, account.legalEntity.id]
      )
    ).rows[0].balance
    assert.equal(Number(account.closing), Number(documents))

    // Fixo na base.
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_supplier_advances set applied = 0 where id = ?`, [v.id]),
      /ADVANCE_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_supplier_advances set amount = 1 where id = ?`, [v.id]),
      /ADVANCE_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`delete from finance_supplier_advance_applications where advance_id = ?`, [
          v.id,
        ]),
      /APPEND_ONLY/
    )

    // Outra empresa.
    const other = await tenantWithAdmin()
    const so = await signIn(client, other.admin.email, other.tenant.id)
    const B = as(client, so)
    assert.equal((await B.get(`${A}/${v.id}`)).status(), 404)
    assert.lengthOf(ok(await B.get(A), 200), 0)
    assert.equal(
      (
        await B.post(`${A}/${v.id}/apply`, { titleId: tA, amount: '1', expectedVersion: v.version })
      ).status(),
      404
    )
  })
})
