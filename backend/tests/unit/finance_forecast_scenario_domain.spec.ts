import { test } from '@japa/runner'
import {
  aggregate,
  applyScenario,
  collected,
  forecastPeriods,
  parseRate,
  periodOf,
  rateText,
} from '#modules/finance/domain/forecast'

const periods = forecastPeriods('2026-10-15', '2027-01-31')
const at = (date: string) => {
  const i = periodOf(periods, date)
  return i < 0 ? null : periods[i].key
}
const item = (category: string, direction: 'IN' | 'OUT', date: string, functional: bigint) => ({
  level: 2 as const,
  category,
  direction,
  date,
  functional,
  overdue: false,
  periodKey: at(date),
})

test.group('finanças | cenários da previsão (domínio)', () => {
  test('percentagem de cobrança: 0 a 100 com até 4 casas, arredondamento a metade para cima', ({
    assert,
  }) => {
    assert.equal(parseRate('87.5'), 875_000n)
    assert.equal(parseRate('87,5'), 875_000n)
    assert.equal(parseRate('100'), 1_000_000n)
    assert.equal(parseRate('0'), 0n)
    assert.isNull(parseRate('100.0001'))
    assert.isNull(parseRate('-1'))
    assert.isNull(parseRate('1.23456'))
    assert.equal(rateText(875_000n), '87.5000')
    assert.equal(collected(10_001n, 500_000n), 5_001n) // 50,005 → 50,01
    assert.equal(collected(10_000n, 875_000n), 8_750n)
  })

  test('atraso nos recebimentos muda de semana e de mês; o que passa o horizonte fica contado, não some', ({
    assert,
  }) => {
    const base = [
      item('RECEIVABLE', 'IN', '2026-10-16', 100_000n), // S1 → +7 dias = S2
      item('SALES_ORDER', 'IN', '2027-01-08', 50_000n), // S13 → +7 = 15/01 (resto de Janeiro)
      item('RECURRING', 'IN', '2027-01-28', 30_000n), // +7 = 04/02, depois do horizonte
      item('PAYABLE', 'OUT', '2026-10-16', 40_000n), // pagamentos não se adiam
    ]
    const x = applyScenario(
      periods,
      base,
      { delayDays: 7, collectionRate: 1_000_000n, excludedSources: [] },
      []
    )
    const by = (c: string) => x.items.find((i) => i.category === c)!
    assert.deepEqual([by('RECEIVABLE').date, by('RECEIVABLE').periodKey], ['2026-10-23', 'W02'])
    assert.deepEqual(
      [by('SALES_ORDER').date, by('SALES_ORDER').periodKey],
      ['2027-01-15', 'M2027-01']
    )
    assert.deepEqual([by('RECURRING').date, by('RECURRING').periodKey], ['2027-02-04', null])
    assert.deepEqual([by('PAYABLE').date, by('PAYABLE').periodKey], ['2026-10-16', 'W01'])
    assert.deepEqual(x.beyond, { count: 1, inflow: 30_000n, outflow: 0n })
    // A agregação ignora o que está fora do horizonte (que fica contado à parte).
    const agg = aggregate(periods, 0n, x.items)
    const total = agg.rows.reduce((s, r) => s + Number(r.total) * 100, 0)
    assert.equal(Math.round(total), 100_000 + 50_000 + 40_000)
  })

  test('cobrança só nos recebimentos de clientes; exclusão de fontes; linhas manuais intactas', ({
    assert,
  }) => {
    const base = [
      item('RECEIVABLE', 'IN', '2026-10-20', 10_001n),
      item('PAYMENT_IN', 'IN', '2026-10-20', 20_000n), // recebimento já registado: não sofre corte
      item('BUDGET_EXPENSE', 'OUT', '2026-11-30', 70_000n),
      item('PURCHASE_ORDER', 'OUT', '2026-11-10', 5_000n),
    ]
    const manual = [
      { ...item('MANUAL_IN', 'IN', '2026-11-02', 300_000n), level: 2 as const },
      { ...item('MANUAL_OUT', 'OUT', '2026-12-01', 120_000n), level: 2 as const },
    ]
    const x = applyScenario(
      periods,
      base,
      { delayDays: 30, collectionRate: 500_000n, excludedSources: ['BUDGET', 'PURCHASE_ORDERS'] },
      manual
    )
    assert.sameMembers(
      x.items.map((i) => `${i.category}:${i.functional}:${i.date}`),
      [
        'RECEIVABLE:5001:2026-11-19',
        'PAYMENT_IN:20000:2026-10-20',
        'MANUAL_IN:300000:2026-11-02',
        'MANUAL_OUT:120000:2026-12-01',
      ]
    )
    assert.equal(x.uncollected, 5_000n)
    assert.deepEqual(x.excluded, { count: 2, inflow: 0n, outflow: 75_000n })
  })
})
