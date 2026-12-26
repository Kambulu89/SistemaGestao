import {
  type BudgetLine,
  type BudgetPeriod,
  fromGrid,
  rowTotal,
  toCents,
  toGrid,
  versionTone,
} from './budgets-model';

const periods: BudgetPeriod[] = [1, 2, 3].map((n) => ({
  id: `p${n}`,
  number: n,
  name: `Mês ${n}`,
  startDate: '',
  endDate: '',
}));
const line = (acc: string, cc: string | null, p: string, amount: string): BudgetLine => ({
  id: `${acc}${cc}${p}`,
  account: { id: acc, code: acc, name: acc, nature: 'EXPENSE' },
  costCenter: cc ? { id: cc, code: cc, name: cc } : null,
  period: { id: p, number: Number(p.slice(1)), name: p },
  amount,
});

describe('orçamentos (modelo)', () => {
  it('converte valores sem float: vírgula, espaços, vazio é zero, inválido é null', () => {
    expect(toCents('1 000,5')).toBe(100050n);
    expect(toCents('')).toBe(0n);
    expect(toCents('1.234')).toBeNull();
    expect(toCents('-1')).toBeNull();
  });

  it('grelha conta × centro de custo por período, ida e volta sem as vazias', () => {
    const grid = toGrid(
      [
        line('A', 'C1', 'p1', '10.00'),
        line('A', 'C1', 'p3', '5.50'),
        line('A', null, 'p2', '7.00'),
      ],
      periods,
    );
    expect(grid).toEqual([
      { accountId: 'A', costCenterId: 'C1', amounts: ['10.00', '', '5.50'] },
      { accountId: 'A', costCenterId: null, amounts: ['', '7.00', ''] },
    ]);
    expect(rowTotal(grid[0])).toBe('15.50');
    const back = fromGrid(grid, periods);
    expect(back.issues).toEqual([]);
    expect(back.lines).toHaveLength(3);
  });

  it('recusa linhas repetidas, sem conta e valores inválidos antes de enviar', () => {
    const r = fromGrid(
      [
        { accountId: 'A', costCenterId: null, amounts: ['1', 'x', ''] },
        { accountId: 'A', costCenterId: null, amounts: ['', '', ''] },
        { accountId: '', costCenterId: null, amounts: ['', '', ''] },
      ],
      periods,
    );
    expect(r.issues).toHaveLength(3);
    expect(versionTone('ACTIVE')).toContain('success');
  });
});

describe('execução do orçamento (modelo)', () => {
  it('rótulos e tons dos alertas; negativos', async () => {
    const m = await import('./budgets-model');
    expect(m.flagTone('POSTED_WITHOUT_COST_CENTER')).toContain('danger');
    expect(m.flagTone('IN_TRANSIT')).toContain('warning');
    expect(m.FLAG_LABEL['STOCK']).toContain('stock');
    expect(m.isNegative('-0.01')).toBe(true);
    expect(m.isNegative('0.00')).toBe(false);
  });
});

describe('controlo das Compras (modelo)', () => {
  it('rótulos da política sem orçamento', async () => {
    const m = await import('./budgets-model');
    expect(Object.keys(m.MISSING_POLICY)).toEqual(['ALLOW', 'WARN', 'BLOCK']);
  });
});
