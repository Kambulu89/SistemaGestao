import { test } from '@japa/runner'
import {
  buildExecution,
  consumptionOf,
  periodIndex,
} from '#modules/finance/domain/budget_execution'

const periods = [
  { id: 'p1', number: 1, name: 'Jan', startDate: '2026-01-01', endDate: '2026-01-31' },
  { id: 'p2', number: 2, name: 'Fev', startDate: '2026-02-01', endDate: '2026-02-28' },
]

test.group('finanças | execução do orçamento (domínio)', () => {
  test('período pela data, incluindo os limites; fora do exercício é -1', ({ assert }) => {
    assert.equal(periodIndex(periods, '2026-01-01'), 0)
    assert.equal(periodIndex(periods, '2026-01-31'), 0)
    assert.equal(periodIndex(periods, '2026-02-28'), 1)
    assert.equal(periodIndex(periods, '2026-03-01'), -1)
  })

  test('por conta × centro × mês, por centro (comprometido, trânsito, realizado, disponível) e sem centro', ({
    assert,
  }) => {
    const x = buildExecution({
      periods,
      lines: [
        {
          accountId: 'A62',
          costCenterId: 'C1',
          periodId: 'p1',
          amount: 100000n,
          nature: 'EXPENSE',
        },
        { accountId: 'A62', costCenterId: 'C1', periodId: 'p2', amount: 50000n, nature: 'EXPENSE' },
        { accountId: 'A62', costCenterId: null, periodId: 'p1', amount: 20000n, nature: 'EXPENSE' },
        {
          accountId: 'A71',
          costCenterId: null,
          periodId: 'p1',
          amount: 900000n,
          nature: 'REVENUE',
        },
      ],
      actuals: [
        {
          accountId: 'A62',
          costCenterId: 'C1',
          periodId: 'p2',
          nature: 'EXPENSE',
          source: 'PROCUREMENT',
          amount: 30000n,
        },
        {
          accountId: 'A62',
          costCenterId: null,
          periodId: 'p1',
          nature: 'EXPENSE',
          source: 'MANUAL',
          amount: 25000n,
        },
        {
          accountId: 'A71',
          costCenterId: null,
          periodId: 'p1',
          nature: 'REVENUE',
          source: 'SALES',
          amount: 950000n,
        },
      ],
      commitments: [{ costCenterId: 'C1', date: '2026-01-15', amount: 40000n }],
      documents: [
        { costCenterId: 'C1', date: '2026-02-10', expensePart: 15000n, inTransit: true },
        // Já no razão: não conta duas vezes.
        { costCenterId: 'C1', date: '2026-02-10', expensePart: 30000n, inTransit: false },
        // Nota de crédito em trânsito: negativa.
        { costCenterId: 'C1', date: '2026-02-11', expensePart: -5000n, inTransit: true },
      ],
    })
    const c1 = x.costCenters.find((c) => c.costCenterId === 'C1')!
    assert.deepEqual(c1.committed, ['400.00', '0.00'])
    assert.deepEqual(c1.inTransit, ['0.00', '100.00'])
    assert.deepEqual(c1.totals, {
      budget: '1500.00',
      committed: '400.00',
      inTransit: '100.00',
      actual: '300.00',
      available: '700.00',
      variance: '1200.00',
    })
    assert.deepEqual(x.withoutCostCenter, [
      { accountId: 'A62', totals: { budget: '200.00', actual: '250.00', available: '-50.00' } },
    ])
    const rev = x.accounts.find((a) => a.accountId === 'A71')!
    assert.deepEqual(rev.totals, { budget: '9000.00', actual: '9500.00', variance: '-500.00' })
    assert.deepInclude(x.totals, {
      expenseBudget: '1700.00',
      expenseActual: '550.00',
      committed: '400.00',
      inTransit: '100.00',
      expenseAvailable: '650.00',
      revenueVariance: '500.00',
    })
    // A activação usa o mesmo consumo (anual).
    const c = consumptionOf({
      actuals: [
        {
          accountId: 'A62',
          costCenterId: 'C1',
          periodId: 'p2',
          nature: 'EXPENSE',
          source: 'X',
          amount: 30000n,
        },
        {
          accountId: 'A71',
          costCenterId: 'C1',
          periodId: 'p2',
          nature: 'REVENUE',
          source: 'X',
          amount: 1n,
        },
      ],
      commitments: [{ costCenterId: 'C1', date: '2026-01-15', amount: 40000n }],
      documents: [{ costCenterId: 'C1', date: '2026-02-10', expensePart: 15000n, inTransit: true }],
    })
    assert.equal(c.byCostCenter.get('C1'), 85000n)
  })
})
