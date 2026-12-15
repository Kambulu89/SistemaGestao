import { test } from '@japa/runner'
import { normalizePayment, partyKey } from '#modules/finance/domain/payments'

const T1 = '3f1c9a52-6a7e-4f1c-9c3e-1a2b3c4d5e6f'
const T2 = '7b2d4e61-1c3a-4b5d-8e9f-0a1b2c3d4e5f'
const A = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
const base = {
  requestKey: 'pedido-0001',
  accountId: A,
  method: 'TRANSFER',
  reference: 'TRF-1',
  valueDate: '2026-06-01',
}

test.group('Finanças | regras dos pagamentos e recebimentos (11.3)', () => {
  test('pagamento (saída): todo afectado, referência obrigatória, títulos sem repetição', ({
    assert,
  }) => {
    const p = normalizePayment(
      {
        ...base,
        direction: 'OUT',
        amount: '100',
        allocations: [{ titleId: T1, amount: '60' }],
      },
      '2026-06-01'
    )
    assert.deepEqual(
      p.issues.map((i) => `${i.path}:${i.code}`),
      ['amount:UNALLOCATED']
    )
    const dup = normalizePayment(
      {
        ...base,
        direction: 'OUT',
        reference: '',
        amount: '100',
        allocations: [
          { titleId: T1, amount: '50' },
          { titleId: T1, amount: '50' },
        ],
      },
      '2026-06-01'
    )
    assert.includeMembers(
      dup.issues.map((i) => `${i.path}:${i.code}`),
      ['reference:REQUIRED', 'allocations.1.titleId:DUPLICATE']
    )
  })

  test('recebimento (entrada): excedente só como adiantamento aceite; nunca acima do montante', ({
    assert,
  }) => {
    const raw = {
      ...base,
      direction: 'IN',
      amount: '1000',
      allocations: [
        { titleId: T1, amount: '400' },
        { titleId: T2, amount: '300' },
      ],
    }
    assert.deepEqual(
      normalizePayment(raw, '2026-06-01').issues.map((i) => i.code),
      ['UNALLOCATED']
    )
    const ok = normalizePayment({ ...raw, acceptAdvance: true }, '2026-06-01')
    assert.deepEqual(ok.issues, [])
    assert.equal(ok.advance, 30000n)
    assert.deepEqual(
      normalizePayment({ ...raw, amount: '600' }, '2026-06-01').issues.map((i) => i.code),
      ['OVER_ALLOCATED']
    )
    // Em numerário a referência é facultativa; data futura recusada.
    const cash = normalizePayment(
      { ...raw, method: 'CASH', reference: '', amount: '700', valueDate: '2026-06-02' },
      '2026-06-01'
    )
    assert.deepEqual(
      cash.issues.map((i) => `${i.path}:${i.code}`),
      ['valueDate:FUTURE']
    )
  })

  test('validações gerais e contraparte', ({ assert }) => {
    const p = normalizePayment({ direction: 'X', method: 'PIX', amount: '0' }, '2026-06-01')
    assert.includeMembers(
      p.issues.map((i) => i.path),
      ['requestKey', 'accountId', 'direction', 'method', 'amount', 'valueDate', 'allocations']
    )
    assert.equal(partyKey({ partner_id: T1, party_label: 'X' }), `p:${T1}`)
    assert.equal(partyKey({ partner_id: null, party_label: 'IRT' }), 'l:IRT')
  })
})
