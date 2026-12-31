import { toCsv, toXlsx, type ExportColumn, type ExportRow } from '#shared/export/tabular'

/**
 * Extracto de conta corrente: saldo anterior, movimentos com saldo corrido e saldo final, por entidade legal e moeda
 * (sem converter moedas). Puro: cada módulo lê os seus documentos e entrega os movimentos. Valores em cêntimos.
 *
 * `normal` diz o que aumenta o saldo: DEBIT na conta de um cliente (o que ele nos deve), CREDIT na de um fornecedor
 * (o que lhe devemos).
 */
export type MovementKind =
  | 'INVOICE'
  | 'DEBIT_NOTE'
  | 'CREDIT_NOTE'
  | 'RECEIPT'
  | 'RECEIPT_REVERSAL'
  | 'REFUND'
  | 'PAYMENT'
  | 'PAYMENT_REVERSAL'
  | 'ADVANCE'
  | 'ADVANCE_REVERSAL'

export const MOVEMENT_LABEL: Record<MovementKind, string> = {
  INVOICE: 'Factura',
  DEBIT_NOTE: 'Nota de débito',
  CREDIT_NOTE: 'Nota de crédito',
  RECEIPT: 'Recebimento',
  RECEIPT_REVERSAL: 'Estorno de recebimento',
  REFUND: 'Reembolso',
  PAYMENT: 'Pagamento',
  PAYMENT_REVERSAL: 'Estorno de pagamento',
  ADVANCE: 'Adiantamento',
  ADVANCE_REVERSAL: 'Estorno de adiantamento',
}

export interface Movement {
  kind: MovementKind
  documentId: string
  reference: string
  /** Data do documento (AAAA-MM-DD). */
  date: string
  /** Instante do registo, só para desempatar a ordem no mesmo dia. */
  at: string
  legalEntity: { id: string; code: string }
  currency: string
  debit: bigint
  credit: bigint
}

export interface StatementFilter {
  from?: string
  to?: string
  legalEntityId?: string
  currency?: string
}

/** Texto `numeric(…,2)` da base para cêntimos, sem passar por `float`. */
export function toCents(v: unknown) {
  const s = String(v ?? '0')
  const [whole, fraction = ''] = s.replace('-', '').split('.')
  const c = BigInt(whole) * 100n + BigInt(`${fraction}00`.slice(0, 2))
  return s.startsWith('-') ? -c : c
}

export function centsText(c: bigint) {
  const a = c < 0n ? -c : c
  return `${c < 0n ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`
}

const order = (a: Movement, b: Movement) =>
  a.date.localeCompare(b.date) || a.at.localeCompare(b.at) || a.reference.localeCompare(b.reference)

export function buildStatement(
  movements: Movement[],
  filter: StatementFilter,
  normal: 'DEBIT' | 'CREDIT'
) {
  const effect = (m: Movement) => (normal === 'DEBIT' ? m.debit - m.credit : m.credit - m.debit)
  const entities = new Map(movements.map((m) => [m.legalEntity.id, m.legalEntity]))
  const selected = movements
    .filter((m) => !filter.legalEntityId || m.legalEntity.id === filter.legalEntityId)
    .filter((m) => !filter.currency || m.currency === filter.currency)
    .filter((m) => !filter.to || m.date <= filter.to)
    .sort(order)
  const groups = new Map<string, Movement[]>()
  for (const m of selected) {
    const key = `${m.legalEntity.code}|${m.legalEntity.id}|${m.currency}`
    groups.set(key, [...(groups.get(key) ?? []), m])
  }
  return {
    from: filter.from ?? null,
    to: filter.to ?? null,
    entities: [...entities.values()].sort((a, b) => a.code.localeCompare(b.code)),
    groups: [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, all]) => {
        let balance = 0n
        let debit = 0n
        let credit = 0n
        const before = filter.from ? all.filter((m) => m.date < filter.from!) : []
        for (const m of before) balance += effect(m)
        const opening = balance
        const lines = all.slice(before.length).map((m) => {
          balance += effect(m)
          debit += m.debit
          credit += m.credit
          return {
            kind: m.kind,
            label: MOVEMENT_LABEL[m.kind],
            documentId: m.documentId,
            reference: m.reference,
            date: m.date,
            debit: centsText(m.debit),
            credit: centsText(m.credit),
            balance: centsText(balance),
          }
        })
        return {
          legalEntity: all[0].legalEntity,
          currency: all[0].currency,
          opening: centsText(opening),
          totalDebit: centsText(debit),
          totalCredit: centsText(credit),
          closing: centsText(balance),
          movements: lines,
        }
      })
      // Sem movimentos no período e sem saldo anterior, não há nada a mostrar.
      .filter((g) => g.movements.length || g.opening !== '0.00'),
  }
}

export type Statement = ReturnType<typeof buildStatement>

const COLUMNS: ExportColumn[] = [
  { key: 'entity', label: 'Entidade' },
  { key: 'currency', label: 'Moeda' },
  { key: 'date', label: 'Data' },
  { key: 'movement', label: 'Movimento' },
  { key: 'reference', label: 'Documento' },
  { key: 'debit', label: 'Débito', type: 'number' },
  { key: 'credit', label: 'Crédito', type: 'number' },
  { key: 'balance', label: 'Saldo', type: 'number' },
]

export function statementFile(statement: Statement, format: 'csv' | 'xlsx', name: string) {
  const rows: ExportRow[] = statement.groups.flatMap((g) => {
    const head = { entity: g.legalEntity.code, currency: g.currency }
    return [
      { ...head, movement: 'Saldo anterior', date: statement.from ?? '', balance: g.opening },
      ...g.movements.map((m) => ({
        ...head,
        date: m.date,
        movement: m.label,
        reference: m.reference,
        debit: m.debit,
        credit: m.credit,
        balance: m.balance,
      })),
      {
        ...head,
        movement: 'Saldo final',
        date: statement.to ?? '',
        debit: g.totalDebit,
        credit: g.totalCredit,
        balance: g.closing,
      },
    ]
  })
  return {
    buffer: format === 'csv' ? toCsv(COLUMNS, rows) : toXlsx('Conta corrente', COLUMNS, rows),
    fileName: `${name}.${format}`,
    contentType:
      format === 'csv'
        ? 'text/csv; charset=utf-8'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }
}
