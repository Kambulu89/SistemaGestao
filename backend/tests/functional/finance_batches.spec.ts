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
const BT = '/api/v1/finance/batches'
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
  // Quem prepara também tem aprovar/executar, para provar que não aprova nem executa o que preparou.
  const preparer = await member(client, s, 'prep_lote', [
    'finance.batches.manage',
    'finance.batches.approve',
    'finance.batches.execute',
    'finance.payments.manage',
    'finance.titles.read',
  ])
  const approver = await member(client, s, 'aprova_lote', ['finance.batches.approve'])
  const executor = await member(client, s, 'exec_lote', [
    'finance.batches.execute',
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
    approver,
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
const key = () => `lote-${Date.now()}-${++seq}`

test.group('Finanças | lotes de pagamento (11.4)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('lote: rascunho → submetido → aprovado por outra pessoa → executado; um título num só lote activo', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const pay = await o.titles('PAYABLE')
    const ff = pay.find((t: any) => t.originRef === 'FF-77') // 5 000
    const irt = pay.find((t: any) => t.originRef === 'PS-QA · IRT') // 20 000
    const ffB = (await o.api.get(`${T}?kind=PAYABLE&legalEntityId=${o.leB.id}`)).body().data[0]
    const rec = await o.invoice('1')
    const recTitle = (await o.titles('RECEIVABLE')).find((t: any) => t.originId === rec.id)
    const body = {
      requestKey: 'lote-semana-0001',
      accountId: o.bk.id,
      method: 'TRANSFER',
      valueDate: today(),
      reference: 'ORD-001',
    }
    // Criar: validações, permissão, idempotência.
    assert.includeMembers(paths(await o.preparer.post(BT, {})), [
      'requestKey',
      'accountId',
      'method',
      'valueDate',
      'reference',
    ])
    assert.include(
      paths(await o.preparer.post(BT, { ...body, requestKey: key(), method: 'CASH' })),
      'method'
    )
    assert.equal((await o.approver.post(BT, { ...body, requestKey: key() })).status(), 403)
    const opts = ok(await o.preparer.get(`${BT}/options`), 200)
    assert.includeMembers(
      opts.accounts.map((x: any) => x.id),
      [o.bk.id]
    )
    let b = ok(await o.preparer.post(BT, body))
    const cand = ok(await o.preparer.get(`${BT}/${b.id}/candidates`), 200)
    assert.includeMembers(
      cand.map((x: any) => x.id),
      [ff.id, irt.id]
    )
    assert.notInclude(
      cand.map((x: any) => x.id),
      recTitle.id
    )
    assert.equal((await o.approver.get(`${BT}/${b.id}/candidates`)).status(), 403)
    assert.equal(ok(await o.preparer.post(BT, body)).id, b.id)
    assert.equal(
      code(await o.preparer.post(BT, { ...body, reference: 'OUTRA' })),
      'IDEMPOTENCY_MISMATCH'
    )
    assert.deepInclude(b, { status: 'DRAFT', linesCount: 0, total: '0.00', currency: 'AOA' })
    // Instruções: só a pagar, da entidade, na moeda, até ao em aberto.
    const add = (batch: any, instructions: any[]) =>
      o.preparer.post(`${BT}/${batch.id}/instructions`, {
        expectedVersion: batch.version,
        instructions,
      })
    assert.include(
      paths(await add(b, [{ titleId: ff.id, amount: '6000' }])),
      'instructions.0.amount'
    )
    assert.include(
      paths(await add(b, [{ titleId: recTitle.id, amount: '10' }])),
      'instructions.0.titleId'
    )
    assert.include(
      paths(await add(b, [{ titleId: ffB.id, amount: '10' }])),
      'instructions.0.titleId'
    )
    b = ok(
      await add(b, [
        { titleId: ff.id, amount: '3000' },
        { titleId: irt.id, amount: '5000' },
      ]),
      200
    )
    assert.deepInclude(b, { linesCount: 2, total: '8000.00' })
    // Sem duplicar: o mesmo título noutro lote activo é recusado; dois lotes a pedi-lo ao mesmo tempo, só um.
    let b2 = ok(await o.preparer.post(BT, { ...body, requestKey: key(), reference: 'ORD-002' }))
    assert.equal(code(await add(b2, [{ titleId: ff.id, amount: '100' }])), 'TITLE_IN_BATCH')
    const marked = ok(await o.preparer.get(`${BT}/${b2.id}/candidates`), 200)
    assert.equal(marked.find((x: any) => x.id === ff.id).inBatch, 'ORD-001')
    b = ok(
      await o.preparer.post(`${BT}/${b.id}/instructions/${ff.id}/remove`, {
        expectedVersion: b.version,
      }),
      200
    )
    let b3 = ok(await o.preparer.post(BT, { ...body, requestKey: key(), reference: 'ORD-003' }))
    const race = await Promise.all([
      add(b, [{ titleId: ff.id, amount: '3000' }]),
      add(b2, [{ titleId: ff.id, amount: '3000' }]),
    ])
    assert.deepEqual(race.map((r) => r.status()).sort(), [200, 409])
    // Garante que é o primeiro lote que leva o título (para o resto do teste).
    if (race[1].status() === 200) {
      b2 = race[1].body().data
      b2 = ok(
        await o.preparer.post(`${BT}/${b2.id}/instructions/${ff.id}/remove`, {
          expectedVersion: b2.version,
        }),
        200
      )
      b = ok(await o.api.get(`${BT}/${b.id}`), 200)
      b = ok(await add(b, [{ titleId: ff.id, amount: '3000' }]), 200)
    } else b = race[0].body().data
    assert.deepInclude(b, { linesCount: 2, total: '8000.00' })
    ok(
      await o.preparer.post(`${BT}/${b3.id}/cancel`, {
        expectedVersion: b3.version,
        reason: 'Não era preciso',
      }),
      200
    )
    assert.lengthOf(ok(await o.api.get(`${BT}?q=ORD-00`), 200), 3)
    assert.deepEqual(
      ok(await o.api.get(`${BT}?q=ord-003&status=CANCELLED`), 200).map((x: any) => x.reference),
      ['ORD-003']
    )

    // Submeter: fica fixo; aprovar só outra pessoa; aprovações em simultâneo: uma passa.
    b = ok(await o.preparer.post(`${BT}/${b.id}/submit`, { expectedVersion: b.version }), 200)
    assert.equal(b.status, 'SUBMITTED')
    assert.equal(code(await add(b, [{ titleId: irt.id, amount: '1' }])), 'INVALID_STATE')
    assert.equal(
      code(await o.preparer.post(`${BT}/${b.id}/approve`, { expectedVersion: b.version })),
      'SELF_APPROVAL'
    )
    assert.equal(
      (await o.executor.post(`${BT}/${b.id}/approve`, { expectedVersion: b.version })).status(),
      403
    )
    const ap = await Promise.all(
      [1, 2].map(() => o.approver.post(`${BT}/${b.id}/approve`, { expectedVersion: b.version }))
    )
    assert.deepEqual(ap.map((r) => r.status()).sort(), [200, 409])
    b = ap.find((r) => r.status() === 200)!.body().data
    // Aprovado ≠ executado: nada foi pago.
    assert.equal(b.status, 'APPROVED')
    assert.equal(await o.balance(o.bk.id), '10000.00')
    assert.equal(ok(await o.reader.get(`${T}/${ff.id}`), 200).open, '5000.00')
    // Executar: nunca quem preparou; só com a permissão; em simultâneo, uma vez.
    assert.equal(
      code(await o.preparer.post(`${BT}/${b.id}/execute`, { expectedVersion: b.version })),
      'SELF_EXECUTION'
    )
    assert.equal(
      (await o.approver.post(`${BT}/${b.id}/execute`, { expectedVersion: b.version })).status(),
      403
    )
    const ex = await Promise.all(
      [1, 2].map(() => o.executor.post(`${BT}/${b.id}/execute`, { expectedVersion: b.version }))
    )
    assert.deepEqual(ex.map((r) => r.status()).sort(), [200, 409])
    b = ex.find((r) => r.status() === 200)!.body().data
    assert.deepInclude(b, { status: 'EXECUTED', executedCount: 2, failedCount: 0 })
    assert.isTrue(b.instructions.every((i: any) => i.status === 'EXECUTED' && i.paymentId))
    // Um pagamento por contraparte (fornecedor e IRT), liquidados nas origens; a conta move-se uma vez por pagamento.
    const pays = [...new Set(b.instructions.map((i: any) => i.paymentId))] as string[]
    assert.lengthOf(pays, 2)
    for (const pid of pays) {
      const p = ok(await o.api.get(`${P}/${pid}`), 200)
      assert.deepInclude(p, { status: 'CONFIRMED', direction: 'OUT' })
    }
    const who = (
      await owner().rawQuery(
        `select bool_and(p.created_by = b.created_by and p.confirmed_by = b.executed_by) as ok from finance_payments p, finance_payment_batches b
          where b.id = ? and p.id = any(?::uuid[])`,
        [b.id, pays]
      )
    ).rows[0].ok
    assert.isTrue(who)
    assert.equal(await o.balance(o.bk.id), '2000.00')
    assert.equal(ok(await o.reader.get(`${T}/${ff.id}`), 200).open, '2000.00')
    assert.equal(ok(await o.reader.get(`${T}/${irt.id}`), 200).open, '15000.00')
    const paid = (
      await owner().rawQuery(
        `select paid_amount::text as p from procurement_payables where id = ?`,
        [ff.originId]
      )
    ).rows[0].p
    assert.equal(paid, '3000.00')
    // Executado é fixo na base; o título fica livre para outro lote.
    for (const sql of [
      `update finance_payment_batches set total = 1 where id = ?`,
      `update finance_payment_batches set status = 'CANCELLED' where id = ?`,
      `delete from finance_payment_instructions where batch_id = ?`,
    ]) {
      let refused = false
      try {
        await owner().rawQuery(sql, [b.id])
      } catch {
        refused = true
      }
      assert.isTrue(refused, sql)
    }
    b2 = ok(await o.api.get(`${BT}/${b2.id}`), 200)
    b2 = ok(await add(b2, [{ titleId: ff.id, amount: '2000' }]), 200)
    assert.equal(b2.total, '2000.00')
  })

  test('saldo para o lote todo, execução parcial com motivo, rejeição e cancelamento libertam os títulos; âmbito', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const pay = await o.titles('PAYABLE')
    const ff = pay.find((t: any) => t.originRef === 'FF-77')
    const irt = pay.find((t: any) => t.originRef === 'PS-QA · IRT')
    const net = pay.find((t: any) => t.originRef === 'PS-QA · NET_PAY')
    const batch = async (reference: string, instructions: any[]) => {
      let b = ok(
        await o.preparer.post(BT, {
          requestKey: key(),
          accountId: o.bk.id,
          method: 'TRANSFER',
          valueDate: today(),
          reference,
        })
      )
      b = ok(
        await o.preparer.post(`${BT}/${b.id}/instructions`, {
          expectedVersion: b.version,
          instructions,
        }),
        200
      )
      return ok(await o.preparer.post(`${BT}/${b.id}/submit`, { expectedVersion: b.version }), 200)
    }
    // Saldo: 300 000 de salários numa conta com 10 000 — a execução não começa.
    let big = await batch('ORD-SAL', [{ titleId: net.id, amount: '300000' }])
    big = ok(
      await o.approver.post(`${BT}/${big.id}/approve`, { expectedVersion: big.version }),
      200
    )
    assert.equal(
      code(await o.executor.post(`${BT}/${big.id}/execute`, { expectedVersion: big.version })),
      'INSUFFICIENT_FUNDS'
    )
    assert.include(
      paths(await o.preparer.post(`${BT}/${big.id}/cancel`, { expectedVersion: big.version })),
      'reason'
    )
    big = ok(
      await o.preparer.post(`${BT}/${big.id}/cancel`, {
        expectedVersion: big.version,
        reason: 'Sem saldo este mês',
      }),
      200
    )
    assert.equal(big.status, 'CANCELLED')

    // Execução parcial: entre a aprovação e a execução parte do fornecedor foi paga por outro lado; essa linha falha com o
    // motivo, a do IRT é paga.
    let b = await batch('ORD-MIX', [
      { titleId: ff.id, amount: '5000' },
      { titleId: irt.id, amount: '1000' },
    ])
    b = ok(await o.approver.post(`${BT}/${b.id}/approve`, { expectedVersion: b.version }), 200)
    let p = ok(
      await o.api.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'OUT',
        method: 'TRANSFER',
        reference: 'PAG-AVULSO',
        valueDate: today(),
        amount: '3000',
        allocations: [{ titleId: ff.id, amount: '3000' }],
      })
    )
    p = ok(await o.executor.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version }), 200)
    assert.equal(await o.balance(o.bk.id), '7000.00')
    b = ok(await o.executor.post(`${BT}/${b.id}/execute`, { expectedVersion: b.version }), 200)
    assert.deepInclude(b, { status: 'EXECUTED', executedCount: 1, failedCount: 1 })
    const failed = b.instructions.find((i: any) => i.status === 'FAILED')
    assert.equal(failed.originRef, 'FF-77')
    assert.match(failed.error, /em aberto/)
    assert.isNull(failed.paymentId)
    assert.equal(await o.balance(o.bk.id), '6000.00')
    assert.equal(ok(await o.reader.get(`${T}/${ff.id}`), 200).open, '2000.00')
    assert.equal(ok(await o.reader.get(`${T}/${irt.id}`), 200).open, '19000.00')

    // Rejeitar (com motivo) liberta o título para outro lote.
    let r = await batch('ORD-REJ', [{ titleId: irt.id, amount: '500' }])
    assert.include(
      paths(await o.approver.post(`${BT}/${r.id}/reject`, { expectedVersion: r.version })),
      'reason'
    )
    r = ok(
      await o.approver.post(`${BT}/${r.id}/reject`, {
        expectedVersion: r.version,
        reason: 'Pagar só no fim do mês',
      }),
      200
    )
    assert.deepInclude(r, { status: 'REJECTED', decisionReason: 'Pagar só no fim do mês' })
    assert.equal(
      code(await o.approver.post(`${BT}/${r.id}/approve`, { expectedVersion: r.version })),
      'INVALID_STATE'
    )
    const again = await batch('ORD-NOVA', [{ titleId: irt.id, amount: '500' }])
    assert.equal(again.status, 'SUBMITTED')

    // Âmbito: só a entidade B não vê os lotes da A; sem permissão 403; outra empresa 404.
    const m = await memberWithRoles(client, o.s, [])
    const role = await createRole(client, o.s, 'lotes_b', [
      'finance.batches.read',
      'finance.batches.approve',
    ])
    ok(
      await o.api.post(`/api/v1/members/${m.memberId}/roles`, {
        roleId: role.id,
        scopeType: 'LEGAL_ENTITY',
        scopeId: o.leB.id,
      }),
      200
    )
    const onlyB = as(client, m.session)
    assert.lengthOf(ok(await onlyB.get(BT), 200), 0)
    assert.equal((await onlyB.get(`${BT}/${again.id}`)).status(), 404)
    assert.equal(
      (await onlyB.post(`${BT}/${again.id}/approve`, { expectedVersion: again.version })).status(),
      404
    )
    const nobody = await member(client, o.s, 'sem_lotes', ['sales.customers.read'])
    assert.equal((await nobody.get(BT)).status(), 403)
    const other = await tenantWithAdmin()
    const B = as(client, await signIn(client, other.admin.email, other.tenant.id))
    assert.equal((await B.get(`${BT}/${again.id}`)).status(), 404)
    assert.lengthOf(ok(await B.get(BT), 200), 0)
  })
})
