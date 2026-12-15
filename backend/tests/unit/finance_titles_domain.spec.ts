import { test } from '@japa/runner'
import {
  agingBucket,
  agingOf,
  daysOverdue,
  normalizePlan,
  schedule,
} from '#modules/finance/domain/titles'

const plan = [
  { seq: 1, dueDate: '2026-01-10', amount: 40000n },
  { seq: 2, dueDate: '2026-02-10', amount: 40000n },
  { seq: 3, dueDate: '2026-03-10', amount: 30000n },
]

test.group('Finanças | regras da carteira de títulos (11.2)', () => {
  test('calendário: o liquidado abate as prestações mais antigas; atraso por prestação', ({
    assert,
  }) => {
    const rows = schedule(plan, 110000n, 50000n, '2026-02-20')
    assert.deepEqual(
      rows.map((r) => [r.seq, r.amount, r.paid, r.open, r.daysOverdue, r.bucket]),
      [
        [1, 40000n, 40000n, 0n, 0, null],
        [2, 40000n, 10000n, 30000n, 10, 'D1_30'],
        [3, 30000n, 0n, 30000n, 0, 'CURRENT'],
      ]
    )
    assert.deepEqual(agingOf(rows), {
      CURRENT: 30000n,
      D1_30: 30000n,
      D31_60: 0n,
      D61_90: 0n,
      D90_PLUS: 0n,
    })
  })

  test('total alterado depois do plano: o excesso vai para a última, a falta tira-se das últimas', ({
    assert,
  }) => {
    // Nota de débito de 50: a última prestação sobe.
    assert.deepEqual(
      schedule(plan, 115000n, 0n, '2026-01-01').map((r) => r.amount),
      [40000n, 40000n, 35000n]
    )
    // Nota de crédito de 500: a última desaparece e a segunda baixa.
    assert.deepEqual(
      schedule(plan, 60000n, 0n, '2026-01-01').map((r) => r.amount),
      [40000n, 20000n, 0n]
    )
    // Liquidado acima do total não gera valor negativo.
    assert.deepEqual(
      schedule(plan, 110000n, 999999n, '2026-01-01').map((r) => r.open),
      [0n, 0n, 0n]
    )
  })

  test('antiguidade e dias de atraso', ({ assert }) => {
    assert.equal(daysOverdue('2026-03-01', '2026-02-01'), 0)
    assert.equal(daysOverdue('2026-01-01', '2026-03-02'), 60)
    assert.equal(agingBucket('2026-01-01', '2026-01-01'), 'CURRENT')
    assert.equal(agingBucket('2026-01-01', '2026-03-02'), 'D31_60')
    assert.equal(agingBucket('2026-01-01', '2026-04-01'), 'D61_90')
    assert.equal(agingBucket('2025-01-01', '2026-04-01'), 'D90_PLUS')
  })

  test('novo plano: motivo, datas crescentes e não anteriores à emissão, soma igual ao total', ({
    assert,
  }) => {
    const title = { total: 110000n, issueDate: '2026-01-01' }
    const bad = normalizePlan(
      {
        reason: 'x',
        installments: [
          { dueDate: '2025-12-31', amount: '500' },
          { dueDate: '2025-12-30', amount: '0' },
        ],
      },
      title
    )
    assert.includeMembers(
      bad.issues.map((i) => `${i.path}:${i.code}`),
      ['reason:REQUIRED', 'installments.0.dueDate:BEFORE_ISSUE', 'installments.1.amount:INVALID']
    )
    const sum = normalizePlan(
      { reason: 'Acordo', installments: [{ dueDate: '2026-02-01', amount: '1000' }] },
      title
    )
    assert.deepEqual(
      sum.issues.map((i) => i.code),
      ['SUM_MISMATCH']
    )
    const good = normalizePlan(
      {
        reason: 'Acordo em duas vezes',
        installments: [
          { dueDate: '2026-02-01', amount: '600' },
          { dueDate: '2026-03-01', amount: '500,00' },
        ],
      },
      title
    )
    assert.deepEqual(good.issues, [])
    assert.deepEqual(
      good.installments.map((i) => [i.seq, i.amount]),
      [
        [1, 60000n],
        [2, 50000n],
      ]
    )
    assert.lengthOf(
      normalizePlan(
        { reason: 'Acordo', installments: Array.from({ length: 61 }, () => ({})) },
        title
      ).issues.filter((i) => i.path === 'installments'),
      1
    )
  })
})
