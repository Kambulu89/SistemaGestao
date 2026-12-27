import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.10c) — saldo mínimo da previsão de tesouraria por entidade (D-091). Um por entidade,
 * decimal exacto ≥ 0; sem linha, só os saldos negativos alertam. Alterado com `finance.forecast.manage`, auditado.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_forecast_thresholds', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.decimal('minimum_balance', 20, 2).notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      table.unique(['tenant_id', 'legal_entity_id'], {
        indexName: 'finance_forecast_thresholds_entity_unique',
      })
      table.check('minimum_balance >= 0', [], 'finance_forecast_thresholds_minimum_check')
    })
  }

  async down() {
    this.schema.dropTable('finance_forecast_thresholds')
  }
}
