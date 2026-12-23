import { advanceTone, applicable } from './supplier-advances-model';

describe('supplier-advances-model', () => {
  it('valor aplicável: o menor entre saldo e em aberto, sem vírgula flutuante', () => {
    expect(applicable('500.00', '3500.00')).toBe('500.00');
    expect(applicable('2000.00', '0.30')).toBe('0.30');
    expect(applicable('500.00', '3500.00', '120,5')).toBe('120.50');
    expect(applicable('500.00', '3500.00', '500.01')).toBeNull();
    expect(applicable('500.00', '3500.00', '0')).toBeNull();
    expect(applicable('500.00', '3500.00', 'abc')).toBeNull();
  });
  it('tons pelo estado e saldo', () => {
    expect(advanceTone({ status: 'REVERSED', balance: '10.00' })).toContain('muted');
    expect(advanceTone({ status: 'OPEN', balance: '0.00' })).toContain('success');
    expect(advanceTone({ status: 'OPEN', balance: '1.00' })).toContain('warning');
  });
});
