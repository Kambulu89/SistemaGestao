import { test } from '@japa/runner'
import { cleanDatabase } from '#tests/support/fixtures'
import { ok } from '#tests/support/accounting'
import {
  A,
  BG,
  code,
  I,
  key,
  member,
  ORG,
  owner,
  P,
  setup,
  today,
  day,
} from '#tests/support/budget_flow'

/*
 * Execução do orçamento (11.9b): comprometido e realizado em trânsito das Compras, realizado do razão, relatório,
 * reconciliação Compras ↔ razão e exportação CSV — com os fluxos reais das Compras, do Inventário e da Contabilidade.
 */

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
