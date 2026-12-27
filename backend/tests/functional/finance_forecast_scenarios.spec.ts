import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { cleanDatabase } from '#tests/support/fixtures'
import { ok } from '#tests/support/accounting'
import { code, day, member, ORG, owner, setup } from '#tests/support/budget_flow'

/*
 * Previsão de tesouraria — cenários e versões publicadas (11.10b): atraso dos recebimentos que muda de semana/mês e
 * que sai do horizonte (contado, não some), percentagem decimal de cobrança só nos recebimentos de clientes, exclusão
 * de fontes, linhas manuais em várias moedas (sem taxa listadas), publicação fixa (alterar títulos ou o cenário depois
 * não a muda; a base recusa alterá-la ou apagá-la), numeração em paralelo, isolamento e permissões.
 */

const F = '/api/v1/finance/forecast'
type X = Awaited<ReturnType<typeof setup>>

async function cash(x: X, accountCode: string, currency: string, balance: string) {
  await owner().rawQuery(
    `insert into financial_accounts (tenant_id, legal_entity_id, kind, code, name, currency, balance)
     values (?, ?, 'CASH', ?, ?, ?, ?)`,
    [x.s.tenantId, x.le.id, accountCode, `Caixa ${accountCode}`, currency, balance]
  )
}
async function title(
  x: X,
  kind: 'RECEIVABLE' | 'PAYABLE',
  ref: string,
  due: string,
  amount: string
) {
  const id = randomUUID()
  await owner().rawQuery(
    `insert into finance_titles (tenant_id, legal_entity_id, kind, origin_type, origin_id, origin_ref, party_label,
        issue_date, due_date, currency, amount)
     values (?, ?, ?, ?, ?, ?, 'Terceiro', least(?::date, current_date), ?, 'AOA', ?)`,
    [
      x.s.tenantId,
      x.le.id,
      kind,
      kind === 'RECEIVABLE' ? 'SALES_INVOICE' : 'PAYROLL_OBLIGATION',
      id,
      ref,
      due,
      due,
      amount,
    ]
  )
  return id
}
const cat = (r: any, c: string) => r.items.filter((i: any) => i.category === c)
const periodOf = (r: any, date: string) =>
  r.periods.find((p: any) => p.start <= date && date <= p.end)?.key ?? null

test.group('finanças | cenários e versões publicadas da previsão (11.10b)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('atraso, cobrança decimal, exclusão de fontes e linhas manuais multimoeda; nada real muda', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    await cash(x, 'CX1', 'AOA', '10000.00')
    const base = ok(await x.api.get(`${F}?legalEntityId=${x.le.id}`), 200)
    const last = base.periods[base.periods.length - 1]
    // Recebimentos: um a 2 dias (o atraso de 30 muda-o de semana) e um a 10 dias do fim do horizonte (sai dele).
    await title(x, 'RECEIVABLE', 'FV-1', day(2), '1000.00')
    const nearEnd = new Date(Date.parse(`${last.end}T00:00:00Z`) - 10 * 86_400_000)
      .toISOString()
      .slice(0, 10)
    await title(x, 'RECEIVABLE', 'FV-2', nearEnd, '333.33')
    await title(x, 'PAYABLE', 'Salários', day(2), '500.00')

    // Validação dos pressupostos.
    for (const bad of [
      { receivableDelayDays: -1 },
      { receivableDelayDays: 1.5 },
      { collectionRate: '100.5' },
      { collectionRate: '12.34567' },
      { excludedSources: ['INVENTADA'] },
    ])
      assert.equal(
        code(
          await x.api.post(`${F}/scenarios`, {
            legalEntityId: x.le.id,
            code: 'MAU',
            name: 'Cenário mau',
            ...bad,
          })
        ),
        'VALIDATION_ERROR'
      )

    const sc = ok(
      await x.api.post(`${F}/scenarios`, {
        legalEntityId: x.le.id,
        code: 'pess',
        name: 'Pessimista',
        receivableDelayDays: 30,
        collectionRate: '87,5',
        excludedSources: ['BUDGET'],
      })
    )
    assert.deepInclude(sc, { code: 'PESS', receivableDelayDays: 30, collectionRate: '87.5000' })
    assert.equal(
      code(
        await x.api.post(`${F}/scenarios`, { legalEntityId: x.le.id, code: 'PESS', name: 'Outro' })
      ),
      'CODE_TAKEN'
    )
    const withLines = ok(
      await x.api.put(`${F}/scenarios/${sc.id}`, {
        expectedVersion: sc.version,
        name: 'Pessimista',
        receivableDelayDays: 30,
        collectionRate: '87.5',
        excludedSources: ['BUDGET'],
        lines: [
          {
            date: day(10),
            direction: 'IN',
            currency: 'AOA',
            amount: '5000',
            description: 'Financiamento',
          },
          {
            date: day(20),
            direction: 'OUT',
            currency: 'USD',
            amount: '100',
            description: 'Equipamento',
          },
        ],
      }),
      200
    )
    assert.lengthOf(withLines.lines, 2)
    assert.equal(
      code(
        await x.api.put(`${F}/scenarios/${sc.id}`, {
          expectedVersion: withLines.version,
          name: 'Pessimista',
          lines: [
            { date: day(1), direction: 'IN', currency: 'AOA', amount: '0', description: 'Zero' },
          ],
        })
      ),
      'VALIDATION_ERROR'
    )

    const counts = async () =>
      (
        await owner().rawQuery(
          `select (select count(*) from finance_titles)::int as t, (select count(*) from treasury_transactions)::int as m,
             (select coalesce(sum(balance), 0)::text from financial_accounts) as b`
        )
      ).rows[0]
    const before = await counts()
    const ev = ok(await x.api.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    assert.deepEqual(await counts(), before)
    assert.deepEqual(ev.assumptions, {
      receivableDelayDays: 30,
      collectionRate: '87.5000',
      excludedSources: ['BUDGET'],
    })
    // FV-1: 1 000 × 87,5 % = 875,00 trinta dias depois (outra semana); o pagamento não se adia nem se corta.
    const [fv1] = cat(ev, 'RECEIVABLE')
    assert.deepInclude(fv1, {
      ref: 'FV-1',
      date: day(32),
      functional: '875.00',
      periodKey: periodOf(ev, day(32)),
    })
    assert.notEqual(periodOf(ev, day(2)), periodOf(ev, day(32)))
    assert.deepInclude(cat(ev, 'PAYROLL')[0], { date: day(2), functional: '500.00' })
    // FV-2 passa o horizonte: não entra nos períodos, fica contado (333,33 × 87,5 % = 291,66375 → 291,66).
    assert.deepEqual(ev.adjustments.beyondHorizon, { count: 1, inflow: '291.66', outflow: '0.00' })
    assert.equal(ev.adjustments.uncollected, '166.67') // 125,00 + 41,67
    const totalIn = ev.summary.reduce(
      (s: number, p: any) => s + Math.round(Number(p.inflow) * 100),
      0
    )
    assert.equal(totalIn, 87_500 + 500_000) // FV-1 + financiamento (FV-2 fora)
    // Linhas manuais: AOA entra intacta; USD sem taxa fica listada, fora dos totais.
    assert.deepInclude(cat(ev, 'MANUAL_IN')[0], {
      functional: '5000.00',
      level: 6,
      currency: 'AOA',
    })
    assert.lengthOf(cat(ev, 'MANUAL_OUT'), 0)
    assert.deepInclude(
      ev.excluded.missingRate.find((m: any) => m.kind === 'MANUAL_OUT'),
      {
        currency: 'USD',
        amount: '100.00',
      }
    )
    assert.equal(ev.opening.total, '10000.00')

    // Exclusão dos títulos: só ficam as linhas manuais.
    const ex = ok(
      await x.api.put(`${F}/scenarios/${sc.id}`, {
        expectedVersion: withLines.version,
        name: 'Pessimista',
        receivableDelayDays: 30,
        collectionRate: '87.5',
        excludedSources: ['TITLES'],
      }),
      200
    )
    assert.lengthOf(ex.lines, 2) // sem `lines` no pedido, as linhas mantêm-se
    const ev2 = ok(await x.api.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    assert.deepEqual(
      ev2.items.map((i: any) => i.category),
      ['MANUAL_IN']
    )
    assert.deepEqual(ev2.adjustments.excludedBySource, {
      count: 3,
      inflow: '1333.33',
      outflow: '500.00',
    })

    // Com a taxa do USD, a saída manual entra convertida, sem atraso nem corte.
    ok(
      await x.api.post('/api/v1/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'AOA',
        rate: '912.3456',
        validOn: day(-1),
      })
    )
    const ev3 = ok(await x.api.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    assert.deepInclude(cat(ev3, 'MANUAL_OUT')[0], {
      date: day(20),
      currency: 'USD',
      amount: '100.00',
      functional: '91234.56',
      rate: '912.3456000000',
    })
  })

  test('versão publicada fixa: documentos e cenário mudam depois, a versão não; a base recusa alterá-la; numeração em paralelo', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    await cash(x, 'CX1', 'AOA', '10000.00')
    await title(x, 'RECEIVABLE', 'FV-1', day(3), '1000.00')
    ok(
      await x.api.post('/api/v1/exchange-rates', {
        fromCurrency: 'EUR',
        toCurrency: 'AOA',
        rate: '1000.5',
        validOn: day(-2),
      })
    )
    const sc = ok(
      await x.api.post(`${F}/scenarios`, {
        legalEntityId: x.le.id,
        code: 'ATRASO',
        name: 'Atraso de 10 dias',
        receivableDelayDays: 10,
        collectionRate: '90',
      })
    )
    ok(
      await x.api.put(`${F}/scenarios/${sc.id}`, {
        expectedVersion: sc.version,
        name: 'Atraso de 10 dias',
        receivableDelayDays: 10,
        collectionRate: '90',
        lines: [
          {
            date: day(5),
            direction: 'OUT',
            currency: 'AOA',
            amount: '250.10',
            description: 'Imposto',
          },
          { date: day(6), direction: 'IN', currency: 'EUR', amount: '2', description: 'Subsídio' },
        ],
      }),
      200
    )
    const v1 = ok(await x.api.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id }))
    assert.equal(v1.number, 1)
    assert.equal(v1.scenarioCode, 'ATRASO')
    assert.isOk(v1.publishedBy)
    assert.isOk(v1.publishedAt)
    assert.equal(v1.opening, '10000.00')
    const snap = v1.snapshot
    assert.equal(snap.assumptions.collectionRate, '90.0000')
    assert.deepInclude(snap.manualLines[0], { amount: '250.10', description: 'Imposto' })
    assert.deepInclude(
      snap.items.find((i: any) => i.ref === 'FV-1'),
      { functional: '900.00', date: day(13) }
    )
    assert.deepEqual(snap.rates.EUR, { rate: '1000.5000000000', date: day(-2) })
    assert.deepInclude(
      snap.items.find((i: any) => i.ref === 'Subsídio'),
      { functional: '2001.00', rate: '1000.5000000000' }
    )
    const audited = (
      await owner().rawQuery(
        `select count(*)::int as n from audit_events where action = 'finance_cash_forecast.published' and entity_id = ?`,
        [v1.id]
      )
    ).rows[0].n
    assert.equal(audited, 1)

    // Depois da publicação: o título é liquidado em parte, aparece outro, o saldo real muda e o cenário é editado.
    await owner().rawQuery(`update finance_titles set settled = 600 where origin_ref = 'FV-1'`)
    await title(x, 'RECEIVABLE', 'FV-9', day(4), '777.00')
    await cash(x, 'CX2', 'AOA', '5.00') // outra caixa: o saldo real passa a 10 005
    const cur = ok(await x.api.get(`${F}/scenarios/${sc.id}`), 200)
    ok(
      await x.api.put(`${F}/scenarios/${sc.id}`, {
        expectedVersion: cur.version,
        name: 'Atraso de 10 dias',
        receivableDelayDays: 0,
        collectionRate: '50',
        lines: [],
      }),
      200
    )
    const now = ok(await x.api.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    assert.equal(now.opening.total, '10005.00')
    const again = ok(await x.api.get(`${F}/versions/${v1.id}`), 200)
    assert.deepEqual(again.snapshot, snap)
    assert.equal(again.opening, '10000.00')

    // A base de dados recusa alterar ou apagar a versão publicada, mesmo à conta dona.
    for (const sql of [
      `update finance_cash_forecasts set opening = 0 where id = ?`,
      `update finance_cash_forecasts set snapshot = '{}'::jsonb where id = ?`,
      `delete from finance_cash_forecasts where id = ?`,
    ]) {
      let err: any = null
      try {
        await owner().rawQuery(sql, [v1.id])
      } catch (e) {
        err = e
      }
      assert.match(String(err?.message), /CASH_FORECAST_FIXED/)
    }

    // Publicações em paralelo: base 1..4 e cenário 2..4, sem colisões nem buracos.
    const results = await Promise.all([
      ...[1, 2, 3, 4].map(() => x.api.post(`${F}/versions`, { legalEntityId: x.le.id })),
      ...[1, 2, 3].map(() =>
        x.api.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id })
      ),
    ])
    for (const r of results) assert.equal(r.status(), 201)
    const list = ok(await x.api.get(`${F}/versions?legalEntityId=${x.le.id}`), 200)
    const numbers = (scenarioId: string | null) =>
      list
        .filter((v: any) => v.scenarioId === scenarioId)
        .map((v: any) => v.number)
        .sort((a: number, b: number) => a - b)
    assert.deepEqual(numbers(null), [1, 2, 3, 4])
    assert.deepEqual(numbers(sc.id), [1, 2, 3, 4])

    // Comparação: base agora, cenário agora e a versão 1 (como foi publicada), com o saldo real de cada uma.
    const cmp = ok(
      await x.api.get(
        `${F}/compare?legalEntityId=${x.le.id}&scenarioIds=${sc.id}&versionIds=${v1.id}`
      ),
      200
    )
    assert.deepEqual(
      cmp.columns.map((c: any) => [c.kind, c.opening]),
      [
        ['BASE', '10005.00'],
        ['SCENARIO', '10005.00'],
        ['VERSION', '10000.00'],
      ]
    )
    assert.lengthOf(cmp.columns[2].closing, cmp.periods.length)
    assert.equal(
      cmp.columns[2].closing[cmp.periods.length - 1],
      snap.summary[snap.summary.length - 1].closing
    )

    // Arquivado: não se altera nem se publica; as versões publicadas ficam.
    const cur2 = ok(await x.api.get(`${F}/scenarios/${sc.id}`), 200)
    ok(await x.api.post(`${F}/scenarios/${sc.id}/archive`, { expectedVersion: cur2.version }), 200)
    assert.equal(
      code(await x.api.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id })),
      'INVALID_STATE'
    )
    assert.equal(
      code(
        await x.api.put(`${F}/scenarios/${sc.id}`, {
          expectedVersion: cur2.version + 1,
          name: 'Arquivado',
        })
      ),
      'INVALID_STATE'
    )
    ok(await x.api.get(`${F}/versions/${v1.id}`), 200)
  })

  test('permissões read / manage / publish por entidade; outra entidade 404', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const scope = { scopeType: 'LEGAL_ENTITY', scopeId: x.le.id }
    const reader = await member(client, x.s, 'fc_r', ['finance.forecast.read'], scope)
    const manager = await member(client, x.s, 'fc_m', ['finance.forecast.manage'], scope)
    const publisher = await member(client, x.s, 'fc_p', ['finance.forecast.publish'], scope)

    const sc = ok(
      await manager.post(`${F}/scenarios`, {
        legalEntityId: x.le.id,
        code: 'M1',
        name: 'Do gestor',
      })
    )
    assert.isTrue(sc.can.manage)
    assert.isFalse(sc.can.publish)
    assert.equal(
      code(
        await reader.post(`${F}/scenarios`, { legalEntityId: x.le.id, code: 'R1', name: 'Leitor' })
      ),
      'OUT_OF_SCOPE'
    )
    assert.equal(
      code(
        await publisher.post(`${F}/scenarios`, {
          legalEntityId: x.le.id,
          code: 'P1',
          name: 'Publicador',
        })
      ),
      'OUT_OF_SCOPE'
    )
    assert.equal(
      code(
        await reader.put(`${F}/scenarios/${sc.id}`, { expectedVersion: sc.version, name: 'Leitor' })
      ),
      'OUT_OF_SCOPE'
    )
    ok(await reader.get(`${F}/scenarios/${sc.id}/evaluate`), 200)
    ok(await reader.get(`${F}/compare?legalEntityId=${x.le.id}&scenarioIds=${sc.id}`), 200)
    for (const who of [reader, manager])
      assert.equal(
        code(await who.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id })),
        'OUT_OF_SCOPE'
      )
    // P5a: quem publica não precisa de aprovação de outra pessoa.
    const v = ok(
      await publisher.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: sc.id })
    )
    assert.equal(v.number, 1)
    assert.lengthOf(ok(await reader.get(`${F}/versions?legalEntityId=${x.le.id}`), 200), 1)
    ok(await reader.get(`${F}/versions/${v.id}`), 200)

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
      'fc_b',
      ['finance.forecast.read', 'finance.forecast.manage', 'finance.forecast.publish'],
      { scopeType: 'LEGAL_ENTITY', scopeId: le2.id }
    )
    for (const url of [
      `${F}/scenarios?legalEntityId=${x.le.id}`,
      `${F}/scenarios/${sc.id}`,
      `${F}/scenarios/${sc.id}/evaluate`,
      `${F}/versions?legalEntityId=${x.le.id}`,
      `${F}/versions/${v.id}`,
      `${F}/compare?legalEntityId=${x.le.id}`,
    ])
      assert.equal((await onlyB.get(url)).status(), 404, url)
    assert.equal((await onlyB.post(`${F}/versions`, { legalEntityId: x.le.id })).status(), 404)
    // Um cenário de outra entidade não se publica nem se compara noutra.
    const scB = ok(
      await onlyB.post(`${F}/scenarios`, { legalEntityId: le2.id, code: 'B1', name: 'Da B' })
    )
    assert.equal(
      (await x.api.post(`${F}/versions`, { legalEntityId: x.le.id, scenarioId: scB.id })).status(),
      404
    )
    assert.equal(
      (await x.api.get(`${F}/compare?legalEntityId=${x.le.id}&scenarioIds=${scB.id}`)).status(),
      404
    )
    const none = await member(client, x.s, 'fc_none', ['accounting.read'])
    assert.equal((await none.get(`${F}/scenarios?legalEntityId=${x.le.id}`)).status(), 404)
  })
})
