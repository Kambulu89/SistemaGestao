import {
  defaultCollectionEntity,
  BUCKET,
  bucketTone,
  PROMISE_STATUS,
  promiseTone,
} from './collections-model';

describe('collections-model', () => {
  it('rótulos e tons semânticos', () => {
    expect(BUCKET['D90_PLUS']).toBe('Mais de 90 dias');
    expect(PROMISE_STATUS['KEPT']).toBe('Cumprida');
    expect(promiseTone('BROKEN')).toContain('danger');
    expect(bucketTone('CURRENT')).toContain('muted');
    expect(bucketTone('D61_90')).toContain('danger');
  });
});

describe('entidade pré-escolhida na cobrança', () => {
  it('a primeira entidade gerida onde o cliente tem facturas; senão a primeira gerida', () => {
    const managed = [{ id: 'C1' }, { id: 'DEMO' }, { id: 'X' }];
    expect(defaultCollectionEntity(managed, [{ legalEntity: { id: 'DEMO' } }])).toBe('DEMO');
    expect(defaultCollectionEntity(managed, [])).toBe('C1');
    expect(defaultCollectionEntity([], [{ legalEntity: { id: 'DEMO' } }])).toBe('');
    // Facturas numa entidade que a pessoa não gere não contam.
    expect(defaultCollectionEntity(managed, [{ legalEntity: { id: 'OUTRA' } }])).toBe('C1');
  });
});
