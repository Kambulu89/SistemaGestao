import { ApiError } from '#shared/http/api_error'

/**
 * Quem regista liquidações (Prompt 11, bloco 11.3). Quando uma entidade legal passa as liquidações para as Finanças,
 * as Vendas, as Compras e o RH deixam de aceitar o registo directo de recebimentos e pagamentos dessa entidade: passam
 * a ser feitos pelas Finanças, que chamam os contratos das origens. O verificador é registado pelas Finanças no arranque
 * (`start/module_hooks.ts`), para as origens não dependerem delas.
 */
type Guard = (scope: unknown, legalEntityId: string) => Promise<boolean>
let guard: Guard | null = null

export function registerSettlementGuard(g: Guard) {
  guard = g
}

export async function assertDirectSettlement(scope: unknown, legalEntityId: string) {
  if (guard && (await guard(scope, legalEntityId)))
    throw ApiError.conflict(
      'SETTLEMENT_IN_FINANCE',
      'Nesta entidade os pagamentos e recebimentos registam-se nas Finanças.'
    )
}
