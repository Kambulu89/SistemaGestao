/**
 * Porta dos adiantamentos a fornecedores no extracto de conta corrente das Compras. Os adiantamentos são das Finanças,
 * que as Compras não importam; as Finanças registam o leitor no arranque (`start/module_hooks.ts`).
 */
export interface SupplierAdvanceEntry {
  paymentId: string
  reference: string
  date: string
  at: string
  legalEntity: { id: string; code: string }
  currency: string
  /** Texto decimal, como na base. */
  amount: string
  reversal: { date: string; at: string } | null
}

type Reader = (scope: unknown, supplierId: string) => Promise<SupplierAdvanceEntry[]>
let reader: Reader | null = null

export function registerSupplierAdvanceLedger(r: Reader) {
  reader = r
}

export async function supplierAdvanceEntries(scope: unknown, supplierId: string) {
  if (!reader) throw new Error('Leitor dos adiantamentos a fornecedores não registado.')
  return reader(scope, supplierId)
}
