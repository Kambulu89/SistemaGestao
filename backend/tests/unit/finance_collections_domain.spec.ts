import { test } from '@japa/runner'
import {
  discountFor,
  interestFor,
  levelsReached,
  normalizeVersion,
  rate,
  rateText,
  versionAt,
  type PolicyTerms,
} from '#modules/finance/domain/collections'

const terms = (x: Partial<PolicyTerms> = {}): PolicyTerms => ({
  interestRate: 120_000n, // 12 %
  dayCount: 365,
  graceDays: 5,
  discountRate: 20_000n, // 2 %
  discountDays: 10,
  levels: [
    { days: 1, action: 'REMINDER', instructions: null },
    { days: 30, action: 'CALL', instructions: 'Ligar ao responsável' },
    { days: 60, action: 'LETTER', instructions: null },
  ],
  ...x,
})

test.group('Finanças | políticas de cobrança: regras puras (11.8)', () => {
  test('taxas com 4 casas, sem vírgula flutuante', ({ assert }) => {
    assert.equal(rate('12'), 120_000n)
    assert.equal(rate('2,5'), 25_000n)
    assert.equal(rate('0.0001'), 1n)
    assert.isNull(rate('100.0001'))
    assert.isNull(rate('-1'))
    assert.isNull(rate('1.23456'))
    assert.isNull(rate(0.1 + 0.2))
    assert.equal(rateText(125_000n), '12.5000')
  })

  test('versão: níveis crescentes, desconto com taxa e dias, fonte e base de dias', ({
    assert,
  }) => {
    const ok = normalizeVersion({
      validFrom: '2026-01-01',
      interestRate: '12',
      dayCount: 365,
      graceDays: 5,
      discountRate: '2',
      discountDays: 10,
      source: 'Condições gerais de venda',
      levels: [
        { days: 1, action: 'REMINDER' },
        { days: 30, action: 'CALL', instructions: ' Ligar ' },
      ],
    })
    assert.deepEqual(ok.issues, [])
    assert.equal(ok.terms.levels[1].instructions, 'Ligar')
    const codes = (raw: Record<string, unknown>) =>
      normalizeVersion({
        validFrom: '2026-01-01',
        interestRate: '12',
        dayCount: 365,
        graceDays: 0,
        source: 'Contrato n.º 1',
        levels: [],
        ...raw,
      }).issues.map((i) => `${i.path}:${i.code}`)
    assert.deepEqual(codes({}), [])
    assert.include(codes({ dayCount: 366 }), 'dayCount:INVALID')
    assert.include(codes({ discountRate: '2', discountDays: 0 }), 'discountDays:INVALID')
    assert.include(codes({ source: 'x' }), 'source:REQUIRED')
    assert.include(
      codes({
        levels: [
          { days: 30, action: 'CALL' },
          { days: 30, action: 'LETTER' },
        ],
      }),
      'levels.1:ORDER'
    )
    assert.include(codes({ levels: [{ days: 5, action: 'SMS' }] }), 'levels.0:INVALID')
    assert.include(codes({ validFrom: '01/01/2026' }), 'validFrom:REQUIRED')
  })

  test('juro de mora simples, depois da tolerância, arredondado ao cêntimo', ({ assert }) => {
    // 550,00 × 12 % × (40 − 5) / 365 = 6,3288 → 6,33
    assert.equal(interestFor(55_000n, 40, terms()), 633n)
    assert.equal(interestFor(55_000n, 5, terms()), 0n)
    assert.equal(interestFor(55_000n, 0, terms()), 0n)
    assert.equal(interestFor(55_000n, 40, terms({ interestRate: 0n })), 0n)
    // Base 360: 550 × 12 % × 35 / 360 = 6,4166 → 6,42
    assert.equal(interestFor(55_000n, 40, terms({ dayCount: 360 })), 642n)
  })

  test('desconto de pronto pagamento só dentro dos dias; versão em vigor; níveis atingidos', ({
    assert,
  }) => {
    assert.deepEqual(discountFor(55_000n, '2026-03-01', '2026-03-11', terms()), {
      amount: 1_100n,
      until: '2026-03-11',
    })
    assert.isNull(discountFor(55_000n, '2026-03-01', '2026-03-12', terms()))
    assert.isNull(
      discountFor(55_000n, '2026-03-01', '2026-03-02', terms({ discountRate: 0n, discountDays: 0 }))
    )
    const vs = [
      { id: 'a', validFrom: '2026-01-01' },
      { id: 'b', validFrom: '2026-07-01' },
    ]
    assert.equal(versionAt(vs, '2026-06-30')?.id, 'a')
    assert.equal(versionAt(vs, '2026-07-01')?.id, 'b')
    assert.isNull(versionAt(vs, '2025-12-31'))
    assert.deepEqual(
      levelsReached(terms().levels, 40).map((l) => [l.levelNo, l.action]),
      [
        [1, 'REMINDER'],
        [2, 'CALL'],
      ]
    )
    assert.lengthOf(levelsReached(terms().levels, 0), 0)
  })
})
