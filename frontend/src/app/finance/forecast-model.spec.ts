import {
  CATEGORY_LABEL,
  isNegative,
  LEVEL_LABEL,
  pctText,
  splitRows,
  STATUS_LABEL,
} from './forecast-model';

describe('previsão de tesouraria (modelo)', () => {
  it('separa entradas e saídas e tem rótulos para cada categoria e nível', () => {
    const r = splitRows([
      { category: 'RECEIVABLE', direction: 'IN', level: 2, amounts: [], total: '1.00' },
      { category: 'BATCH', direction: 'OUT', level: 1, amounts: [], total: '2.00' },
    ]);
    expect(r.inflows.map((x) => x.category)).toEqual(['RECEIVABLE']);
    expect(r.outflows.map((x) => x.category)).toEqual(['BATCH']);
    expect(CATEGORY_LABEL['RECEIVABLE_OVERDUE']).toContain('vencido');
    expect(Object.keys(LEVEL_LABEL)).toHaveLength(6); // 5 fontes da base + linha manual de cenário (11.10b)
    expect(CATEGORY_LABEL['MANUAL_OUT']).toContain('manuais');
    expect(isNegative('-1.00')).toBe(true);
    expect(isNegative('1.00')).toBe(false);
  });

  it('desvio % sem previsto mostra n/a e estados têm rótulo', () => {
    expect(pctText(null)).toBe('n/a');
    expect(pctText('-16.67')).toBe('-16,67 %');
    expect(STATUS_LABEL.CURRENT).toBe('Em curso');
  });
});
