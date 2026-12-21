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
const codes = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.code)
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
const key = () => `cob-${Date.now()}-${++seq}`
const CP = '/api/v1/finance/collection-policies'
const CA = '/api/v1/finance/collection-actions'
const C = '/api/v1/finance/collections'

test.group('Finanças | crédito e cobrança (11.8)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('política versionada aprovada por outra pessoa; juros e desconto calculados; acções por níveis', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const manager = await member(client, o.s, 'cobra_gere', ['finance.collections.manage'])
    const approver = await member(client, o.s, 'cobra_aprova', ['finance.collections.approve'])
    const both = await member(client, o.s, 'cobra_ambos', [
      'finance.collections.manage',
      'finance.collections.approve',
    ])
    const reader = await member(client, o.s, 'cobra_le', ['finance.collections.read'])
    // Factura de 550 de há 70 dias (vence aos 30: 40 dias de atraso) e outra de hoje.
    const invoiceOn = async (date: string) => {
      let i = ok(
        await o.clerk.post(`${S}/invoices`, {
          legalEntityId: o.le.id,
          customerId: o.c1.id,
          invoiceDate: date,
          documentKind: 'INVOICE',
          lines: [{ productId: o.sv.id, quantity: '1', taxCodeIds: [o.t10.id] }],
        })
      )
      i = ok(await o.clerk.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }), 200)
      return i
    }
    const old = await invoiceOn(o.ago(70))
    const fresh = await invoiceOn(today())

    // Política: validações, rascunho alterável, submissão, segregação na aprovação.
    const policy = {
      legalEntityId: o.le.id,
      validFrom: o.ago(365),
      interestRate: '12',
      dayCount: 365,
      graceDays: 5,
      discountRate: '2',
      discountDays: 10,
      source: 'Condições gerais de venda (teste)',
      levels: [
        { days: 1, action: 'REMINDER' },
        { days: 30, action: 'CALL', instructions: 'Ligar ao responsável' },
        { days: 60, action: 'LETTER' },
      ],
    }
    assert.include(
      codes(await manager.post(CP, { ...policy, levels: [{ days: 5, action: 'X' }] })),
      'INVALID'
    )
    assert.equal((await reader.post(CP, policy)).status(), 403)
    let v = ok(await manager.post(CP, { ...policy, interestRate: '10' }))
    v = ok(await manager.patch(`${CP}/${v.id}`, { ...policy, expectedVersion: v.version }), 200)
    assert.deepInclude(v, { status: 'DRAFT', interestRate: '12.0000' })
    // Sem versão aprovada, nada se calcula.
    let pf = ok(await reader.get(`${C}?legalEntityId=${o.le.id}`), 200)
    assert.isNull(pf.items.find((x: any) => x.title.originId === old.id).interest)
    v = ok(await manager.post(`${CP}/${v.id}/submit`, { expectedVersion: v.version }), 200)
    assert.equal(
      code(await manager.patch(`${CP}/${v.id}`, { ...policy, expectedVersion: v.version })),
      'INVALID_STATE'
    )
    assert.equal(
      (await manager.post(`${CP}/${v.id}/approve`, { expectedVersion: v.version })).status(),
      403
    )
    let own = ok(await both.post(CP, { ...policy, validFrom: o.ago(10) }))
    own = ok(await both.post(`${CP}/${own.id}/submit`, { expectedVersion: own.version }), 200)
    assert.equal(
      code(await both.post(`${CP}/${own.id}/approve`, { expectedVersion: own.version })),
      'SELF_APPROVAL'
    )
    assert.include(
      codes(
        await approver.post(`${CP}/${own.id}/reject`, { expectedVersion: own.version, reason: 'x' })
      ),
      'REQUIRED'
    )
    own = ok(
      await approver.post(`${CP}/${own.id}/reject`, {
        expectedVersion: own.version,
        reason: 'Data errada',
      }),
      200
    )
    assert.equal(own.status, 'REJECTED')
    v = ok(await approver.post(`${CP}/${v.id}/approve`, { expectedVersion: v.version }), 200)
    assert.equal(v.status, 'APPROVED')
    // Outra aprovada com a mesma data: recusada; aprovada é fixa na base.
    let dup = ok(await manager.post(CP, policy))
    dup = ok(await manager.post(`${CP}/${dup.id}/submit`, { expectedVersion: dup.version }), 200)
    assert.equal(
      code(await approver.post(`${CP}/${dup.id}/approve`, { expectedVersion: dup.version })),
      'VERSION_EXISTS'
    )
    await assert.rejects(
      () =>
        owner().rawQuery(
          `update finance_collection_policy_versions set interest_rate = 50 where id = ?`,
          [v.id]
        ),
      /POLICY_FIXED/
    )
    const list = ok(await reader.get(`${CP}?legalEntityId=${o.le.id}`), 200)
    assert.isTrue(list.find((x: any) => x.id === v.id).inForce)

    // Carteira: juros de 550 × 12 % × 35/365 = 6,33; nível 2 (chamada); a factura de hoje tem desconto de 11,00.
    pf = ok(await reader.get(`${C}?legalEntityId=${o.le.id}`), 200)
    const a = pf.items.find((x: any) => x.title.originId === old.id)
    const b = pf.items.find((x: any) => x.title.originId === fresh.id)
    assert.deepInclude(a, { interest: '6.33', discount: null })
    assert.equal(a.title.daysOverdue, 40)
    assert.deepEqual(a.level, { no: 2, days: 30, action: 'CALL' })
    assert.deepInclude(b, { interest: '0.00', level: null })
    assert.equal(b.discount.amount, '11.00')
    assert.lengthOf(
      ok(await reader.get(`${C}?legalEntityId=${o.le.id}&overdue=true`), 200).items,
      1
    )
    // Os juros não se cobram: a factura continua com o mesmo em aberto.
    assert.equal(a.title.open, '550.00')

    // Acções: geradas pelos níveis atingidos, uma por título e nível, idempotente e em paralelo.
    assert.equal((await reader.post(`${C}/generate`, { legalEntityId: o.le.id })).status(), 403)
    const runs = await Promise.all(
      [1, 2].map(() => manager.post(`${C}/generate`, { legalEntityId: o.le.id }))
    )
    assert.sameMembers(
      runs.map((r) => r.body().data.created),
      [2, 0]
    )
    assert.deepEqual(ok(await manager.post(`${C}/generate`, { legalEntityId: o.le.id }), 200), {
      created: 0,
      cancelled: 0,
    })
    let acts = ok(await reader.get(`${CA}?status=OPEN`), 200)
    assert.deepEqual(
      acts.map((x: any) => [x.levelNo, x.action, x.title.originRef === a.title.originRef]),
      [
        [1, 'REMINDER', true],
        [2, 'CALL', true],
      ]
    )
    assert.equal(acts[1].instructions, 'Ligar ao responsável')
    // Registar: com resultado; fechada é fixa.
    assert.include(
      codes(
        await manager.post(`${CA}/${acts[0].id}/done`, {
          expectedVersion: acts[0].version,
          result: '',
        })
      ),
      'REQUIRED'
    )
    const done = ok(
      await manager.post(`${CA}/${acts[0].id}/done`, {
        expectedVersion: acts[0].version,
        result: 'Lembrete enviado por email',
      }),
      200
    )
    assert.deepInclude(done, { status: 'DONE', result: 'Lembrete enviado por email' })
    assert.equal(
      code(
        await manager.post(`${CA}/${acts[0].id}/cancel`, {
          expectedVersion: done.version,
          result: 'Engano',
        })
      ),
      'INVALID_STATE'
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_collection_actions set result = 'x' where id = ?`, [
          done.id,
        ]),
      /ACTION_FIXED/
    )

    // A factura paga: a acção que faltava é cancelada na geração seguinte.
    let p = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'IN',
        method: 'TRANSFER',
        reference: 'TRF-COB-1',
        valueDate: today(),
        amount: '550',
        allocations: [{ titleId: a.title.id, amount: '550' }],
      })
    )
    p = ok(await o.executor.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version }), 200)
    assert.deepEqual(ok(await manager.post(`${C}/generate`, { legalEntityId: o.le.id }), 200), {
      created: 0,
      cancelled: 1,
    })
    acts = ok(await reader.get(CA), 200)
    assert.sameMembers(
      acts.map((x: any) => x.status),
      ['DONE', 'CANCELLED']
    )

    // Âmbito e outra empresa.
    const other = await tenantWithAdmin()
    const so = await signIn(client, other.admin.email, other.tenant.id)
    const B = as(client, so)
    assert.equal((await B.get(`${CP}/${v.id}`)).status(), 404)
    assert.equal((await B.get(`${C}?legalEntityId=${o.le.id}`)).status(), 404)
    assert.lengthOf(ok(await B.get(CA), 200), 0)
    assert.equal(
      (
        await B.post(`${CA}/${acts[0].id}/done`, { expectedVersion: 1, result: 'Outra empresa' })
      ).status(),
      404
    )
  })
})
