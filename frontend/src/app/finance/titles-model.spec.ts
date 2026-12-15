import { originLink, splitEvenly, sumAmounts, titleTone } from './titles-model';

describe('titles-model', () => {
  it('divide em prestações iguais com o resto na última e datas mensais', () => {
    expect(splitEvenly('1100.00', 3, '2026-01-31')).toEqual([
      { dueDate: '2026-01-31', amount: '366.66' },
      { dueDate: '2026-02-28', amount: '366.66' },
      { dueDate: '2026-03-31', amount: '366.68' },
    ]);
  });

  it('soma sem vírgula flutuante; ligações e tons', () => {
    expect(sumAmounts(['0.1', '0,2', '1100'])).toBe('1100.30');
    expect(sumAmounts(['x'])).toBeNull();
    expect(originLink({ originType: 'SALES_INVOICE', originId: 'a' })).toEqual([
      '/vendas/facturas',
      'a',
    ]);
    expect(originLink({ originType: 'PAYROLL_OBLIGATION', originId: 'a' })).toBeNull();
    expect(titleTone('OVERDUE')).toContain('danger');
  });
});
