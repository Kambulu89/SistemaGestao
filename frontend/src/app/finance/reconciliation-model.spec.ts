import {
  criteriaText,
  lineSigned,
  reconTone,
  selectionTotals,
  txSigned,
  type PendingReceipt,
  type ReconLine,
  type ReconTx,
} from './reconciliation-model';

const line = (amount: string, direction: 'CREDIT' | 'DEBIT' = 'CREDIT'): ReconLine => ({
  id: amount,
  statementId: 's',
  statementNumber: null,
  lineNo: 1,
  bookingDate: '2026-11-10',
  valueDate: null,
  direction,
  amount,
  description: 'x',
  bankReference: null,
  counterparty: null,
});
const tx = (amount: string, direction: 'IN' | 'OUT' = 'IN'): ReconTx => ({
  id: amount,
  kind: 'MANUAL',
  direction,
  amount,
  valueDate: '2026-11-10',
  reference: null,
  description: 'x',
  counterparty: null,
});
const receipt = (amount: string): PendingReceipt => ({
  id: amount,
  version: 1,
  partyLabel: 'Cliente',
  amount,
  valueDate: '2026-11-10',
  method: 'TRANSFER',
  reference: null,
  createdBy: null,
  canExecute: true,
});

describe('reconciliation-model', () => {
  it('somas da selecção sem vírgula flutuante e o estado da conciliação', () => {
    expect(selectionTotals([], []).state).toBe('empty');
    expect(selectionTotals([line('10')], []).state).toBe('too-few');
    // 0,1 + 0,2 = 0,3 exactamente (em cêntimos).
    expect(selectionTotals([line('0.30')], [tx('0.10'), tx('0.20')])).toEqual({
      lines: '0.30',
      transactions: '0.30',
      difference: '0.00',
      state: 'ready',
    });
    // Linha de 997 contra 1 000: diferença −3 até se juntar a comissão.
    expect(selectionTotals([line('997.00')], [tx('1000.00')])).toEqual({
      lines: '997.00',
      transactions: '1000.00',
      difference: '-3.00',
      state: 'unbalanced',
    });
    expect(selectionTotals([line('997.00')], [tx('1000.00'), tx('3.00', 'OUT')]).state).toBe(
      'ready',
    );
    // Débito com saída; recebimento pendente conta como entrada.
    expect(selectionTotals([line('50', 'DEBIT')], [tx('50', 'OUT')]).state).toBe('ready');
    expect(selectionTotals([line('1100.00')], [receipt('1100.00')]).state).toBe('ready');
    expect(selectionTotals([line('1'), line('2')], [tx('1'), tx('2')]).state).toBe('many-to-many');
    // Um só lado a somar zero (estorno e original).
    expect(selectionTotals([], [tx('5'), tx('5', 'OUT')]).state).toBe('ready');
    expect(lineSigned(line('5', 'DEBIT'))).toBe('-5');
    expect(txSigned(tx('5', 'OUT'))).toBe('-5');
  });

  it('critérios explicados e tons', () => {
    expect(criteriaText({ amount: '500.50', dateDiffDays: 0, reference: null })).toBe(
      'Automática: montante igual (500.50), mesma data.',
    );
    expect(
      criteriaText({ amount: '200.00', dateDiffDays: -2, reference: null, dateWindowDays: 3 }),
    ).toBe('Automática: montante igual (200.00), 2 dias de diferença (janela de 3).');
    expect(criteriaText({ amount: '300.00', dateDiffDays: 1, reference: 'X-002' })).toBe(
      'Automática: montante igual (300.00), 1 dia de diferença, referência X-002.',
    );
    expect(criteriaText({ manual: true, lines: 1, transactions: 2, executedReceipts: 0 })).toBe(
      'Manual: 1 linha = 2 movimentos.',
    );
    expect(criteriaText({ manual: true, lines: 1, transactions: 1, executedReceipts: 1 })).toBe(
      'Manual: 1 linha = 1 movimento; 1 recebimento executado ao conciliar.',
    );
    expect(reconTone('ACTIVE')).toContain('success');
    expect(reconTone('UNDONE')).toContain('muted');
  });
});
