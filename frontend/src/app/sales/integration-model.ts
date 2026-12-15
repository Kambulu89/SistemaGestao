/** Integração de Vendas (10.12): eventos enviados ao motor de contabilização (idempotentes). */

export interface SalesEvent {
  id: string;
  version: number;
  documentType: string;
  documentId: string;
  event: string;
  sourceRef: string;
  occurredOn: string;
  total: string | null;
  amounts: Record<string, string> | null;
  status: string;
  error: string | null;
  attempts: number;
  entry: { id: string; number: string | null } | null;
  legalEntityId: string;
  canRetry?: boolean;
}

export const EVENT_STATUS: Record<string, string> = {
  PENDING: 'Por enviar',
  POSTED: 'Lançado',
  DRAFTED: 'Lançamento em rascunho',
  FAILED: 'Falhou — repetir',
};
export const EVENT_DOC: Record<string, string> = {
  INVOICE: 'Factura',
  CREDIT_NOTE: 'Nota de crédito',
  DEBIT_NOTE: 'Nota de débito',
  RECEIPT: 'Recebimento',
  ADVANCE: 'Uso de adiantamento',
  REFUND: 'Reembolso',
};

export function eventTone(s: string): string {
  if (s === 'POSTED') return 'bg-success-soft text-success-text';
  if (s === 'FAILED') return 'bg-danger-soft text-danger-text';
  return 'bg-warning-soft text-warning-text';
}

/** Ligação à ficha de origem. */
export function sourceLink(e: { documentType: string; documentId: string }): string[] | null {
  switch (e.documentType) {
    case 'INVOICE':
      return ['/vendas/facturas', e.documentId];
    case 'CREDIT_NOTE':
    case 'DEBIT_NOTE':
      return ['/vendas/notas', e.documentId];
    case 'RECEIPT':
      return ['/vendas/recebimentos', e.documentId];
    default:
      return null;
  }
}
