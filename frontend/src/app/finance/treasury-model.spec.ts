import { categoriesFor, countDifference, signedAmount, txTone } from './treasury-model';

describe('treasury-model', () => {
  it('diferença da contagem sem vírgula flutuante', () => {
    expect(countDifference('610', '620.00')).toBe('-10.00');
    expect(countDifference('20,5', '0.00')).toBe('20.50');
    expect(countDifference('0.1', '0.2')).toBe('-0.10');
    expect(countDifference('abc', '1')).toBeNull();
  });

  it('sinal, tons e categorias por sentido', () => {
    expect(signedAmount('OUT', '10.00')).toBe('-10.00');
    expect(signedAmount('IN', '10.00')).toBe('10.00');
    expect(txTone('CONFIRMED')).toContain('success');
    expect(txTone('PENDING')).toContain('warning');
    const cats = [
      { id: '1', direction: 'IN' },
      { id: '2', direction: 'OUT' },
      { id: '3', direction: 'BOTH' },
    ];
    expect(categoriesFor(cats, 'IN').map((c) => c.id)).toEqual(['1', '3']);
  });
});
