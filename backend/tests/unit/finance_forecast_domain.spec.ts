import { test } from '@japa/runner'
import {
  addDays,
  aggregate,
  budgetResidual,
  forecastPeriods,
  mondayOf,
  periodOf,
  placeInstallment,
  uncovered,
} from '#modules/finance/domain/forecast'

/** Os períodos formam intervalos contíguos e disjuntos (sem buracos nem sobreposição). */
function assertContiguous(assert: any, periods: { start: string; end: string }[]) {
  for (let i = 0; i < periods.length; i++) {
    assert.isTrue(periods[i].start <= periods[i].end, `período ${i} invertido`)
    if (i > 0)
      assert.equal(periods[i].start, addDays(periods[i - 1].end, 1), `buraco/sobreposição em ${i}`)
  }
}

test.group('finanças | previsão de tesouraria (domínio)', () => {
  test('13 semanas de segunda a domingo; depois o resto do mês e meses completos, com mudança de ano', ({
    assert,
  }) => {
    assert.equal(mondayOf('2026-10-15'), '2026-10-12') // quinta → segunda
    assert.equal(mondayOf('2026-10-12'), '2026-10-12')
    assert.equal(mondayOf('2026-10-18'), '2026-10-12') // domingo → segunda anterior
    const p = forecastPeriods('2026-10-15', '2027-12-31')
    const weeks = p.filter((x) => x.kind === 'WEEK')
    assert.lengthOf(weeks, 13)
    assert.deepEqual([weeks[0].start, weeks[0].end], ['2026-10-12', '2026-10-18'])
    assert.equal(weeks[12].end, '2027-01-10') // a semana 13 atravessa o ano e acaba a meio de Janeiro
    const months = p.filter((x) => x.kind === 'MONTH')
    assert.deepInclude(months[0], { key: 'M2027-01', start: '2027-01-11', end: '2027-01-31' })
    assert.include(months[0].label, 'desde 11')
    assert.deepInclude(months[1], { key: 'M2027-02', start: '2027-02-01', end: '2027-02-28' })
    assert.equal(months[months.length - 1].end, '2027-12-31')
    assertContiguous(assert, p)
    assert.equal(periodOf(p, '2027-01-10'), 12)
    assert.equal(periodOf(p, '2027-01-11'), 13)
    assert.equal(periodOf(p, '2028-01-01'), -1)
  })

  test('semana 13 a acabar no último dia do mês: o mês seguinte começa completo', ({ assert }) => {
    const p = forecastPeriods('2026-03-04', '2026-12-15')
    assert.equal(p[12].end, '2026-05-31')
    assert.deepInclude(p[13], { key: 'M2026-06', start: '2026-06-01', end: '2026-06-30' })
    assert.notInclude(p[13].label, 'desde')
    assert.equal(p[p.length - 1].end, '2026-12-31') // horizonte arredondado ao fim do mês
    assertContiguous(assert, p)
  })

  test('cobertura do nível 1 tira primeiro às prestações mais antigas, sem negativos nem apagar o resto', ({
    assert,
  }) => {
    const rows = [
      { dueDate: '2026-01-10', open: 30000n },
      { dueDate: '2026-02-10', open: 30000n },
    ]
    assert.deepEqual(
      uncovered(rows, 40000n).map((r) => r.open),
      [0n, 20000n]
    )
    assert.deepEqual(
      uncovered(rows, 0n).map((r) => r.open),
      [30000n, 30000n]
    )
    assert.deepEqual(
      uncovered(rows, 99999999n).map((r) => r.open),
      [0n, 0n]
    )
  })

  test('vencidos: promessa válida leva para a data prometida; sem ela, data de referência marcada', ({
    assert,
  }) => {
    assert.deepEqual(placeInstallment('2026-12-30', '2026-12-26', null), {
      date: '2026-12-30',
      overdue: false,
      promised: false,
    })
    assert.deepEqual(placeInstallment('2026-11-30', '2026-12-26', '2027-01-15'), {
      date: '2027-01-15',
      overdue: true,
      promised: true,
    })
    assert.deepEqual(placeInstallment('2026-11-30', '2026-12-26', '2026-12-01'), {
      date: '2026-12-26',
      overdue: true,
      promised: false,
    })
    assert.equal(budgetResidual(100000n, 30000n, 50000n), 20000n)
    assert.equal(budgetResidual(100000n, 80000n, 50000n), 0n)
  })

  test('agregação: linhas por categoria e período, saldos encadeados, vencidos informativos, saldo mais baixo', ({
    assert,
  }) => {
    const p = forecastPeriods('2026-10-15', '2027-01-31')
    const x = aggregate(p, 100000n, [
      {
        level: 2,
        category: 'RECEIVABLE',
        direction: 'IN',
        date: '2026-10-15',
        functional: 50000n,
        overdue: true,
      },
      {
        level: 1,
        category: 'BATCH',
        direction: 'OUT',
        date: '2026-10-20',
        functional: 120000n,
        overdue: false,
      },
      {
        level: 3,
        category: 'PURCHASE_ORDER',
        direction: 'OUT',
        date: '2027-01-20',
        functional: 10000n,
        overdue: false,
      },
      {
        level: 5,
        category: 'BUDGET_EXPENSE',
        direction: 'OUT',
        date: '2030-01-01',
        functional: 1n,
        overdue: false,
      },
    ])
    assert.deepInclude(x.summary[0], { opening: '1000.00', inflow: '500.00', closing: '1500.00' })
    assert.deepInclude(x.summary[1], { outflow: '1200.00', closing: '300.00' })
    assert.equal(x.summary[x.summary.length - 1].closing, '200.00')
    assert.deepEqual(x.overdue, { inflow: '500.00', outflow: '0.00' })
    assert.deepEqual(x.lowest, { key: 'M2027-01', closing: '200.00' })
    assert.deepEqual(
      x.rows.map((r) => [r.direction, r.category, r.total]),
      [
        ['IN', 'RECEIVABLE', '500.00'],
        ['OUT', 'BATCH', '1200.00'],
        ['OUT', 'PURCHASE_ORDER', '100.00'],
      ]
    )
  })
})
