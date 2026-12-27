import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { cleanDatabase } from '#tests/support/fixtures'
import { ok } from '#tests/support/accounting'
import { code, day, member, ORG, owner, setup } from '#tests/support/budget_flow'

/*
 * Previsão de tesouraria — previsto vs real, saldo mínimo e CSV (11.10c): a versão publicada comparada com os
 * movimentos confirmados da tesouraria depois da publicação; transferências internas fora das entradas e saídas (o
 * saldo consolidado fecha); previsto 0 sem percentagem; períodos fechados, em curso e futuros; câmbio separado do valor;
 * alerta de saldo mínimo na base, nos cenários e nas versões; CSV neutralizado contra fórmulas, auditado e isolado.
 */

const F = '/api/v1/finance/forecast'
type X = Awaited<ReturnType<typeof setup>>

async function account(x: X, accountCode: string, currency: string, balance: string) {
  return (
    await owner().rawQuery(
      `insert into financial_accounts (tenant_id, legal_entity_id, kind, code, name, currency, balance)
       values (?, ?, 'CASH', ?, ?, ?, ?) returning id`,
      [x.s.tenantId, x.le.id, accountCode, `Caixa ${accountCode}`, currency, balance]
    )
  ).rows[0].id as string
}
/** Movimento CONFIRMADO (registado por uma pessoa e confirmado por outra). */
async function tx(
  x: X,
  accountId: string,
  direction: 'IN' | 'OUT',
  amount: string,
  valueDate: string,
  o: { kind?: string; currency?: string; transferId?: string; confirmedAt?: string } = {}
) {
  await owner().rawQuery(
    `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, direction, kind, amount,
        currency, value_date, description, transfer_id, status, created_by, confirmed_by, confirmed_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, 'Movimento', ?, 'CONFIRMED', ?, ?, coalesce(?::timestamptz, now()))`,
    [
      x.s.tenantId,
      x.le.id,
      accountId,
      direction,
      o.kind ?? 'MANUAL',
      amount,
      o.currency ?? 'AOA',
      valueDate,
      o.transferId ?? null,
      randomUUID(),
      randomUUID(),
      o.confirmedAt ?? null,
    ]
  )
}
async function receivable(x: X, ref: string, due: string, amount: string) {
  await owner().rawQuery(
    `insert into finance_titles (tenant_id, legal_entity_id, kind, origin_type, origin_id, origin_ref, party_label,
        issue_date, due_date, currency, amount)
     values (?, ?, 'RECEIVABLE', 'SALES_INVOICE', ?, ?, 'Cliente', least(?::date, current_date), ?, 'AOA', ?)`,
    [x.s.tenantId, x.le.id, randomUUID(), ref, due, due, amount]
  )
}
const balances = async (x: X) =>
  (
    await owner().rawQuery(
      `select coalesce(sum(balance), 0)::text as b from financial_accounts where legal_entity_id = ?`,
      [x.le.id]
    )
  ).rows[0].b as string

test.group('finanças | previsto vs real, saldo mínimo e CSV da previsão (11.10c)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('versão vs real: só o confirmado depois da publicação; transferência interna não infla; previsto 0 sem %', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const cx1 = await account(x, 'CX1', 'AOA', '10000.00')
    const cx2 = await account(x, 'CX2', 'AOA', '1000.00')
    await receivable(x, 'FV-1', day(0), '1000.00')
    // Confirmado antes da publicação: já está no saldo real da versão, não conta como real depois.
    await tx(x, cx1, 'IN', '77.00', day(0))
    const v = ok(await x.api.post(`${F}/versions`, { legalEntityId: x.le.id }))
    assert.equal(v.opening, '11077.00')
    const w1 = v.snapshot.periods[0]
    assert.equal(v.snapshot.summary[0].inflow, '1000.00')
    assert.equal(v.snapshot.summary[0].outflow, '0.00')

    // Depois da publicação: recebe 1 100 (previsto 1 000), paga 250 (previsto 0) e transfere 5 000 entre caixas.
    await tx(x, cx1, 'IN', '1100.00', day(0))
    await tx(x, cx1, 'OUT', '250.00', day(0))
    const transferId = randomUUID()
    await tx(x, cx1, 'OUT', '5000.00', day(0), { kind: 'TRANSFER', transferId })
    await tx(x, cx2, 'IN', '5000.00', day(0), { kind: 'TRANSFER', transferId })

    const a = ok(await x.api.get(`${F}/versions/${v.id}/actuals`), 200)
    const r0 = a.rows[0]
    assert.equal(r0.key, w1.key)
    assert.equal(r0.status, 'CURRENT')
    assert.deepEqual(r0.actual, {
      inflow: '1100.00',
      outflow: '250.00',
      net: '850.00',
      closing: '11927.00',
    })
    assert.deepInclude(r0.deviation, {
      inflow: '100.00',
      inflowPct: '10.00',
      outflow: '250.00',
      outflowPct: null, // previsto 0: sem percentagem (nunca NaN nem infinito)
      net: '-150.00',
      netPct: '-15.00',
      exchange: '0.00',
      value: '-150.00',
    })
    assert.deepEqual(a.transfers, {
      count: 1,
      inflow: '5000.00',
      outflow: '5000.00',
      netEffect: '0.00',
    })
    // O saldo consolidado real fecha: saldo da versão + líquido real = saldo das contas hoje.
    assert.equal(await balances(x), '11927.00')
    assert.equal(a.rows[1].status, 'FUTURE')
    assert.isNull(a.rows[1].actual)
    assert.isNull(a.rows[1].deviation)
    assert.notInclude(JSON.stringify(a), 'NaN')
    assert.notInclude(JSON.stringify(a), 'Infinity')
  })

  test('períodos fechados e em curso, real com data-valor anterior, câmbio separado do valor', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const cx = await account(x, 'CX1', 'AOA', '1000.00')
    const usd = await account(x, 'CXU', 'USD', '0.00')
    ok(
      await x.api.post('/api/v1/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'AOA',
        rate: '910',
        validOn: day(-30),
      })
    )
    // Versão publicada há 15 dias (inserida directamente: a publicação pela API é sempre de hoje).
    const periods = [
      { key: 'W01', kind: 'WEEK', label: 'S1', start: day(-15), end: day(-9) },
      { key: 'W02', kind: 'WEEK', label: 'S2', start: day(-8), end: day(-2) },
      { key: 'W03', kind: 'WEEK', label: 'S3', start: day(-1), end: day(5) },
      { key: 'W04', kind: 'WEEK', label: 'S4', start: day(6), end: day(12) },
    ]
    const summary = [
      {
        key: 'W01',
        opening: '1000.00',
        inflow: '300.00',
        outflow: '100.00',
        net: '200.00',
        closing: '1200.00',
      },
      {
        key: 'W02',
        opening: '1200.00',
        inflow: '9000.00',
        outflow: '0.00',
        net: '9000.00',
        closing: '10200.00',
      },
      {
        key: 'W03',
        opening: '10200.00',
        inflow: '0.00',
        outflow: '200.00',
        net: '-200.00',
        closing: '10000.00',
      },
      {
        key: 'W04',
        opening: '10000.00',
        inflow: '0.00',
        outflow: '0.00',
        net: '0.00',
        closing: '10000.00',
      },
    ]
    const snapshot = {
      legalEntity: { id: x.le.id },
      scenario: null,
      asOf: day(-15),
      periods,
      summary,
      rows: [],
      opening: { total: '1000.00', accounts: [] },
      rates: { USD: { rate: '900.0000000000', date: day(-16) } },
    }
    const v = (
      await owner().rawQuery(
        `insert into finance_cash_forecasts (tenant_id, legal_entity_id, number, label, as_of, horizon_end, currency,
           opening, snapshot, published_by, published_at)
         values (?, ?, 1, 'BASE v1', ?, ?, 'AOA', 1000, ?::jsonb, (select id from users order by created_at limit 1),
           now() - interval '15 days') returning id`,
        [x.s.tenantId, x.le.id, day(-15), day(12), JSON.stringify(snapshot)]
      )
    ).rows[0]
    await tx(x, cx, 'IN', '333.33', day(-20)) // data-valor antes da S1, confirmado depois → S1, contado
    await tx(x, cx, 'OUT', '100.00', day(-10))
    await tx(x, usd, 'IN', '10.00', day(-5), { currency: 'USD' }) // 10 USD × 910 = 9 100 (versão: × 900 = 9 000)
    await tx(x, cx, 'OUT', '50.00', day(0))
    // Confirmado antes da publicação: não conta.
    await tx(x, cx, 'IN', '999.00', day(-16), {
      confirmedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    })

    const a = ok(await x.api.get(`${F}/versions/${v.id}/actuals`), 200)
    assert.deepEqual(
      a.rows.map((r: any) => r.status),
      ['CLOSED', 'CLOSED', 'CURRENT', 'FUTURE']
    )
    assert.equal(a.backdated, 1)
    assert.deepInclude(a.rows[0].actual, {
      inflow: '333.33',
      outflow: '100.00',
      closing: '1233.33',
    })
    assert.deepInclude(a.rows[0].deviation, {
      inflow: '33.33',
      inflowPct: '11.11',
      outflowPct: '0.00',
    })
    assert.deepInclude(a.rows[1].actual, { inflow: '9100.00', closing: '10333.33' })
    assert.deepInclude(a.rows[1].deviation, {
      inflow: '100.00',
      inflowPct: '1.11',
      exchange: '100.00', // câmbio: 910 em vez de 900
      value: '0.00', // valor: 10 USD como previsto
    })
    assert.deepInclude(a.rows[2].deviation, {
      outflow: '-150.00',
      outflowPct: '-75.00',
      closing: '283.33',
    })
    assert.deepEqual(a.totals.actual, { inflow: '9433.33', outflow: '150.00', net: '9283.33' })
    assert.equal(a.totals.periods, 3)
    assert.deepEqual(a.missingRate, [])
  })

  test('saldo mínimo: RBAC, validação, auditoria; alerta na base, nos cenários e na versão; acima não alerta', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    await account(x, 'CX1', 'AOA', '10000.00')
    const scope = { scopeType: 'LEGAL_ENTITY', scopeId: x.le.id }
    const reader = await member(client, x.s, 'min_r', ['finance.forecast.read'], scope)
    assert.equal(
      code(
        await reader.put(`${F}/minimum-balance`, { legalEntityId: x.le.id, minimumBalance: '1' })
      ),
      'OUT_OF_SCOPE'
    )
    for (const bad of ['-1', '1.234', 'abc', undefined])
      assert.equal(
        code(
          await x.api.put(`${F}/minimum-balance`, { legalEntityId: x.le.id, minimumBalance: bad })
        ),
        'VALIDATION_ERROR'
      )
    let base = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.isNull(base.minimumBalance)
    assert.deepEqual(base.alerts, [])

    const st = ok(
      await x.api.put(`${F}/minimum-balance`, {
        legalEntityId: x.le.id,
        minimumBalance: '20000,50',
      }),
      200
    )
    assert.equal(st.minimumBalance, '20000.50')
    base = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.lengthOf(base.alerts, base.periods.length)
    assert.deepInclude(base.alerts[0], {
      closing: '10000.00',
      shortfall: '10000.50',
      negative: false,
    })

    ok(
      await x.api.put(`${F}/minimum-balance`, { legalEntityId: x.le.id, minimumBalance: '5000' }),
      200
    )
    base = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    assert.deepEqual(base.alerts, []) // 10 000 acima de 5 000

    // Cenário com uma saída manual de 7 000 e outra de 9 000: abaixo do mínimo e depois negativo.
    const sc = ok(
      await x.api.post(`${F}/scenarios`, {
        legalEntityId: x.le.id,
        code: 'SAIDAS',
        name: 'Saídas grandes',
      })
    )
    ok(
      await x.api.put(`${F}/scenarios/${sc.id}`, {
        expectedVersion: sc.version,
        name: 'Saídas grandes',
        lines: [
          {
            date: day(1),
            direction: 'OUT',
            currency: 'AOA',
            amount: '7000',
            description: 'Imposto',
          },
          {
            date: day(60),
            direction: 'OUT',
            currency: 'AOA',
            amount: '9000',
            description: 'Investimento',
          },
        ],
      }),
      200
    )
    const ev = ok(await x.api.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    assert.equal(ev.minimumBalance, '5000.00')
    const first = ev.alerts[0]
    assert.deepInclude(first, { closing: '3000.00', shortfall: '2000.00', negative: false })
    const neg = ev.alerts.find((al: any) => al.negative)
    assert.deepInclude(neg, { closing: '-6000.00', shortfall: '11000.00' })
    // A versão publicada guarda os alertas do momento; retirar o mínimo depois não a muda.
    const v = ok(await x.api.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id }))
    assert.deepEqual(v.snapshot.alerts, ev.alerts)
    ok(
      await x.api.put(`${F}/minimum-balance`, { legalEntityId: x.le.id, minimumBalance: null }),
      200
    )
    const ev2 = ok(await x.api.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    assert.isNull(ev2.minimumBalance)
    assert.isTrue(ev2.alerts.every((al: any) => al.negative)) // sem mínimo, só os negativos
    assert.deepEqual(ok(await x.api.get(`${F}/versions/${v.id}`), 200).snapshot.alerts, ev.alerts)
    const audited = (
      await owner().rawQuery(
        `select count(*)::int as n from audit_events where action = 'finance_forecast_minimum.updated'`
      )
    ).rows[0].n
    assert.equal(audited, 3)
  })

  test('CSV: fórmulas neutralizadas, negativos como números, auditado; outra entidade 404', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    await account(x, 'CX1', 'AOA', '100.00')
    const sc = ok(
      await x.api.post(`${F}/scenarios`, {
        legalEntityId: x.le.id,
        code: 'CSV',
        name: 'Exportação',
      })
    )
    ok(
      await x.api.put(`${F}/scenarios/${sc.id}`, {
        expectedVersion: sc.version,
        name: 'Exportação',
        lines: [
          {
            date: day(2),
            direction: 'OUT',
            currency: 'AOA',
            amount: '1000',
            description: '=HYPERLINK("x")',
          },
          {
            date: day(3),
            direction: 'IN',
            currency: 'AOA',
            amount: '1',
            description: '-2+3 ajuste',
          },
          { date: day(4), direction: 'IN', currency: 'AOA', amount: '1', description: '@SUM(A1)' },
          {
            date: day(5),
            direction: 'IN',
            currency: 'AOA',
            amount: '1',
            description: '+cmd chamada',
          },
        ],
      }),
      200
    )
    const r = await x.api.get(`${F}/export?legalEntityId=${x.le.id}&source=SCENARIO&id=${sc.id}`)
    assert.equal(r.status(), 200)
    assert.include(String(r.header('content-type')), 'text/csv')
    const csv = r.text()
    assert.include(csv, `"'=HYPERLINK(""x"")"`)
    assert.include(csv, `'-2+3 ajuste`)
    assert.include(csv, `'@SUM(A1)`)
    assert.include(csv, `'+cmd chamada`)
    assert.match(csv, /;-\d+,\d{2};AOA/) // saldo negativo como número, sem neutralização
    assert.notMatch(csv, /'-\d+,\d{2};AOA/) // os números negativos nunca levam o apóstrofo

    const v = ok(await x.api.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id }))
    for (const q of ['source=BASE', `source=VERSION&id=${v.id}`, `source=ACTUALS&id=${v.id}`])
      assert.equal((await x.api.get(`${F}/export?legalEntityId=${x.le.id}&${q}`)).status(), 200, q)
    assert.include(
      (await x.api.get(`${F}/export?legalEntityId=${x.le.id}&source=VERSION&id=${v.id}`)).text(),
      `'=HYPERLINK`
    )
    assert.equal(
      (await x.api.get(`${F}/export?legalEntityId=${x.le.id}&source=VERSION`)).status(),
      422
    )
    const audited = (
      await owner().rawQuery(
        `select metadata->>'source' as s from audit_events where action = 'finance_forecast.exported' order by created_at`
      )
    ).rows.map((row: any) => row.s)
    assert.deepEqual(audited, ['SCENARIO', 'BASE', 'VERSION', 'ACTUALS', 'VERSION'])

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
      'csv_b',
      ['finance.forecast.read', 'finance.forecast.manage', 'finance.forecast.publish'],
      { scopeType: 'LEGAL_ENTITY', scopeId: le2.id }
    )
    for (const q of [
      'source=BASE',
      `source=SCENARIO&id=${sc.id}`,
      `source=VERSION&id=${v.id}`,
      `source=ACTUALS&id=${v.id}`,
    ])
      assert.equal((await onlyB.get(`${F}/export?legalEntityId=${x.le.id}&${q}`)).status(), 404, q)
    // A versão de A pedida na entidade B (onde B tem acesso) também não sai.
    assert.equal(
      (await onlyB.get(`${F}/export?legalEntityId=${le2.id}&source=VERSION&id=${v.id}`)).status(),
      404
    )
    assert.equal((await onlyB.get(`${F}/versions/${v.id}/actuals`)).status(), 404)
    const none = await member(client, x.s, 'csv_none', ['accounting.read'])
    assert.equal((await none.get(`${F}/export?legalEntityId=${x.le.id}&source=BASE`)).status(), 404)
  })
})
