import { test } from '@japa/runner'
import { buildStatement, centsText, toCents, type Movement } from '#shared/account_statement'

const movement = (
  date: string,
  debit: bigint,
  credit: bigint,
  x: Partial<Movement> = {}
): Movement => ({
  kind: debit ? 'INVOICE' : 'RECEIPT',
  documentId: date,
  reference: date,
  date,
  at: date,
  legalEntity: { id: 'a', code: 'A' },
  currency: 'AOA',
  debit,
  credit,
  ...x,
})

test.group('conta corrente | cálculo', () => {
  test('cêntimos exactos, com sinal', ({ assert }) => {
    assert.equal(toCents('12345678901234567.89'), 1_234_567_890_123_456_789n)
    assert.equal(toCents('-0.05'), -5n)
    assert.equal(centsText(-5n), '-0.05')
    assert.equal(centsText(100n), '1.00')
  })

  test('saldo anterior, saldo corrido e grupos por entidade e moeda, sem converter', ({
    assert,
  }) => {
    const all = [
      movement('2026-03-10', 0n, 4_000n),
      movement('2026-01-05', 10_000n, 0n),
      movement('2026-03-01', 500n, 0n),
      movement('2026-04-01', 700n, 0n),
      movement('2026-02-01', 200n, 0n, { currency: 'USD' }),
    ]
    const s = buildStatement(all, { from: '2026-03-01', to: '2026-03-31' }, 'DEBIT')
    assert.deepEqual(
      s.groups.map((g) => [g.currency, g.opening, g.closing, g.movements.map((m) => m.balance)]),
      [
        ['AOA', '100.00', '65.00', ['105.00', '65.00']],
        // Sem movimentos no período, o saldo anterior continua à vista.
        ['USD', '2.00', '2.00', []],
      ]
    )
    // Na conta de um fornecedor o crédito é que aumenta o saldo.
    assert.equal(buildStatement(all, { currency: 'AOA' }, 'CREDIT').groups[0].closing, '-72.00')
  })
})
