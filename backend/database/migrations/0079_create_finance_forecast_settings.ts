import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.10a) — contas do orçamento sem efeito em caixa, por entidade (D-089).
 *
 * A previsão de tesouraria usa o orçamento só onde não há documentos (nível 5). As contas que a entidade marca aqui
 * (amortizações, depreciações, provisões e outras sem saída ou entrada de dinheiro) ficam de fora desse nível. Sem
 * nenhuma marcada, entram todas as contas de gastos e rendimentos do orçamento.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_forecast_excluded_accounts', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('account_id').notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'account_id', 'accounts')
      table.unique(['tenant_id', 'legal_entity_id', 'account_id'], {
        indexName: 'finance_forecast_excluded_accounts_unique',
      })
    })
  }

  async down() {
    this.schema.dropTable('finance_forecast_excluded_accounts')
  }
}
