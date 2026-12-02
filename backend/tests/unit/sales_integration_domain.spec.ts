import { test } from '@japa/runner'
import {
  advanceAmounts,
  codeKey,
  documentAmounts,
  receiptAmounts,
  refundAmounts,
  toFunctional,
} from '#modules/sales/domain/integration'

const R = (v: string) =>
  BigInt(v.replace('.', '')) * 10n ** BigInt(10 - (v.split('.')[1]?.length ?? 0))
const ONE = R('1')

test.group('Vendas | integração contabilística — regras (10.12)', () => {
  test('documento: receita por tipo, imposto por código, retenção aplicada, a receber equilibrado', ({
    assert,
  }) => {
    const d = documentAmounts(
      [
        { net: 100000n, isStock: true },
        { net: 33333n, isStock: false },
      ],
      [
        { code: 'IVA 14', kind: 'TAX', amount: 18667n, applied: true },
        { code: 'RF', kind: 'WITHHOLDING', amount: 2167n, applied: true },
        { code: 'RX', kind: 'WITHHOLDING', amount: 999n, applied: false },
      ],
      R('900'),
      [
        { code: 'IVA 14', kind: 'TAX' },
        { code: 'ISE', kind: 'TAX' },
        { code: 'RF', kind: 'WITHHOLDING' },
        { code: 'RX', kind: 'WITHHOLDING' },
      ]
    )
    assert.deepEqual(
      [
        d.amounts.revenue_goods,
        d.amounts.revenue_services,
        d.amounts.tax_iva_14,
        d.amounts.tax_ise,
        d.amounts.wht_rf,
        d.amounts.wht_rx,
      ],
      ['900000.00', '299997.00', '168003.00', '0.00', '19503.00', '0.00']
    )
    // a receber = soma das partes convertidas (equilíbrio exacto)
    assert.equal(d.amounts.receivable, '1348497.00')
    assert.equal(codeKey('tax', 'IVA-14%'), 'tax_iva_14_')
  })

  test('liquidações: diferença de câmbio fecha o lançamento', ({ assert }) => {
    // Factura a 900, recebida a 910: ganho de 10 por unidade.
    const r = receiptAmounts({
      amount: 10000n,
      method: 'TRANSFER',
      dayRate: R('910'),
      cleared: [{ amount: 8000n, rate: R('900') }],
      advance: 2000n,
    })
    assert.deepEqual(
      [
        r.amounts.received,
        r.amounts.received_transfer,
        r.amounts.received_cash,
        r.amounts.receivable,
        r.amounts.advance,
        r.amounts.fx_gain,
        r.amounts.fx_loss,
      ],
      ['91000.00', '91000.00', '0.00', '72000.00', '18200.00', '800.00', '0.00']
    )
    const a = advanceAmounts(10000n, R('880'), R('900'))
    assert.deepEqual(
      [a.amounts.advance, a.amounts.receivable, a.amounts.fx_gain, a.amounts.fx_loss],
      ['88000.00', '90000.00', '0.00', '2000.00']
    )
    const f = refundAmounts(10000n, 'CASH', R('900'), R('920'))
    assert.deepEqual(
      [f.amounts.receivable, f.amounts.paid, f.amounts.paid_cash, f.amounts.fx_loss],
      ['90000.00', '92000.00', '92000.00', '2000.00']
    )
    assert.equal(toFunctional(12345n, ONE), 12345n)
  })
})
