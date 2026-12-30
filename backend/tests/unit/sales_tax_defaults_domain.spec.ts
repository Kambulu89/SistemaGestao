import { test } from '@japa/runner'
import { orderTaxCodes, suggestedCodes } from '#modules/sales/domain/tax_defaults'
import { creditWithholding } from '#modules/procurement/domain/invoices'
import { documentAmounts } from '#modules/procurement/domain/finance'

const codes = [
  { id: 'iva', kind: 'TAX' as const, countryCode: 'AO', active: true },
  { id: 'ret', kind: 'WITHHOLDING' as const, countryCode: 'AO', active: true },
  { id: 'pt', kind: 'TAX' as const, countryCode: 'PT', active: true },
  { id: 'velho', kind: 'TAX' as const, countryCode: 'AO', active: false },
]

test.group('vendas | impostos por omissão', () => {
  test('a retenção só quando o cliente retém; o imposto sempre; só activos e do país', ({
    assert,
  }) => {
    assert.deepEqual(suggestedCodes(codes, 'AO', false), ['iva'])
    assert.deepEqual(suggestedCodes(codes, 'AO', true), ['iva', 'ret'])
    assert.deepEqual(suggestedCodes(codes, 'PT', true), ['pt'])
    assert.deepEqual(suggestedCodes([], 'AO', true), [])
  })

  test('na encomenda manda a taxa acordada; o artigo só desempata', ({ assert }) => {
    assert.deepEqual(orderTaxCodes(['a'], ['b']), ['a'])
    assert.deepEqual(orderTaxCodes(['a', 'b'], ['b']), ['b'])
    assert.deepEqual(orderTaxCodes(['a', 'b'], []), [])
    assert.deepEqual(orderTaxCodes([], ['b']), [])
  })
})

test.group('compras | retenção', () => {
  const rates = [{ codeId: 'r', rate: 65_000n, applied: true }] // 6,5 %
  const base = {
    rates,
    invoiceTotal: 114_000n,
    invoiceWithholding: 6_500n,
    creditedBefore: 0n,
    withholdingBefore: 0n,
  }

  test('a nota reverte na proporção; a que fecha leva o resto exacto; linhas sem retenção não revertem', ({
    assert,
  }) => {
    const part = { ...base, lines: [{ codeIds: ['r'], net: 30_000n }], noteTotal: 34_200n }
    assert.equal(creditWithholding({ ...part, closes: false }), 1_950n)
    assert.equal(
      creditWithholding({
        ...base,
        lines: [{ codeIds: ['r'], net: 70_000n }],
        closes: true,
        creditedBefore: 34_200n,
        withholdingBefore: 1_950n,
        noteTotal: 79_800n,
      }),
      4_550n
    )
    assert.equal(
      creditWithholding({
        ...base,
        lines: [{ codeIds: [], net: 1_000n }],
        closes: false,
        noteTotal: 1_140n,
      }),
      0n
    )
  })

  test('a factura salda o fornecedor líquido e a retenção fica à parte', ({ assert }) => {
    const a = documentAmounts(
      [{ net: 100_000n, tax: 14_000n, stockedOrderNet: null }],
      10_000_000_000n,
      10_000_000_000n,
      6_500n
    )
    assert.deepInclude(a.amounts, {
      services: '1000.00',
      tax: '140.00',
      withholding: '65.00',
      payable: '1075.00',
    })
    assert.equal(a.total, 114_000n)
  })
})
