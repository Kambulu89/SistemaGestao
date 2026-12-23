import { test } from '@japa/runner'
import {
  normalizeBudgetHeader,
  normalizeLines,
  overrunsOf,
  reasonOf,
  versionTotals,
  type StoredLine,
} from '#modules/finance/domain/budgets'

const ACC = '11111111-1111-4111-8111-111111111111'
const ACC_CC = '22222222-2222-4222-8222-222222222222'
const CC1 = '33333333-3333-4333-8333-333333333333'
const CC2 = '44444444-4444-4444-8444-444444444444'
const P1 = '55555555-5555-4555-8555-555555555555'
const P2 = '66666666-6666-4666-8666-666666666666'
const REV = '77777777-7777-4777-8777-777777777777'

const ctx = {
  accounts: new Map([
    [ACC, { requiresCostCenter: false }],
    [ACC_CC, { requiresCostCenter: true }],
  ]),
  costCenters: new Set([CC1, CC2]),
  periods: new Set([P1, P2]),
}

test.group('finanças | orçamento (domínio)', () => {
  test('cabeçalho: código normalizado, nome e controlo BLOCK por omissão', ({ assert }) => {
    const h = normalizeBudgetHeader({ code: ' orc-2026 ', name: 'Orçamento' })
    assert.deepInclude(h, { code: 'ORC-2026', name: 'Orçamento', control: 'BLOCK' })
    assert.isEmpty(h.issues)
    const bad = normalizeBudgetHeader({ code: 'com espaço', name: 'x', control: 'SOFT' })
    assert.sameMembers(
      bad.issues.map((i) => i.path),
      ['code', 'name', 'control']
    )
    assert.isNull(reasonOf('curt'))
    assert.equal(reasonOf('  Reforço  '), 'Reforço')
  })

  test('linhas: conta, centro de custo exigido, período, valor exacto, duplicados (também sem centro) e zeros', ({
    assert,
  }) => {
    const n = normalizeLines(
      [
        { accountId: ACC, costCenterId: null, periodId: P1, amount: '100,25' },
        { accountId: ACC, costCenterId: '', periodId: P2, amount: '0' },
        { accountId: ACC_CC, costCenterId: CC1, periodId: P1, amount: '50' },
      ],
      ctx
    )
    assert.isEmpty(n.issues)
    assert.deepEqual(
      n.lines.map((l) => [l.accountId, l.costCenterId, l.amount]),
      [
        [ACC, null, 10025n],
        [ACC_CC, CC1, 5000n],
      ]
    )
    const bad = normalizeLines(
      [
        { accountId: REV, periodId: P1, amount: '1' },
        { accountId: ACC_CC, periodId: P1, amount: '1' },
        { accountId: ACC, costCenterId: REV, periodId: P1, amount: '1' },
        { accountId: ACC, periodId: REV, amount: '1' },
        { accountId: ACC, periodId: P1, amount: '-1' },
        { accountId: ACC, periodId: P1, amount: 1.5 },
        { accountId: ACC, periodId: P1, amount: '0.001' },
        { accountId: ACC, periodId: P2, amount: '1' },
        { accountId: ACC, costCenterId: null, periodId: P2, amount: '2' },
      ],
      ctx
    )
    assert.deepEqual(
      bad.issues.map((i) => `${i.path}:${i.code}`),
      [
        'lines.0.accountId:ACCOUNT',
        'lines.1.costCenterId:REQUIRED',
        'lines.2.costCenterId:COST_CENTER',
        'lines.3.periodId:PERIOD',
        'lines.4.amount:AMOUNT',
        'lines.6.amount:AMOUNT',
        'lines.8:DUPLICATE',
      ]
    )
    assert.equal(normalizeLines('x', ctx).issues[0].code, 'REQUIRED')
    assert.equal(normalizeLines(new Array(5001).fill({}), ctx).issues[0].code, 'TOO_MANY')
  })

  test('totais e o que fica abaixo do consumido: anual por centro de custo, por conta sem centro, rendimentos sem teto', ({
    assert,
  }) => {
    const lines: StoredLine[] = [
      { accountId: ACC, costCenterId: CC1, periodId: P1, amount: 60000n, nature: 'EXPENSE' },
      { accountId: ACC_CC, costCenterId: CC1, periodId: P2, amount: 40000n, nature: 'EXPENSE' },
      { accountId: ACC, costCenterId: null, periodId: P1, amount: 50000n, nature: 'EXPENSE' },
      { accountId: REV, costCenterId: CC2, periodId: P1, amount: 900000n, nature: 'REVENUE' },
    ]
    assert.deepEqual(versionTotals(lines), { expense: 150000n, revenue: 900000n })
    const consumption = {
      byCostCenter: new Map([
        [CC1, 100000n], // exactamente o orçado: não acusa
        [CC2, 999999n], // só há rendimento no CC2: sem teto
      ]),
      byAccountWithoutCostCenter: new Map([[ACC, 50001n]]),
    }
    assert.deepEqual(overrunsOf(lines, consumption), [
      { kind: 'ACCOUNT', id: ACC, budgeted: '500.00', consumed: '500.01', shortfall: '0.01' },
    ])
    // Um centro de custo retirado da revisão, que estava na versão activa, também é acusado.
    assert.deepEqual(
      overrunsOf(lines.slice(2, 3), consumption, { costCenters: [CC1], accounts: [] }).map((o) => [
        o.kind,
        o.id,
        o.budgeted,
        o.shortfall,
      ]),
      [
        ['ACCOUNT', ACC, '500.00', '0.01'],
        ['COST_CENTER', CC1, '0.00', '1000.00'],
      ]
    )
  })
})
