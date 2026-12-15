import { test } from '@japa/runner'
import {
  autoMatch,
  checkGroup,
  dayDiff,
  nearCandidates,
  normalizeRules,
  reconciliationSummary,
  referenceMatches,
  STRICT_RULES,
  type RecLine,
  type RecTx,
} from '#modules/finance/domain/reconciliation'

const line = (id: string, v: Partial<RecLine> = {}): RecLine => ({
  id,
  direction: 'CREDIT',
  amount: 50_000n,
  date: '2026-11-10',
  bankReference: null,
  description: 'Transferência',
  ...v,
})
const tx = (id: string, v: Partial<RecTx> = {}): RecTx => ({
  id,
  direction: 'IN',
  amount: 50_000n,
  date: '2026-11-10',
  reference: null,
  ...v,
})
const W3 = { dateWindowDays: 3, amountTolerance: 0n }

test.group('Finanças | conciliação bancária: regras puras (11.6)', () => {
  test('regras: janela de 0 a 31 dias e tolerância em cêntimos; sem regra é o estrito', ({
    assert,
  }) => {
    assert.deepEqual(STRICT_RULES, { dateWindowDays: 0, amountTolerance: 0n })
    const ok = normalizeRules({ dateWindowDays: 3, amountTolerance: '2,50' })
    assert.deepEqual(ok.issues, [])
    assert.deepEqual(ok.rules, { dateWindowDays: 3, amountTolerance: 250n })
    for (const bad of [
      { dateWindowDays: -1, amountTolerance: '0' },
      { dateWindowDays: 32, amountTolerance: '0' },
      { dateWindowDays: 1.5, amountTolerance: '0' },
      { dateWindowDays: 1, amountTolerance: '-1' },
      { dateWindowDays: 1, amountTolerance: '0.001' },
      { dateWindowDays: 1, amountTolerance: 0.1 + 0.2 },
    ])
      assert.isNotEmpty(normalizeRules(bad).issues, JSON.stringify(bad))
    assert.equal(dayDiff('2026-02-27', '2026-03-02'), 3)
    assert.equal(dayDiff('2026-03-02', '2026-02-27'), -3)
  })

  test('automática 1:1 só quando a escolha é única nos dois sentidos; o resto fica para revisão', ({
    assert,
  }) => {
    // Montante, sentido e data exactos: liga.
    let r = autoMatch([line('L1')], [tx('T1'), tx('T2', { amount: 50_001n })], STRICT_RULES)
    assert.deepEqual(r.matches, [
      {
        lineId: 'L1',
        transactionId: 'T1',
        criteria: { amount: '500.00', dateDiffDays: 0, reference: null },
      },
    ])
    // Fora da janela (estrita) não liga; dentro da janela de 3 dias liga, com a diferença de dias explicada.
    assert.lengthOf(
      autoMatch([line('L1')], [tx('T1', { date: '2026-11-12' })], STRICT_RULES).matches,
      0
    )
    r = autoMatch([line('L1')], [tx('T1', { date: '2026-11-12' })], W3)
    assert.equal(r.matches[0].criteria.dateDiffDays, 2)
    // Sentido contrário nunca.
    assert.lengthOf(autoMatch([line('L1', { direction: 'DEBIT' })], [tx('T1')], W3).matches, 0)
    // Dois movimentos iguais: ambíguo.
    r = autoMatch([line('L1')], [tx('T1'), tx('T2')], W3)
    assert.lengthOf(r.matches, 0)
    assert.deepEqual(r.ambiguous, [
      { lineId: 'L1', reason: 'MULTIPLE_CANDIDATES', candidateIds: ['T1', 'T2'] },
    ])
    // ... a referência desempata.
    r = autoMatch(
      [line('L1', { description: 'TRF recebida ft a/12' })],
      [tx('T1', { reference: 'FT A/11' }), tx('T2', { reference: 'FT A/12' })],
      W3
    )
    assert.deepEqual(r.matches, [
      {
        lineId: 'L1',
        transactionId: 'T2',
        criteria: { amount: '500.00', dateDiffDays: 0, reference: 'FT A/12' },
      },
    ])
    // Duas linhas iguais e um movimento: disputado, nenhuma liga.
    r = autoMatch([line('L1'), line('L2')], [tx('T1')], W3)
    assert.lengthOf(r.matches, 0)
    assert.deepEqual(
      r.ambiguous.map((a) => [a.lineId, a.reason]),
      [
        ['L1', 'CONTESTED'],
        ['L2', 'CONTESTED'],
      ]
    )
    // Duas linhas e dois movimentos iguais: tudo ambíguo (nada se adivinha pela ordem).
    r = autoMatch([line('L1'), line('L2')], [tx('T1'), tx('T2')], W3)
    assert.lengthOf(r.matches, 0)
    assert.lengthOf(r.ambiguous, 2)
    // Com referências, cada uma liga ao seu.
    r = autoMatch(
      [line('L1', { bankReference: 'RC-001' }), line('L2', { bankReference: 'RC-002' })],
      [tx('T1', { reference: 'rc 002' }), tx('T2', { reference: 'RC-001' })],
      W3
    )
    assert.deepEqual(
      r.matches.map((m) => [m.lineId, m.transactionId]),
      [
        ['L1', 'T2'],
        ['L2', 'T1'],
      ]
    )
    // Referência com menos de 3 caracteres não conta.
    assert.isFalse(
      referenceMatches(line('L1', { description: 'A1 pago' }), tx('T', { reference: 'A1' }))
    )
  })

  test('candidatos próximos só com tolerância, nunca automáticos', ({ assert }) => {
    const l = line('L1', { amount: 100_000n })
    const t = [tx('T1', { amount: 99_850n }), tx('T2', { amount: 99_000n })]
    assert.deepEqual(nearCandidates(l, t, W3), [])
    assert.deepEqual(nearCandidates(l, t, { dateWindowDays: 3, amountTolerance: 200n }), [
      { transactionId: 'T1', difference: '-1.50' },
    ])
    assert.lengthOf(autoMatch([l], t, { dateWindowDays: 3, amountTolerance: 200n }).matches, 0)
  })

  test('grupo manual: 1:N fechado sem diferença; nunca N:M; um lado só se somar zero', ({
    assert,
  }) => {
    const codes = (i: { code: string }[]) => i.map((x) => x.code)
    // Uma linha de 1 000 = dois recebimentos de 600 e 400.
    assert.deepEqual(
      checkGroup(
        [line('L1', { amount: 100_000n })],
        [tx('T1', { amount: 60_000n }), tx('T2', { amount: 40_000n })]
      ),
      []
    )
    // Comissão: linha 1 000 de crédito = recebimento 1 015 − comissão 15.
    assert.deepEqual(
      checkGroup(
        [line('L1', { amount: 100_000n })],
        [tx('T1', { amount: 101_500n }), tx('T2', { direction: 'OUT', amount: 1_500n })]
      ),
      []
    )
    assert.deepEqual(
      codes(checkGroup([line('L1', { amount: 100_000n })], [tx('T1', { amount: 99_850n })])),
      ['UNBALANCED']
    )
    assert.include(
      checkGroup([line('L1', { amount: 100_000n })], [tx('T1', { amount: 99_850n })])[0].message,
      '1.50'
    )
    assert.include(
      codes(checkGroup([line('L1'), line('L2')], [tx('T1'), tx('T2')])),
      'MANY_TO_MANY'
    )
    assert.deepEqual(codes(checkGroup([line('L1')], [])), ['TOO_FEW', 'UNBALANCED'])
    // Movimento e o seu estorno (sem linha do banco): somam zero.
    assert.deepEqual(checkGroup([], [tx('T1'), tx('T2', { direction: 'OUT' })]), [])
    // Débito e o crédito que o anula no banco.
    assert.deepEqual(checkGroup([line('L1'), line('L2', { direction: 'DEBIT' })], []), [])
  })

  test('resumo banco × tesouraria sem vírgula flutuante', ({ assert }) => {
    const s = reconciliationSummary({
      bankOpening: 100_000n,
      bankClosing: 145_050n,
      bookOpening: 100_000n,
      bookClosing: 150_000n,
      unreconciledLines: -5_000n,
      unreconciledTransactions: -50n,
    })
    assert.deepEqual(s, {
      bankOpening: '1000.00',
      bankClosing: '1450.50',
      bookOpening: '1000.00',
      bookClosing: '1500.00',
      openingDifference: '0.00',
      closingDifference: '-49.50',
      unreconciledLines: '-50.00',
      unreconciledTransactions: '-0.50',
      unexplained: '0.00',
    })
    // Um movimento a mais na tesouraria que ninguém concilia nem aparece por conciliar: diferença por explicar.
    assert.equal(
      reconciliationSummary({
        bankOpening: 0n,
        bankClosing: 1_000n,
        bookOpening: 0n,
        bookClosing: 1_500n,
        unreconciledLines: 0n,
        unreconciledTransactions: 0n,
      }).unexplained,
      '-5.00'
    )
  })
})
