import {
  PAYMENT_STATUS,
  partiesOf,
  paymentTone,
  REVERSAL_STATUS,
  reversalTone,
  totals,
} from './payments-model';

describe('payments-model', () => {
  it('total afectado e resto sem vírgula flutuante', () => {
    expect(totals(['1100', '550,5'], '2000')).toEqual({ allocated: '1650.50', rest: '349.50' });
    expect(totals(['10'], '5')).toEqual({ allocated: '10.00', rest: '-5.00' });
    expect(totals(['x'], '5')).toBeNull();
  });

  it('contrapartes dos títulos e tons', () => {
    const t = (k: string, party: string) => ({
      id: k,
      originType: 'SALES_INVOICE',
      originRef: k,
      partnerId: null,
      party,
      partyKey: party,
      currency: 'AOA',
      dueDate: '2026-01-01',
      open: '1.00',
    });
    expect(partiesOf([t('a', 'X'), t('b', 'Y'), t('c', 'X')])).toEqual([
      { key: 'X', label: 'X', count: 2 },
      { key: 'Y', label: 'Y', count: 1 },
    ]);
    expect(paymentTone('CONFIRMED')).toContain('success');
  });

  it('estorno: estados e tons (estornado distinto de executado)', () => {
    expect(PAYMENT_STATUS['REVERSED']).toBe('Estornado');
    expect(paymentTone('REVERSED')).toContain('danger');
    expect(paymentTone('REVERSED')).not.toBe(paymentTone('CONFIRMED'));
    expect(REVERSAL_STATUS['PENDING']).toBe('Estorno pedido');
    expect(reversalTone('PENDING')).toContain('warning');
    expect(reversalTone('EXECUTED')).toContain('danger');
    expect(reversalTone('REJECTED')).toContain('muted');
  });
});
