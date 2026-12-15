import { batchTone, instructionTone, paymentsOf } from './batches-model';

describe('batches-model', () => {
  it('um pagamento por contraparte, com o total sem vírgula flutuante', () => {
    expect(
      paymentsOf([
        { party: 'X', amount: '0.10' },
        { party: 'Y', amount: '5' },
        { party: 'X', amount: '0.20' },
      ]),
    ).toEqual([
      { party: 'X', count: 2, total: '0.30' },
      { party: 'Y', count: 1, total: '5.00' },
    ]);
    expect(paymentsOf([])).toEqual([]);
  });

  it('tons por estado', () => {
    expect(batchTone('EXECUTED')).toContain('success');
    expect(batchTone('APPROVED')).toContain('info');
    expect(batchTone('CANCELLED')).toContain('muted');
    expect(batchTone('DRAFT')).toContain('warning');
    expect(instructionTone('FAILED')).toContain('danger');
    expect(instructionTone('PENDING')).toContain('muted');
  });
});
