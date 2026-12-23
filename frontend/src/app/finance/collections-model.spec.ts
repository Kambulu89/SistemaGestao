import { ACTION_LABEL, levelIssues, policyTone } from './collections-model';

describe('collections-model', () => {
  it('níveis crescentes e inteiros; tons e rótulos', () => {
    expect(levelIssues([{ days: 1 }, { days: 30 }, { days: 60 }])).toEqual([]);
    expect(levelIssues([{ days: 30 }, { days: 30 }])).toEqual([
      'Nível 2: os dias têm de crescer de nível para nível.',
    ]);
    expect(levelIssues([{ days: 0 }, { days: '1.5' }])).toHaveLength(2);
    expect(policyTone('APPROVED', true)).toContain('success');
    expect(policyTone('APPROVED', false)).toContain('muted');
    expect(policyTone('SUBMITTED')).toContain('warning');
    expect(ACTION_LABEL['CALL']).toBe('Telefonema');
  });
});
