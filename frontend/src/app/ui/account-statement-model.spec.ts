import { describe, expect, it } from 'vitest';
import { balanceMeaning, documentLink, statementUrl } from './account-statement-model';

describe('extracto de conta corrente', () => {
  it('monta o pedido só com os filtros preenchidos', () => {
    const none = { from: '', to: '', legalEntityId: '' };
    expect(statementUrl('customer', 'c1', none)).toBe('sales/customers/c1/statement');
    expect(statementUrl('supplier', 's1', { ...none, from: '2026-01-01' }, 'csv')).toBe(
      'procurement/suppliers/s1/statement?from=2026-01-01&format=csv',
    );
  });

  it('liga cada movimento ao documento e explica o saldo', () => {
    expect(documentLink('customer', 'RECEIPT_REVERSAL', 'r1')).toEqual([
      '/vendas/recebimentos',
      'r1',
    ]);
    expect(documentLink('customer', 'REFUND', 'f1')).toBeNull();
    expect(documentLink('supplier', 'PAYMENT', 'i1')).toEqual(['/compras/facturas', 'i1']);
    expect(balanceMeaning('customer', '0.00')).toBe('Conta saldada');
    expect(balanceMeaning('customer', '-10.00')).toBe('Saldo a favor do cliente');
    expect(balanceMeaning('supplier', '10.00')).toBe('Devemos ao fornecedor');
  });
});
