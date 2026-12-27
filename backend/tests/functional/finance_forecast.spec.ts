import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { cleanDatabase } from '#tests/support/fixtures'
import { ok } from '#tests/support/accounting'
import { A, BG, code, day, member, ORG, owner, setup, today, V } from '#tests/support/budget_flow'

/*
 * Previsão de tesouraria — base (11.10a): saldo real inicial, cinco níveis de fontes sem dupla contagem (lote parcial,
 * ordem parcialmente facturada, orçamento residual), vencidos com e sem promessa, moeda estrangeira e itens sem taxa,
 * contas sem efeito em caixa, isolamento e permissões. Nada é gravado pela previsão.
 */

const F = '/api/v1/finance/forecast'
type X = Awaited<ReturnType<typeof setup>>

const row = (r: any, category: string) => r.rows.find((x: any) => x.category === category)
const items = async (x: X, q: string) =>
  ok(await x.api.get(`${F}/items?legalEntityId=${x.le.id}&${q}`), 200)

async function cashAccount(x: X, accountCode: string, currency: string, balance: string) {
  await owner().rawQuery(
    `insert into financial_accounts (tenant_id, legal_entity_id, kind, code, name, currency, balance)
     values (?, ?, 'CASH', ?, ?, ?, ?)`,
    [x.s.tenantId, x.le.id, accountCode, `Caixa ${accountCode}`, currency, balance]
  )
}

async function title(
  x: X,
  kind: 'RECEIVABLE' | 'PAYABLE',
  originType: string,
  ref: string,
  due: string,
  amount: string
) {
  const originId = randomUUID()
  await owner().rawQuery(
    `insert into finance_titles (tenant_id, legal_entity_id, kind, origin_type, origin_id, origin_ref, party_label,
        issue_date, due_date, currency, amount)
     values (?, ?, ?, ?, ?, ?, 'Terceiro', least(?::date, current_date), ?, 'AOA', ?)`,
    [x.s.tenantId, x.le.id, kind, originType, originId, ref, due, due, amount]
  )
  return originId
}

test.group('finanças | previsão de tesouraria base (11.10a)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('cinco níveis sem dupla contagem, vencidos e promessas, moeda e excluídos; nada é gravado', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const year = new Date().getFullYear()
    // Exercício seguinte (para o horizonte e o orçamento residual).
    const fy2 = ok(
      await x.api.post(`${A}/fiscal-years`, {
        legalEntityId: x.le.id,
        code: String(year + 1),
        startDate: `${year + 1}-01-01`,
        endDate: `${year + 1}-12-31`,
      })
    )
    await cashAccount(x, 'CX1', 'AOA', '10000.00')
    await cashAccount(x, 'CXU', 'USD', '100.00')

    // Nível 2 (real): factura de compra de 2 000 (serviço) → título a pagar a 30 dias.
    ok(await x.invoiceRule())
    const req = await x.requisition(x.service.id, '1', '2000')
    const po1 = await x.order([
      { requisitionLineId: req.lines[0].id, quantity: '1', unitPrice: '2000' },
    ])
    await x.receive(po1, '1')
    const inv = await x.invoice(po1, 'FT-1', '1', '2000', '2000.00')
    // Nível 3 (real): ordem de 4 × 1 000 com 1 facturada → 3 000 por facturar.
    const req2 = await x.requisition(x.pump.id, '4', '1000')
    const po2 = await x.order(
      [{ requisitionLineId: req2.lines[0].id, quantity: '4', unitPrice: '1000' }],
      { expectedDate: day(40) }
    )
    await x.receive(po2, '4')
    await x.invoice(po2, 'FT-2', '1', '1000', '1000.00')

    // A carteira de títulos espelha as origens quando é consultada (11.2): sincroniza antes de ligar o lote.
    ok(await x.api.get(`/api/v1/finance/titles?legalEntityId=${x.le.id}`), 200)
    // Nível 1: lote aprovado que paga 500 do título da FT-1 → o título só entra pelos 1 500 restantes.
    const t1 = (
      await owner().rawQuery(
        `select t.id from finance_titles t join procurement_payables p on p.id = t.origin_id where p.invoice_id = ?`,
        [inv.id]
      )
    ).rows[0]
    const batch = (
      await owner().rawQuery(
        `insert into finance_payment_batches (tenant_id, legal_entity_id, financial_account_id, currency, value_date,
            method, reference, status, total, lines_count, request_key, created_by, submitted_by, submitted_at,
            approved_by, approved_at)
         values (?, ?, (select id from financial_accounts where code = 'CX1'), 'AOA', ?, 'TRANSFER', 'LOTE-1',
            'APPROVED', 500, 1, ?, ?, ?, now(), ?, now()) returning id`,
        [
          x.s.tenantId,
          x.le.id,
          day(3),
          `k-${randomUUID()}`,
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ]
      )
    ).rows[0]
    assert.isOk(t1)
    await owner().rawQuery(
      `insert into finance_payment_instructions (tenant_id, batch_id, title_id, party_key, party_label, amount)
         values (?, ?, ?, 'F1', 'Fornecedor 1', 500)`,
      [x.s.tenantId, batch.id, t1.id]
    )

    // Títulos a receber: vencido sem promessa (800) e vencido com promessa futura (600); salários a 10 dias (1 200).
    await title(x, 'RECEIVABLE', 'SALES_INVOICE', 'FV-1', day(-20), '800')
    const promisedInvoice = await title(x, 'RECEIVABLE', 'SALES_INVOICE', 'FV-2', day(-15), '600')
    await title(x, 'PAYABLE', 'PAYROLL_OBLIGATION', 'Salários', day(10), '1200')
    const customer = ok(
      await x.api.post('/api/v1/sales/customers', {
        currency: 'AOA',
        paymentTermsDays: 30,
        partner: {
          code: 'CLI-1',
          name: 'Cliente 1',
          partnerType: 'ORGANIZATION',
          taxId: '5000000099',
          countryCode: 'AO',
        },
      })
    )
    await owner().rawQuery(
      `insert into collection_promises (tenant_id, legal_entity_id, customer_id, currency, amount, promised_date,
          invoice_ids) values (?, ?, ?, 'AOA', 600, ?, ARRAY[?]::uuid[])`,
      [x.s.tenantId, x.le.id, customer.id, day(5), promisedInvoice]
    )
    // Nível 4: contrato recorrente mensal de 2 × 150 (líquido) e outro com preço pelo motor (não estimável).
    const contract = async (ref: string, price: string | null) => {
      const k = (
        await owner().rawQuery(
          `insert into sales_recurring_contracts (tenant_id, reference, description, legal_entity_id, customer_id,
              currency, frequency, start_date, payment_terms_days, status, owner_membership_id)
           values (?, ?, 'Manutenção', ?, ?, 'AOA', 'MONTHLY', ?, 0, 'ACTIVE',
              (select id from tenant_memberships where tenant_id = ? limit 1)) returning id`,
          [x.s.tenantId, ref, x.le.id, customer.id, day(7), x.s.tenantId]
        )
      ).rows[0]
      const v = (
        await owner().rawQuery(
          `insert into sales_recurring_versions (tenant_id, contract_id, version_no, valid_from)
           values (?, ?, 1, ?) returning id`,
          [x.s.tenantId, k.id, day(-1)]
        )
      ).rows[0]
      await owner().rawQuery(
        `insert into sales_recurring_version_lines (tenant_id, version_id, line_no, product_id, quantity, unit_price,
            tax_code_ids) values (?, ?, 1, ?, 2, ?, ARRAY[?]::uuid[])`,
        [x.s.tenantId, v.id, x.service.id, price, randomUUID()]
      )
      await owner().rawQuery(
        `update sales_recurring_versions set status = 'APPROVED', approved_by = ?, approved_at = now() where id = ?`,
        [randomUUID(), v.id]
      )
    }
    await contract('REC-1', '150')
    await contract('REC-2', null)
    // Nível 5: orçamento do exercício seguinte com 5 000 de serviços e 999 em consumos (marcada sem efeito em caixa).
    const opts = ok(await x.api.get(`${BG}/options?legalEntityId=${x.le.id}`), 200)[0]
    const p2 = opts.fiscalYears.find((y: any) => y.id === fy2.id).periods[1] // Fevereiro do ano seguinte
    const b = ok(
      await x.api.post(BG, {
        legalEntityId: x.le.id,
        fiscalYearId: fy2.id,
        code: 'ORC2',
        name: 'Seguinte',
      })
    )
    let v = ok(
      await x.api.put(`${V}/${b.versions[0].id}/lines`, {
        expectedVersion: b.versions[0].version,
        lines: [
          {
            accountId: x.accounts.services.id,
            costCenterId: x.cc.id,
            periodId: p2.id,
            amount: '5000',
          },
          {
            accountId: x.accounts.consumption.id,
            costCenterId: x.cc.id,
            periodId: p2.id,
            amount: '999',
          },
        ],
      }),
      200
    )
    v = ok(await x.api.post(`${V}/${v.id}/submit`, { expectedVersion: v.version }), 200)
    v = ok(await x.approver.post(`${V}/${v.id}/approve`, { expectedVersion: v.version }), 200)
    ok(await x.approver.post(`${V}/${v.id}/activate`, { expectedVersion: v.version }), 200)
    ok(
      await x.api.put(`${F}/settings`, {
        legalEntityId: x.le.id,
        excludedAccountIds: [x.accounts.consumption.id],
      }),
      200
    )

    const counts = async () =>
      (
        await owner().rawQuery(
          `select (select count(*) from treasury_transactions) + (select count(*) from finance_payments)
                + (select count(*) from finance_titles) as n`
        )
      ).rows[0].n
    const before = await counts()
    const r = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.equal(await counts(), before) // a previsão não grava nada

    // Períodos: 13 semanas e meses até ao fim do exercício seguinte.
    assert.lengthOf(
      r.periods.filter((p: any) => p.kind === 'WEEK'),
      13
    )
    assert.equal(r.horizonEnd, `${year + 1}-12-31`)
    // Saldo inicial: só a caixa em AOA; a de USD fica em "sem taxa".
    assert.equal(r.opening.total, '10000.00')
    assert.deepInclude(r.excluded.missingRate[0], {
      kind: 'OPENING',
      currency: 'USD',
      amount: '100.00',
    })
    // Nível 1 e 2 sem dupla contagem: lote 500 + título 1 500.
    assert.equal(row(r, 'BATCH').total, '500.00')
    // A pagar: FT-1 pelos 1 500 não cobertos pelo lote + FT-2 (1 × 1 000 da ordem 2).
    assert.equal(row(r, 'PAYABLE').total, '2500.00')
    const payables = await items(x, 'category=PAYABLE')
    assert.sameMembers(
      payables.map((i: any) => i.amount),
      ['1500.00', '1000.00']
    )
    assert.equal(row(r, 'PAYROLL').total, '1200.00')
    // Vencidos: sem promessa → hoje, "vencido"; com promessa → na data prometida (também vencido, mas noutra data).
    assert.equal(row(r, 'RECEIVABLE_OVERDUE').total, '1400.00')
    const overdue = await items(x, 'category=RECEIVABLE_OVERDUE')
    assert.sameDeepMembers(
      overdue.map((i: any) => [i.ref, i.date, i.promised]),
      [
        ['FV-1', today(), false],
        ['FV-2', day(5), true],
      ]
    )
    assert.deepEqual(r.overdue, { inflow: '1400.00', outflow: '0.00' })
    // Nível 3: só os 3 000 por facturar da ordem 2 (com o prazo do fornecedor).
    assert.equal(row(r, 'PURCHASE_ORDER').total, '3000.00')
    const poItems = await items(x, 'category=PURCHASE_ORDER')
    assert.lengthOf(poItems, 1)
    assert.equal(poItems[0].date, day(70)) // data prevista (+40) + 30 dias do fornecedor
    // Nível 4: recorrência líquida (2 × 150 por mês); o contrato sem preço fixo vem à parte.
    const rec = await items(x, 'category=RECURRING')
    assert.isAbove(rec.length, 0)
    assert.isTrue(rec.every((i: any) => i.amount === '300.00' && i.netOfTax))
    assert.deepInclude(r.excluded.unpriced[0], { ref: 'REC-2' })
    // Nível 5: orçamento residual de Fevereiro (5 000 de serviços; os consumos estão marcados sem efeito em caixa).
    const budgetItems = await items(x, 'category=BUDGET_EXPENSE')
    assert.lengthOf(budgetItems, 1)
    assert.deepInclude(budgetItems[0], { date: p2.endDate, functional: '5000.00', netOfTax: true })
    // Saldos encadeados: o saldo final do último período = inicial + entradas − saídas.
    const last = r.summary[r.summary.length - 1]
    const ins = r.summary.reduce((s: number, p: any) => s + Number(p.inflow) * 100, 0)
    const outs = r.summary.reduce((s: number, p: any) => s + Number(p.outflow) * 100, 0)
    assert.equal(Math.round(Number(last.closing) * 100), Math.round(1000000 + ins - outs))

    // Com a taxa do USD, a caixa em dólares entra no saldo inicial, com o valor original e a taxa no detalhe.
    ok(
      await x.api.post('/api/v1/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'AOA',
        rate: '912.3456',
        validOn: day(-1),
      })
    )
    const r2 = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.equal(r2.opening.total, '101234.56') // 10 000 + 100 × 912,3456
    assert.deepInclude(
      r2.opening.accounts.find((a: any) => a.code === 'CXU'),
      { currency: 'USD', balance: '100.00', rate: '912.3456000000', functional: '91234.56' }
    )
    assert.lengthOf(r2.excluded.missingRate, 0)
  })

  test('encomenda de venda confirmada: só a parte por facturar (com imposto), na data pedida + prazo do cliente', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const customer = ok(
      await x.api.post('/api/v1/sales/customers', {
        currency: 'AOA',
        paymentTermsDays: 15,
        partner: {
          code: 'CLI-2',
          name: 'Cliente 2',
          partnerType: 'ORGANIZATION',
          taxId: '5000000098',
          countryCode: 'AO',
        },
      })
    )
    const series = ok(
      await x.api.post('/api/v1/document-series', {
        legalEntityId: x.le.id,
        documentType: 'SALES_ORDER',
        code: 'EV',
        prefix: 'EV-',
      })
    )
    const order = (
      await owner().rawQuery(
        `insert into sales_orders (tenant_id, legal_entity_id, customer_id, salesperson_membership_id, currency,
            order_date, requested_date, payment_terms_days, net_total, tax_total, gross_total)
         values (?, ?, ?, (select id from tenant_memberships where tenant_id = ? limit 1), 'AOA', current_date, ?, 15,
            3000, 420, 3420) returning id`,
        [x.s.tenantId, x.le.id, customer.id, x.s.tenantId, day(10)]
      )
    ).rows[0]
    await owner().rawQuery(
      `insert into sales_order_lines (tenant_id, order_id, line_no, product_id, description, is_stock, quantity, tax_rate,
          price_source, net_unit_price, net_amount, tax_amount, gross_amount, pricing)
       values (?, ?, 1, ?, 'Instalação', false, 3, 14, 'MANUAL', 1000, 3000, 420, 3420, '{}'::jsonb)`,
      [x.s.tenantId, order.id, x.service.id]
    )
    await owner().rawQuery(
      `update sales_orders set status = 'CONFIRMED', number = 'EV-1', series_id = ?, invoicing_status = 'PARTIAL'
        where id = ?`,
      [series.id, order.id]
    )
    await owner().rawQuery(`update sales_order_lines set invoiced_qty = 1 where order_id = ?`, [
      order.id,
    ])
    const r = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.equal(row(r, 'SALES_ORDER').total, '2280.00') // 2/3 de 3 420
    const it = await items(x, 'category=SALES_ORDER')
    assert.deepInclude(it[0], { ref: 'EV-1', date: day(25), amount: '2280.00', netOfTax: false })
    // Cancelada deixa de contar.
    await owner().rawQuery(`update sales_orders set status = 'CANCELLED' where id = ?`, [order.id])
    const r2 = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.isUndefined(row(r2, 'SALES_ORDER'))
  })

  test('isolamento e permissões: leitura, gestão das contas sem efeito em caixa e 404 fora do âmbito', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const reader = await member(client, x.s, 'prev_le', ['finance.forecast.read'], {
      scopeType: 'LEGAL_ENTITY',
      scopeId: x.le.id,
    })
    ok(await reader.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.lengthOf(ok(await reader.get(`${F}/entities`), 200), 1)
    const s = ok(await reader.get(`${F}/settings?legalEntityId=${x.le.id}`), 200)
    assert.isFalse(s.canManage)
    assert.equal(
      code(
        await reader.put(`${F}/settings`, {
          legalEntityId: x.le.id,
          excludedAccountIds: [x.accounts.consumption.id],
        })
      ),
      'OUT_OF_SCOPE'
    )
    assert.equal(
      code(
        await x.api.put(`${F}/settings`, {
          legalEntityId: x.le.id,
          excludedAccountIds: [x.cash.id],
        })
      ),
      'VALIDATION_ERROR'
    )
    const saved = ok(
      await x.api.put(`${F}/settings`, {
        legalEntityId: x.le.id,
        excludedAccountIds: [x.accounts.consumption.id],
      }),
      200
    )
    assert.isTrue(saved.accounts.find((a: any) => a.id === x.accounts.consumption.id).excluded)
    const audited = (
      await owner().rawQuery(
        `select count(*)::int as n from audit_events where action = 'finance_forecast_settings.updated'`
      )
    ).rows[0].n
    assert.equal(audited, 1)

    const le2 = ok(
      await x.api.post(`${ORG}/legal-entities`, {
        code: 'LE2',
        legalName: 'Entidade Dois, Lda.',
        taxId: '5000000002',
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
    const onlyB = await member(
      client,
      x.s,
      'prev_b',
      ['finance.forecast.read', 'finance.forecast.manage'],
      {
        scopeType: 'LEGAL_ENTITY',
        scopeId: le2.id,
      }
    )
    for (const url of [
      `${F}?legalEntityId=${x.le.id}`,
      `${F}/items?legalEntityId=${x.le.id}`,
      `${F}/settings?legalEntityId=${x.le.id}`,
    ])
      assert.equal((await onlyB.get(url)).status(), 404)
    assert.equal(
      (
        await onlyB.put(`${F}/settings`, { legalEntityId: x.le.id, excludedAccountIds: [] })
      ).status(),
      404
    )
    const none = await member(client, x.s, 'sem_prev', ['accounting.read'])
    assert.equal((await none.get(`${F}/entities`)).status(), 403)
    assert.equal((await none.get(`${F}?legalEntityId=${x.le.id}`)).status(), 404)
    assert.equal((await x.api.get(`${F}/items?legalEntityId=${x.le.id}&period=X1`)).status(), 422)
  })
})
