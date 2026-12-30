/*
 * Impostos por omissão — regras puras. O imposto vem do artigo; a retenção só quando o cliente retém na fonte E o
 * artigo está sujeito a ela. Só códigos activos e do país da entidade emitente. São sugestões: o utilizador altera-as
 * na linha antes de emitir.
 */

export interface DefaultCode {
  id: string
  kind: 'TAX' | 'WITHHOLDING'
  countryCode: string
  active: boolean
}

export function suggestedCodes(
  codes: DefaultCode[],
  countryCode: string,
  customerWithholds: boolean
) {
  return codes
    .filter(
      (c) =>
        c.active &&
        c.countryCode === countryCode &&
        (c.kind === 'TAX' || customerWithholds === true)
    )
    .map((c) => c.id)
}

/** Numa encomenda o imposto segue a taxa acordada (`byRate`); o artigo só desempata quando há vários códigos. */
export function orderTaxCodes(byRate: string[], productDefaults: string[]) {
  if (byRate.length <= 1) return byRate
  const preferred = byRate.filter((id) => productDefaults.includes(id))
  return preferred.length === 1 ? preferred : []
}
