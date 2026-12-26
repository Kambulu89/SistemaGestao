/**
 * Porta do controlo orçamental das Compras (Prompt 11, bloco 11.9c, D-088). As Compras são donas do livro de
 * compromissos e da verba antiga do 9.10; o orçamento é das Finanças. Para não criar dependência das Compras nas
 * Finanças, as Finanças registam esta porta no arranque (`start/module_hooks.ts`) e as Compras só a consultam.
 *
 * `evaluate` corre dentro da transacção das Compras, depois de o compromisso novo estar no livro e com o bloqueio do
 * orçamento (entidade e exercício) tomado pela própria porta:
 * - `ACTIVE`: orçamento activo do exercício — disponível anual do centro de custo e o controlo da versão activa;
 * - `CLOSED`: orçamento fechado — qualquer aumento de compromisso é recusado;
 * - `NONE`: sem orçamento activo nem fechado — as Compras usam a verba antiga do 9.10 e, sem ela, a política da
 *   entidade para quando não há orçamento (`missingPolicy`).
 */
export type BudgetGateResult =
  | {
      mode: 'ACTIVE'
      budgetId: string
      budgetCode: string
      control: 'BLOCK' | 'WARN'
      /** Cêntimos na moeda funcional. */
      budgeted: bigint
      consumed: bigint
      available: bigint
    }
  | { mode: 'CLOSED'; budgetId: string; budgetCode: string }
  | { mode: 'NONE'; missingPolicy: 'ALLOW' | 'WARN' | 'BLOCK' }

export interface BudgetGate {
  evaluate(
    scope: unknown,
    q: { legalEntityId: string; costCenterId: string; date: string }
  ): Promise<BudgetGateResult>
}

let gate: BudgetGate | null = null

export function registerBudgetGate(g: BudgetGate) {
  gate = g
}

/** A porta registada (sem Finanças no arranque: `null`, e as Compras ficam só com a verba do 9.10). */
export const budgetGate = () => gate
