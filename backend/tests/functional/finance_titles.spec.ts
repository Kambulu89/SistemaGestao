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
const owner = () => db.connection('owner')
const ok = (r: any, status = 201) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const code = (r: any) => r.body().error?.code
const paths = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.path)
const today = () => new Date().toISOString().slice(0, 10)
const plus = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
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
  const reader = await member(client, s, 'leitor_cart', ['finance.titles.read'])
  const manager = await member(client, s, 'gestor_cart', ['finance.titles.manage'])
  return {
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

test.group('Finanças | carteira de títulos (11.2)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('um título por origem (vendas, compras, salários), idempotente sob concorrência; antiguidade e contraparte partilhada', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const inv = await o.invoice('2') // 1 000 + 10 % = 1 100, vence em 30 dias
    // Duas consultas em simultâneo sincronizam: nunca há títulos duplicados.
    const both = await Promise.all([o.reader.get(T), o.reader.get(T)])
    assert.deepEqual(
      both.map((r) => r.status()),
      [200, 200]
    )
    const list = ok(await o.reader.get(T), 200)
    const counts = (
      await owner().rawQuery(
        `select origin_type, count(*)::int as n from finance_titles where tenant_id = ? group by 1 order by 1`,
        [o.tenant.id]
      )
    ).rows.map((x: any) => [x.origin_type, x.n])
    assert.deepEqual(counts, [
      ['PAYROLL_OBLIGATION', 2],
      ['PROCUREMENT_INVOICE', 2],
      ['SALES_INVOICE', 1],
    ])
    const by = (ref: string) => list.find((t: any) => t.originRef.startsWith(ref))
    const ft = by(inv.number)
    assert.deepInclude(ft, {
      kind: 'RECEIVABLE',
      originType: 'SALES_INVOICE',
      originId: inv.id,
      party: 'CLI-1 — Cliente Um',
      total: '1100.00',
      settled: '0.00',
      open: '1100.00',
      functionalOpen: '1100.00',
      status: 'OPEN',
      dueDate: plus(30),
      installments: 1,
    })
    assert.deepInclude(by('FF-77'), {
      kind: 'PAYABLE',
      open: '5000.00',
      status: 'OVERDUE',
      daysOverdue: 45,
      partnerId: o.partnerId,
    })
    assert.deepInclude(by('PS-QA · NET_PAY'), {
      kind: 'PAYABLE',
      originType: 'PAYROLL_OBLIGATION',
      party: 'Colaboradores — líquido a pagar',
      open: '300000.00',
      partnerId: null,
    })
    // Filtros: tipo, origem, estado, contraparte.
    assert.lengthOf(ok(await o.reader.get(`${T}?kind=RECEIVABLE`), 200), 1)
    assert.lengthOf(ok(await o.reader.get(`${T}?originType=PAYROLL_OBLIGATION`), 200), 2)
    assert.deepEqual(
      ok(await o.reader.get(`${T}?status=OVERDUE`), 200).map((t: any) => t.originRef),
      ['FF-77', 'FF-88']
    )
    assert.lengthOf(ok(await o.reader.get(`${T}?partnerId=${o.partnerId}`), 200), 3)
    // Antiguidade por entidade, tipo e moeda; posição líquida da contraparte que é cliente e fornecedor.
    const aging = ok(await o.reader.get(`${T}/aging?legalEntityId=${o.le.id}`), 200)
    const pay = aging.groups.find((g: any) => g.kind === 'PAYABLE')
    assert.deepInclude(pay, { titles: 3, open: '325000.00', functionalOpen: '325000.00' })
    assert.equal(pay.buckets.D31_60, '5000.00')
    assert.equal(pay.buckets.CURRENT, '320000.00')
    const rec = aging.groups.find((g: any) => g.kind === 'RECEIVABLE')
    assert.deepInclude(rec, { titles: 1, open: '1100.00' })
    assert.deepEqual(aging.partners, [
      {
        partnerId: o.partnerId,
        party: 'CLI-1 — Cliente Um',
        currency: 'AOA',
        receivable: '1100.00',
        payable: '5000.00',
        net: '-3900.00',
      },
    ])
    // Uma sincronização a mais não cria nada.
    assert.deepEqual(ok(await o.manager.post(`${T}/sync`, {}), 200), { created: 0, updated: 0 })
    assert.equal((await o.reader.post(`${T}/sync`, {})).status(), 403)

    // Âmbito por entidade: quem só lê a B vê só o título da B.
    const m = await memberWithRoles(client, o.s, [])
    const role = await createRole(client, o.s, 'leitor_b', ['finance.titles.read'])
    ok(
      await o.api.post(`/api/v1/members/${m.memberId}/roles`, {
        roleId: role.id,
        scopeType: 'LEGAL_ENTITY',
        scopeId: o.leB.id,
      }),
      200
    )
    const onlyB = as(client, m.session)
    assert.deepEqual(
      ok(await onlyB.get(T), 200).map((t: any) => t.originRef),
      ['FF-88']
    )
    assert.equal((await onlyB.get(`${T}/${ft.id}`)).status(), 404)
    assert.equal((await onlyB.get(`${T}?legalEntityId=${o.le.id}`)).status(), 404)
    const nobody = await member(client, o.s, 'sem_fin', ['sales.customers.read'])
    assert.equal((await nobody.get(T)).status(), 403)
    // Outra empresa: 404.
    const other = await tenantWithAdmin()
    const B = as(client, await signIn(client, other.admin.email, other.tenant.id))
    assert.equal((await B.get(`${T}/${ft.id}`)).status(), 404)
    assert.lengthOf(ok(await B.get(T), 200), 0)
  })

  test('consultar a carteira sem nada mudado não bloqueia títulos (leituras não esperam umas pelas outras)', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    await o.invoice('2')
    ok(await o.reader.get(T), 200)
    const title = (
      await owner().rawQuery(`select id from finance_titles where tenant_id = ? limit 1`, [
        o.tenant.id,
      ])
    ).rows[0] as any
    // Outra transacção segura a linha (como uma execução de pagamento em curso).
    const trx = await owner().transaction()
    try {
      await trx.rawQuery(`select id from finance_titles where id = ? for update`, [title.id])
      const started = Date.now()
      const r = await Promise.race([
        o.reader.get(T),
        new Promise((resolve) => setTimeout(() => resolve('BLOQUEADA'), 3000)),
      ])
      assert.notEqual(r, 'BLOQUEADA', 'a consulta ficou à espera do bloqueio')
      assert.equal((r as any).status(), 200)
      assert.isBelow(Date.now() - started, 3000)
    } finally {
      await trx.commit()
    }
  })

  test('liquidado e notas copiados das origens; prestações replaneadas com motivo e histórico; factos fixos', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const inv = await o.invoice('2') // 1 100
    let t = ok(await o.reader.get(`${T}?kind=RECEIVABLE`), 200)[0]
    // Replanear: validações (motivo, soma, ordem, antes da emissão), permissão e versão.
    const plan = (installments: any[], extra = {}) =>
      o.manager.post(`${T}/${t.id}/installments`, {
        expectedVersion: t.version,
        reason: 'Acordo de pagamento em três vezes',
        installments,
        ...extra,
      })
    assert.includeMembers(
      paths(await plan([{ dueDate: plus(10), amount: '100' }], { reason: '' })),
      ['reason', 'installments']
    )
    assert.include(
      paths(
        await plan([
          { dueDate: plus(20), amount: '550' },
          { dueDate: plus(10), amount: '550' },
        ])
      ),
      'installments.1.dueDate'
    )
    assert.include(
      paths(await plan([{ dueDate: o.ago(3), amount: '1100' }])),
      'installments.0.dueDate'
    )
    assert.equal(
      (
        await o.reader.post(`${T}/${t.id}/installments`, {
          expectedVersion: t.version,
          reason: 'xxxxxx',
          installments: [],
        })
      ).status(),
      403
    )
    const good = [
      { dueDate: plus(10), amount: '400' },
      { dueDate: plus(40), amount: '400' },
      { dueDate: plus(70), amount: '300' },
    ]
    const two = await Promise.all([plan(good), plan(good)])
    assert.deepEqual(two.map((r) => r.status()).sort(), [200, 409])
    t = two.find((r) => r.status() === 200)!.body().data
    assert.deepInclude(t, { planNo: 2, installments: 3, nextDue: plus(10), open: '1100.00' })
    assert.deepEqual(
      t.plans.map((p: any) => [p.planNo, p.installments.length, p.reason]),
      [
        [2, 3, 'Acordo de pagamento em três vezes'],
        [1, 1, null],
      ]
    )

    // Recebimento parcial confirmado nas Vendas: a carteira copia o liquidado e abate a primeira prestação.
    let rc = ok(
      await o.clerk.post(`${S}/receipts`, {
        requestKey: 'rec-cart-0001',
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        amount: '500',
        method: 'CASH',
        receivedDate: today(),
        allocations: [{ invoiceId: inv.id, amount: '500' }],
      })
    )
    rc = ok(
      await o.treasurer.post(`${S}/receipts/${rc.id}/confirm`, { expectedVersion: rc.version }),
      200
    )
    t = ok(await o.reader.get(`${T}/${t.id}`), 200)
    assert.deepInclude(t, { settled: '500.00', open: '600.00', nextDue: plus(40) })
    assert.deepEqual(
      t.schedule.map((s: any) => [s.seq, s.amount, s.paid, s.open]),
      [
        [1, '400.00', '400.00', '0.00'],
        [2, '400.00', '100.00', '300.00'],
        [3, '300.00', '0.00', '300.00'],
      ]
    )
    // Pago o resto: liquidado; já não se replaneia.
    rc = ok(
      await o.clerk.post(`${S}/receipts`, {
        requestKey: 'rec-cart-0002',
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        amount: '600',
        method: 'CASH',
        receivedDate: today(),
        allocations: [{ invoiceId: inv.id, amount: '600' }],
      })
    )
    ok(
      await o.treasurer.post(`${S}/receipts/${rc.id}/confirm`, { expectedVersion: rc.version }),
      200
    )
    t = ok(await o.reader.get(`${T}/${t.id}`), 200)
    assert.deepInclude(t, { status: 'SETTLED', open: '0.00', settled: '1100.00' })
    assert.isFalse(t.can.replan)
    assert.equal(
      code(
        await o.manager.post(`${T}/${t.id}/installments`, {
          expectedVersion: t.version,
          reason: 'Tarde demais',
          installments: [{ dueDate: plus(5), amount: '1100' }],
        })
      ),
      'TITLE_SETTLED'
    )
    assert.lengthOf(ok(await o.reader.get(`${T}?status=SETTLED`), 200), 1)

    // Factos da origem e planos são fixos na base.
    for (const sql of [
      `update finance_titles set amount = 1 where id = ?`,
      `update finance_titles set due_date = due_date + 1 where id = ?`,
      `delete from finance_titles where id = ?`,
      `update finance_title_installments set amount = 1 where title_id = ?`,
      `delete from finance_title_installments where title_id = ?`,
    ]) {
      let refused = false
      try {
        await owner().rawQuery(sql, [t.id])
      } catch {
        refused = true
      }
      assert.isTrue(refused, sql)
    }
    // Replaneamento auditado.
    const audits = (
      await owner().rawQuery(
        `select count(*)::int as n from audit_events where tenant_id = ? and action = 'finance_title.replanned'`,
        [o.tenant.id]
      )
    ).rows[0].n
    assert.equal(audits, 1)
  })
})
