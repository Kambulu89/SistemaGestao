import { describe, expect, it } from 'vitest';
import {
  applySuggestion,
  emptyInvoiceLine,
  invoiceLinesPayload,
  invoiceTone,
  selectedCodes,
} from './invoice-model';

describe('invoice-model', () => {
  it('linhas: impostos escolhidos, vírgulas decimais e vazios como null', () => {
    const l = {
      ...emptyInvoiceLine(),
      productId: 'p',
      quantity: '1,5',
      taxCodes: { a: true, b: false, c: true },
      exemptionCode: ' ',
    };
    expect(selectedCodes(l.taxCodes)).toEqual(['a', 'c']);
    expect(invoiceLinesPayload([l])[0]).toEqual({
      productId: 'p',
      description: null,
      quantity: '1.5',
      manualDiscountPct: null,
      manualUnitPrice: null,
      taxCodeIds: ['a', 'c'],
      exemptionCode: null,
    });
  });
  it('tons dos três estados', () => {
    expect(invoiceTone('ISSUED')).toContain('success');
    expect(invoiceTone('PENDING')).toContain('warning');
    expect(invoiceTone('OVERDUE')).toContain('danger');
    expect(invoiceTone(null)).toContain('muted');
  });
});

describe('sugestão de impostos', () => {
  it('substitui enquanto a linha não for alterada à mão', () => {
    const l = emptyInvoiceLine();
    expect(applySuggestion(l, ['iva', 'ret'])).toBe(true);
    expect(applySuggestion(l, ['iva'])).toBe(true);
    expect(l.taxCodes).toEqual({ iva: true });
    l.taxCodes['outro'] = true;
    expect(applySuggestion(l, ['ret'])).toBe(false);
    expect(l.taxCodes).toEqual({ iva: true, outro: true });
  });
});
