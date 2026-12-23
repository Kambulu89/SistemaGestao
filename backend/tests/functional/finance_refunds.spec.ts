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
    ['CREDIT_NOTE', 'NC', 'NC A/'],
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
const key = () => `reb-${Date.now()}-${++seq}`
const N = `${S}/notes`
const RF = '/api/v1/finance/refunds'

test.group('Finanças | reembolsos ao cliente pagos pelas Finanças (11.7b)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('crédito de nota e adiantamento: registo nas Vendas, pagamento pelas Finanças por outra pessoa', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const noter = await member(client, o.s, 'notas_reb', ['sales.notes.manage'])
    const issuer = await member(client, o.s, 'emite_reb', ['sales.notes.issue'])
    const both = await member(client, o.s, 'regista_paga', [
      'sales.receipts.manage',
      'finance.payments.confirm',
    ])
    // Recebimento de 1 000 pelas Finanças: 550 à factura e 450 de adiantamento.
    const a = await o.invoice('1')
    const ta = (await o.titles('RECEIVABLE')).find((t: any) => t.originId === a.id)
    let p = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'IN',
        method: 'TRANSFER',
        reference: 'TRF-REB-1',
        valueDate: today(),
        amount: '1000',
        acceptAdvance: true,
        allocations: [{ titleId: ta.id, amount: '550' }],
      })
    )
    p = ok(await o.executor.post(`${P}/${p.id}/confirm`, { expectedVersion: p.version }), 200)
    const receiptId = p.allocations[0].originSettlementId
    assert.equal(await o.balance(o.bk.id), '11000.00')
    // Nota de crédito de 200 + imposto sobre a factura paga: 220 de crédito disponível.
    let nc = ok(
      await noter.post(N, {
        kind: 'CREDIT',
        invoiceId: a.id,
        reasonCode: 'PRICE_CORRECTION',
        reason: 'Preço acordado era inferior',
        noteDate: today(),
        lines: [{ invoiceLineId: a.lines[0].id, mode: 'VALUE', amount: '200' }],
      })
    )
    nc = ok(await issuer.post(`${N}/${nc.id}/issue`, { expectedVersion: nc.version }), 200)
    assert.equal(nc.availableCredit, '220.00')
    // A entidade passa a liquidar nas Finanças.
    ok(
      await o.api.put(`${F}/settings/${o.le.id}`, {
        expectedVersion: 0,
        settlementInFinance: true,
      }),
      200
    )

    // Registo nas Vendas: crédito da nota e adiantamento por usar (reserva o adiantamento).
    nc = ok(
      await o.clerk.post(`${N}/${nc.id}/refunds`, {
        requestKey: key(),
        amount: '220',
        method: 'TRANSFER',
        reference: 'DEV-NC-1',
        refundDate: today(),
        bankAccountId: o.bank.id,
      })
    )
    const noteRefund = nc.refunds[0]
    const advBody = {
      requestKey: 'reb-adiant-0001',
      amount: '450',
      method: 'TRANSFER',
      reference: 'DEV-AD-1',
      refundDate: today(),
    }
    assert.equal(
      code(
        await o.clerk.post(`${S}/receipts/${receiptId}/refunds`, { ...advBody, amount: '450.01' })
      ),
      'OVER_REFUND'
    )
    let rc = ok(await o.clerk.post(`${S}/receipts/${receiptId}/refunds`, advBody))
    assert.equal(
      ok(await o.clerk.post(`${S}/receipts/${receiptId}/refunds`, advBody)).refunds.length,
      1
    )
    assert.deepEqual([rc.pendingRefunds, rc.can.applyAdvance], ['450.00', false])
    const advRefund = rc.refunds[0]
    // O pendente reserva o adiantamento: não se aplica a outra factura.
    const b = await o.invoice('1')
    assert.equal(
      code(
        await o.clerk.post(`${S}/receipts/${receiptId}/apply-advance`, {
          expectedVersion: rc.version,
          invoiceId: b.id,
          amount: '1',
        })
      ),
      'OVER_ADVANCE'
    )

    // Nas Vendas, a confirmação directa é recusada nesta entidade.
    assert.equal(
      code(
        await o.treasurer.post(`${S}/refunds/${noteRefund.id}/confirm`, {
          expectedVersion: noteRefund.version,
        })
      ),
      'SETTLEMENT_IN_FINANCE'
    )

    // Nas Finanças: lista com as contas possíveis; só quem confirma pagamentos e não registou executa.
    assert.equal((await o.clerk.get(RF)).status(), 403)
    let list = ok(await o.executor.get(RF), 200)
    assert.sameMembers(
      list.map((x: any) =>
        [x.origin.kind, x.amount, x.can.execute, x.accounts.map((c: any) => c.code).join()].join(
          '|'
        )
      ),
      ['CREDIT_NOTE|220.00|true|BCO', 'ADVANCE|450.00|true|BCO']
    )
    assert.isFalse(ok(await o.preparer.get(RF), 200)[0].can.execute)
    assert.equal(
      (
        await o.preparer.post(`${RF}/${noteRefund.id}/execute`, {
          accountId: o.bk.id,
          expectedVersion: noteRefund.version,
        })
      ).status(),
      403
    )
    assert.equal(
      code(
        await o.executor.post(`${RF}/${noteRefund.id}/execute`, {
          accountId: o.cx.id,
          expectedVersion: noteRefund.version,
        })
      ),
      'ACCOUNT_KIND'
    )
    const done = ok(
      await o.executor.post(`${RF}/${noteRefund.id}/execute`, {
        accountId: o.bk.id,
        expectedVersion: noteRefund.version,
      }),
      200
    )
    assert.equal(await o.balance(o.bk.id), '10780.00')
    nc = ok(await o.api.get(`${N}/${nc.id}`), 200)
    assert.deepEqual(
      [nc.refundedTotal, nc.refunds[0].status, nc.availableCredit],
      ['220.00', 'CONFIRMED', '0.00']
    )
    const fp = ok(await o.executor.get(`${P}/${done.paymentId}`), 200)
    assert.deepInclude(fp, { direction: 'OUT', status: 'CONFIRMED', amount: '220.00' })
    assert.isFalse(fp.canRequestReversal)
    assert.equal(
      code(
        await o.preparer.post(`${P}/${done.paymentId}/reversal`, {
          requestKey: key(),
          reason: 'Teste de estorno',
        })
      ),
      'REFUND_PAYMENT'
    )
    const tx = ok(await o.api.get(`${F}/transactions/${done.treasuryTransactionId}`), 200)
    assert.deepInclude(tx, {
      kind: 'SETTLEMENT',
      direction: 'OUT',
      amount: '220.00',
      status: 'CONFIRMED',
    })

    // Adiantamento: duas execuções em simultâneo, uma passa.
    const runs = await Promise.all(
      [1, 2].map(() =>
        o.executor.post(`${RF}/${advRefund.id}/execute`, {
          accountId: o.bk.id,
          expectedVersion: advRefund.version,
        })
      )
    )
    assert.deepEqual(runs.map((r) => r.status()).sort(), [200, 409])
    assert.equal(await o.balance(o.bk.id), '10330.00')
    rc = ok(await o.api.get(`${S}/receipts/${receiptId}`), 200)
    assert.deepEqual(
      [rc.advanceRefunded, rc.advanceRemaining, rc.refunds[0].status],
      ['450.00', '0.00', 'CONFIRMED']
    )
    const events = (
      await owner().rawQuery(
        `select count(*)::int as n from sales_accounting_events where document_type = 'REFUND'`
      )
    ).rows[0].n
    assert.equal(events, 2)
    // Um recebimento cujo adiantamento foi reembolsado não se estorna.
    assert.equal(
      code(
        await o.preparer.post(`${P}/${p.id}/reversal`, {
          requestKey: key(),
          reason: 'Teste de estorno',
        })
      ),
      'ADVANCE_USED'
    )
    // Fixo na base: o reembolsado não desce; um pagamento por reembolso.
    await assert.rejects(
      () =>
        owner().rawQuery(`update sales_receipts set advance_refunded = 0 where id = ?`, [
          receiptId,
        ]),
      /RECEIPT_FIXED/
    )
    assert.lengthOf(ok(await o.executor.get(RF), 200), 0)

    // Quem registou um reembolso não o paga.
    const c = await o.invoice('1')
    const tc = (await o.titles('RECEIVABLE')).find((t: any) => t.originId === c.id)
    let p2 = ok(
      await o.preparer.post(P, {
        requestKey: key(),
        accountId: o.bk.id,
        direction: 'IN',
        method: 'TRANSFER',
        reference: 'TRF-REB-2',
        valueDate: today(),
        amount: '600',
        acceptAdvance: true,
        allocations: [{ titleId: tc.id, amount: '550' }],
      })
    )
    p2 = ok(await o.executor.post(`${P}/${p2.id}/confirm`, { expectedVersion: p2.version }), 200)
    const r2 = ok(
      await both.post(`${S}/receipts/${p2.allocations[0].originSettlementId}/refunds`, {
        ...advBody,
        requestKey: key(),
        amount: '50',
      })
    )
    const own = r2.refunds[0]
    assert.equal(
      code(
        await both.post(`${RF}/${own.id}/execute`, {
          accountId: o.bk.id,
          expectedVersion: own.version,
        })
      ),
      'SELF_CONFIRMATION'
    )
    // Quem registou anula-o nas Vendas, com motivo.
    ok(
      await both.post(`${S}/refunds/${own.id}/cancel`, {
        expectedVersion: own.version,
        reason: 'Registo de teste',
      }),
      200
    )
    assert.lengthOf(ok(await o.executor.get(RF), 200), 0)

    // Outra empresa.
    const other = await tenantWithAdmin()
    const so = await signIn(client, other.admin.email, other.tenant.id)
    const B = as(client, so)
    assert.lengthOf(ok(await B.get(RF), 200), 0)
    assert.equal(
      (
        await B.post(`${RF}/${own.id}/execute`, { accountId: o.bk.id, expectedVersion: 1 })
      ).status(),
      404
    )
  })
})
