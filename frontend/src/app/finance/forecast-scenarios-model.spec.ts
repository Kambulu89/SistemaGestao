import { assumptionsText, blankLine, sourceLabel } from './forecast-scenarios-model';

describe('forecast-scenarios-model', () => {
  it('resume os pressupostos', () => {
    expect(
      assumptionsText({ receivableDelayDays: 0, collectionRate: '100.0000', excludedSources: [] }),
    ).toBe('Igual à base');
    expect(
      assumptionsText({
        receivableDelayDays: 30,
        collectionRate: '87.5000',
        excludedSources: ['BUDGET'],
      }),
    ).toBe('recebimentos +30 dias · cobrança 87,5 % · sem orçamento residual');
    expect(
      assumptionsText({ receivableDelayDays: 0, collectionRate: '90.0000', excludedSources: [] }),
    ).toBe('cobrança 90 %');
  });
  it('rótulos e linha vazia', () => {
    expect(sourceLabel('TITLES')).toBe('Títulos a receber e a pagar');
    expect(sourceLabel('X')).toBe('X');
    expect(blankLine('AOA', '2026-01-01')).toEqual({
      date: '2026-01-01',
      direction: 'OUT',
      currency: 'AOA',
      amount: '',
      description: '',
    });
  });
});
