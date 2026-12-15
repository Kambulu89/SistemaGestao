import { test } from '@japa/runner'
import {
  cents,
  dbCents,
  dbRate,
  eventOf,
  maskIdentifier,
  money,
  movementAmounts,
  normalizeAccount,
  normalizeCount,
  normalizeMovement,
  normalizeTransfer,
  RATE_ONE,
  toFunctional,
  transferAmounts,
} from '#modules/finance/domain/treasury'

const UUID = '3f1c9a52-6a7e-4f1c-9c3e-1a2b3c4d5e6f'
const UUID2 = '7b2d4e61-1c3a-4b5d-8e9f-0a1b2c3d4e5f'

test.group('Finanças | regras da tesouraria (11.1)', () => {
  test('dinheiro em cêntimos: vírgula ou ponto, até 2 casas, sinal só quando permitido', ({
    assert,
  }) => {
    assert.equal(cents('1 000'), null)
    assert.equal(cents('1000,5'), 100050n)
    assert.equal(cents('0.01'), 1n)
    assert.equal(cents('1.005'), null)
    assert.equal(cents('-5'), null)
    assert.equal(cents('-5', true), -500n)
    assert.equal(cents(12), 1200n)
    assert.equal(cents(null), null)
    assert.equal(dbCents('-12.30'), -1230n)
    assert.equal(money(-1230n), '-12.30')
    assert.equal(money(5n), '0.05')
    assert.equal(dbRate('900.0000000000'), 900n * RATE_ONE)
    // Conversão com arredondamento a metade para cima.
    assert.equal(toFunctional(1n, dbRate('0.5')), 1n)
    assert.equal(toFunctional(1000n, dbRate('900')), 900000n)
  })

  test('conta: banco exige conta bancária; caixa exige moeda; saldo inicial com data', ({
    assert,
  }) => {
    const bank = normalizeAccount({ kind: 'BANK', code: 'bco', name: 'Banco', legalEntityId: UUID })
    assert.includeMembers(
      bank.issues.map((i) => i.path),
      ['bankAccountId']
    )
    const cash = normalizeAccount({
      kind: 'CASH',
      code: 'cx 1',
      name: 'Caixa',
      legalEntityId: UUID,
      currency: 'aoa',
      openingBalance: '0',
    })
    assert.includeMembers(
      cash.issues.map((i) => i.path),
      ['code', 'openingBalance', 'openingDate']
    )
    const okCash = normalizeAccount({
      kind: 'CASH',
      code: 'cx1',
      name: 'Caixa',
      legalEntityId: UUID,
      currency: 'aoa',
      openingBalance: '50,00',
      openingDate: '2026-01-01',
      bankAccountId: UUID2,
    })
    assert.deepInclude(okCash, {
      code: 'CX1',
      currency: 'AOA',
      opening: 5000n,
      bankAccountId: null,
      issues: [],
    })
  })

  test('movimento e transferência: chave, montante positivo, data não futura, contas diferentes', ({
    assert,
  }) => {
    const m = normalizeMovement(
      { requestKey: 'abc', amount: '0', valueDate: '2026-12-31', direction: 'X' },
      '2026-06-01'
    )
    assert.includeMembers(
      m.issues.map((i) => i.path),
      ['requestKey', 'accountId', 'direction', 'amount', 'valueDate', 'categoryId', 'description']
    )
    const good = normalizeMovement(
      {
        requestKey: 'pedido-0001',
        accountId: UUID,
        direction: 'IN',
        amount: '10.5',
        valueDate: '2026-06-01',
        categoryId: UUID2,
        description: '  Juros  ',
      },
      '2026-06-01'
    )
    assert.deepInclude(good, { amount: 1050n, description: 'Juros', issues: [] })
    const t = normalizeTransfer(
      {
        requestKey: 'pedido-0002',
        fromAccountId: UUID,
        toAccountId: UUID,
        amount: '5',
        amountIn: '-1',
        valueDate: '2026-06-01',
      },
      '2026-06-01'
    )
    assert.includeMembers(
      t.issues.map((i) => i.path),
      ['toAccountId', 'amountIn']
    )
  })

  test('contagem da caixa: diferença exige motivo', ({ assert }) => {
    assert.deepEqual(normalizeCount({ counted: '100' }, 10000n).issues, [])
    const short = normalizeCount({ counted: '90' }, 10000n)
    assert.equal(short.difference, -1000n)
    assert.include(
      short.issues.map((i) => i.path),
      'reason'
    )
    assert.deepEqual(normalizeCount({ counted: '90', reason: 'Falta de 10' }, 10000n).issues, [])
    assert.include(
      normalizeCount({ counted: '-1' }, 0n).issues.map((i) => i.path),
      'counted'
    )
  })

  test('montantes contabilísticos: todas as chaves (as não usadas a 0); transferência com diferença de câmbio', ({
    assert,
  }) => {
    const m = movementAmounts({
      amount: 1000n,
      rate: dbRate('900'),
      accountKind: 'BANK',
      accountCode: 'BUSD',
      categoryCode: 'JUROS',
      allAccounts: ['BUSD', 'CX'],
      allCategories: ['JUROS', 'RENDAS'],
    })
    assert.deepEqual(m.amounts, {
      amount: '9000.00',
      cash: '0.00',
      bank: '9000.00',
      account_busd: '9000.00',
      account_cx: '0.00',
      category_juros: '9000.00',
      category_rendas: '0.00',
    })
    const gain = transferAmounts({
      out: { amount: 900000n, rate: RATE_ONE, kind: 'BANK', code: 'BCO' },
      in: { amount: 1100n, rate: dbRate('900'), kind: 'BANK', code: 'BUSD' },
      allAccounts: ['BCO', 'BUSD', 'CX'],
    })
    assert.deepInclude(gain.amounts, {
      out_bank: '9000.00',
      in_bank: '9900.00',
      fx_gain: '900.00',
      fx_loss: '0.00',
      in_cx: '0.00',
      out_cx: '0.00',
    })
    // Equilíbrio: entrada + perda = saída + ganho.
    const n = (k: string) => Number(gain.amounts[k])
    assert.equal(n('in_bank') + n('fx_loss'), n('out_bank') + n('fx_gain'))
    const same = transferAmounts({
      out: { amount: 500n, rate: RATE_ONE, kind: 'BANK', code: 'BCO' },
      in: { amount: 500n, rate: RATE_ONE, kind: 'CASH', code: 'CX' },
    })
    assert.deepInclude(same.amounts, {
      out_bank: '5.00',
      in_cash: '5.00',
      in_bank: '0.00',
      fx_gain: '0.00',
      fx_loss: '0.00',
    })
  })

  test('nomes dos eventos e mascaramento do identificador bancário', ({ assert }) => {
    assert.equal(eventOf('MANUAL', 'IN'), 'MANUAL_IN')
    assert.equal(eventOf('MANUAL', 'OUT'), 'MANUAL_OUT')
    assert.equal(eventOf('CASH_DIFFERENCE', 'OUT'), 'CASH_SHORTAGE')
    assert.equal(eventOf('CASH_DIFFERENCE', 'IN'), 'CASH_OVERAGE')
    assert.equal(eventOf('OPENING', 'IN'), 'OPENING_BALANCE')
    assert.equal(eventOf('TRANSFER', 'OUT'), 'TRANSFER')
    assert.equal(maskIdentifier('AO06 0000 0000 0000 0001 2345 6'), '••••••••3456')
    assert.equal(maskIdentifier('123'), '••••')
    assert.isNull(maskIdentifier(null))
  })
})
