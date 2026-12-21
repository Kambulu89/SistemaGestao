import { originLink, payableFrom, REFUND_ORIGIN } from './refunds-model';

describe('refunds-model', () => {
  it('origem e contas com saldo suficiente (em cêntimos)', () => {
    expect(REFUND_ORIGIN['ADVANCE']).toBe('Adiantamento');
    expect(originLink({ kind: 'CREDIT_NOTE', id: 'n', number: 'NC 1' })).toEqual([
      '/vendas/notas',
      'n',
    ]);
    expect(originLink({ kind: 'ADVANCE', id: 'r', number: 'RC 1' })).toEqual([
      '/vendas/recebimentos',
      'r',
    ]);
    const accounts = [
      { id: 'a', code: 'A', name: 'A', kind: 'BANK', balance: '220.00' },
      { id: 'b', code: 'B', name: 'B', kind: 'BANK', balance: '219.99' },
      { id: 'c', code: 'C', name: 'C', kind: 'BANK', balance: '-5.00' },
    ];
    expect(payableFrom({ amount: '220.00', accounts }).map((a) => a.id)).toEqual(['a']);
  });
});
