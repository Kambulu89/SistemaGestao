import { eventTone, sourceLink } from './integration-model';

describe('integration-model', () => {
  it('tons e ligações', () => {
    expect(eventTone('POSTED')).toContain('success');
    expect(eventTone('FAILED')).toContain('danger');
    expect(sourceLink({ documentType: 'CREDIT_NOTE', documentId: 'x' })).toEqual([
      '/vendas/notas',
      'x',
    ]);
    expect(sourceLink({ documentType: 'ADVANCE', documentId: 'x' })).toBeNull();
  });
});
