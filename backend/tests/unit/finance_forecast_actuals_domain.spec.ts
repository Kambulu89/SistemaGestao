import { test } from '@japa/runner'
import { balanceAlerts, compareActuals, deviationPct } from '#modules/finance/domain/forecast'

const periods = [
  { key: 'W01', label: 'S1', start: '2026-03-02', end: '2026-03-08' },
  { key: 'W02', label: 'S2', start: '2026-03-09', end: '2026-03-15' },
  { key: 'W03', label: 'S3', start: '2026-03-16', end: '2026-03-22' },
]
const summary = [
  { opening: '1000.00', inflow: '500.00', outflow: '0.00', closing: '1500.00' },
  { opening: '1500.00', inflow: '0.00', outflow: '300.00', closing: '1200.00' },
  { opening: '1200.00', inflow: '100.00', outflow: '0.00', closing: '1300.00' },
]

test.group('finanças | previsto vs real e saldo mínimo (domínio)', () => {
  test('desvio %: exacto, arredondado e nulo com previsto 0', ({ assert }) => {
    assert.equal(deviationPct(55_000n, 50_000n), '10.00')
    assert.equal(deviationPct(0n, 30_000n), '-100.00')
    assert.equal(deviationPct(10_000n, 30_000n), '-66.67')
    assert.equal(deviationPct(20_000n, 30_000n), '-33.33')
    assert.equal(deviationPct(1n, 3n), '-66.67')
    assert.equal(deviationPct(-5_000n, -10_000n), '50.00') // previsto negativo: sobre o valor absoluto
    assert.isNull(deviationPct(12_345n, 0n))
    assert.isNull(deviationPct(0n, 0n))
  })

  test('fechado, em curso e futuro; real anterior entra no primeiro; câmbio separado do valor', ({
    assert,
  }) => {
    const r = compareActuals(
      periods,
      summary,
      [
        { date: '2026-03-01', direction: 'IN', functional: 10_000n, atVersionRate: 10_000n }, // antes de S1 → S1
        { date: '2026-03-04', direction: 'IN', functional: 45_000n, atVersionRate: 45_000n },
        { date: '2026-03-10', direction: 'OUT', functional: 31_000n, atVersionRate: 30_000n }, // 10,00 de câmbio
        { date: '2026-03-10', direction: 'IN', functional: 2_500n, atVersionRate: 2_500n }, // previsto 0 em S2
        { date: '2026-03-20', direction: 'IN', functional: 99_999n, atVersionRate: 99_999n }, // futuro: ignorado
      ],
      '2026-03-12'
    )
    assert.deepEqual(
      r.rows.map((x) => x.status),
      ['CLOSED', 'CURRENT', 'FUTURE']
    )
    assert.deepEqual(r.rows[0].actual, {
      inflow: '550.00',
      outflow: '0.00',
      net: '550.00',
      closing: '1550.00',
    })
    assert.deepInclude(r.rows[0].deviation!, {
      inflow: '50.00',
      inflowPct: '10.00',
      outflowPct: null,
    })
    assert.deepInclude(r.rows[1].deviation!, {
      inflow: '25.00',
      inflowPct: null, // previsto 0
      outflow: '10.00',
      outflowPct: '3.33',
      net: '15.00',
      exchange: '-10.00',
      value: '25.00',
      closing: '65.00', // 1 265 real − 1 200 previsto
    })
    assert.isNull(r.rows[2].actual)
    assert.isNull(r.rows[2].deviation)
    assert.equal(r.totals.periods, 2)
    assert.deepEqual(r.totals.actual, { inflow: '575.00', outflow: '310.00', net: '265.00' })
    assert.deepInclude(r.totals.deviation, { net: '65.00', netPct: '32.50' })
  })

  test('sem taxa na versão: câmbio e valor nulos (não inventados)', ({ assert }) => {
    const r = compareActuals(
      periods,
      summary,
      [{ date: '2026-03-04', direction: 'IN', functional: 50_000n, atVersionRate: null }],
      '2026-03-30'
    )
    assert.isNull(r.rows[0].deviation!.exchange)
    assert.isNull(r.rows[0].deviation!.value)
    assert.equal(r.rows[1].deviation!.exchange, '0.00')
  })

  test('saldo mínimo: abaixo do mínimo e negativo; acima não alerta; sem mínimo só negativos', ({
    assert,
  }) => {
    const s = [{ closing: '1500.00' }, { closing: '999.99' }, { closing: '-0.01' }]
    assert.deepEqual(balanceAlerts(periods, s, 100_000n), [
      { key: 'W02', label: 'S2', closing: '999.99', shortfall: '0.01', negative: false },
      { key: 'W03', label: 'S3', closing: '-0.01', shortfall: '1000.01', negative: true },
    ])
    assert.deepEqual(balanceAlerts(periods, s, 99_999n), [
      { key: 'W03', label: 'S3', closing: '-0.01', shortfall: '1000.00', negative: true },
    ])
    assert.deepEqual(balanceAlerts(periods, s, null), [
      { key: 'W03', label: 'S3', closing: '-0.01', shortfall: '0.01', negative: true },
    ])
    assert.deepEqual(
      balanceAlerts(periods, [{ closing: '1.00' }, { closing: '1.00' }, { closing: '1.00' }], 0n),
      []
    )
  })
})
