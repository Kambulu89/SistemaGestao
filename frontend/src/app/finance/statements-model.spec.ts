import {
  issueRow,
  nextDay,
  nextStatement,
  statementTemplate,
  statementTone,
  type StatementAccount,
} from './statements-model';

const account = (
  lastPeriodTo: string | null,
  lastClosingBalance: string | null,
): StatementAccount => ({
  id: 'a',
  legalEntity: { id: 'l', code: 'L' },
  code: 'BCO',
  name: 'Banco',
  currency: 'USD',
  lastPeriodTo,
  lastClosingBalance,
});

describe('statements-model', () => {
  it('dia seguinte, também na passagem de mês e de ano bissexto', () => {
    expect(nextDay('2026-11-30')).toBe('2026-12-01');
    expect(nextDay('2028-02-28')).toBe('2028-02-29');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
  });

  it('continuidade da cadeia de extractos e modelo do ficheiro', () => {
    expect(nextStatement(account(null, null))).toBeNull();
    expect(nextStatement(account('2026-11-30', '-12.50'))).toEqual({
      from: '2026-12-01',
      opening: '-12.50',
    });
    const t = statementTemplate(account('2026-11-30', '1450.50'));
    expect(t.split('\r\n')).toContain('#de;2026-12-01');
    expect(t.split('\r\n')).toContain('#saldo_inicial;1450.50');
    expect(t.split('\r\n')).toContain('#moeda;USD');
    expect(statementTemplate(null).startsWith('#formato;SG-EXTRACTO-1')).toBe(true);
  });

  it('linha do problema e tons', () => {
    expect(issueRow({ path: 'file.12', code: 'INVALID', message: '' })).toBe(12);
    expect(issueRow({ path: 'file.saldo_final', code: 'UNBALANCED', message: '' })).toBeNull();
    expect(statementTone('IMPORTED')).toContain('success');
    expect(statementTone('CANCELLED')).toContain('muted');
  });
});
