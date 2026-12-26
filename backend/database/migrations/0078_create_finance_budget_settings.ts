import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.9c) — política da entidade para compras sem orçamento (D4a, D-088).
 *
 * `finance_budget_settings`: uma linha por entidade legal com o que as Compras fazem quando o exercício não tem
 * orçamento das Finanças activo nem fechado e o centro de custo não tem verba antiga do 9.10: ALLOW (deixa passar,
 * como até aqui), WARN (deixa passar e fica registado) ou BLOCK (recusa o aumento do compromisso). Sem linha vale ALLOW.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_budget_settings', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.string('missing_budget_policy', 8).notNullable().defaultTo('ALLOW')
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      table.unique(['tenant_id', 'legal_entity_id'], {
        indexName: 'finance_budget_settings_entity_unique',
      })
      table.check(
        `missing_budget_policy IN ('ALLOW','WARN','BLOCK')`,
        [],
        'finance_budget_settings_policy_check'
      )
    })
  }

  async down() {
    this.schema.dropTable('finance_budget_settings')
  }
}
