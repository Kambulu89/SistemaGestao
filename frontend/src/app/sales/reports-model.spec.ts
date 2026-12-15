import { cellText, defaultPeriod, reportUrl, totalsText } from './reports-model';

describe('reports-model', () => {
  it('formata montantes, taxas e textos', () => {
    expect(cellText({ key: 'a', label: 'A', type: 'number' }, '1234.50')).toBe('1 234,50');
    expect(cellText({ key: 'a', label: 'A', type: 'number' }, '-80.00')).toBe('−80,00');
    expect(cellText({ key: 'a', label: 'A', type: 'number' }, '14.0000')).toBe('14');
    expect(cellText({ key: 'a', label: 'A', type: 'number' }, '3')).toBe('3');
    expect(cellText({ key: 'a', label: 'A' }, '2026-01-01')).toBe('2026-01-01');
    expect(cellText({ key: 'a', label: 'A' }, null)).toBe('—');
  });

  it('totais por moeda e período por omissão', () => {
    expect(
      totalsText({
        columns: [
          { key: 'base', label: 'Base' },
          { key: 'amount', label: 'Imposto' },
        ],
        totals: { AOA: { base: '1000.00', amount: '100.00' } },
      }),
    ).toEqual(['AOA — Base 1 000,00 · Imposto 100,00']);
    expect(totalsText({ columns: [], totals: null })).toEqual([]);
    expect(defaultPeriod('2026-12-11')).toEqual({ from: '2026-12-01', to: '2026-12-11' });
  });

  it('URL com filtros e formato', () => {
    expect(reportUrl('vat', { from: '2026-12-01', to: '2026-12-11', legalEntityId: '' })).toBe(
      'sales/reports/vat?from=2026-12-01&to=2026-12-11',
    );
    expect(
      reportUrl('sales', { from: '2026-12-01', to: '2026-12-11', legalEntityId: 'x' }, 'xlsx'),
    ).toBe('sales/reports/sales?from=2026-12-01&to=2026-12-11&legalEntityId=x&format=xlsx');
  });
});
