import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.10b) — cenários da previsão de tesouraria e versões publicadas (D-090).
 *
 * - `finance_forecast_scenarios` (ForecastScenario): por entidade, pressupostos aplicados por cima da previsão base sem
 *   mexer em nada real — atraso dos recebimentos de clientes (dias ≥ 0), percentagem esperada de cobrança (0 a 100,
 *   4 casas), fontes excluídas. Activo ou arquivado.
 * - `finance_forecast_scenario_lines`: linhas manuais datadas (financiamentos, investimentos, impostos sem documento),
 *   entrada ou saída, em qualquer moeda, valor > 0 exacto. Não sofrem atraso nem corte de cobrança.
 * - `finance_cash_forecasts` (CashForecast): versão publicada fixa — a fotografia completa do cálculo à data (saldo real,
 *   períodos, linhas e saldos, pressupostos, linhas manuais, taxas e excluídos). Numeração sequencial por entidade e
 *   cenário (a base é o cenário nulo), única mesmo com cenário nulo (`NULLS NOT DISTINCT`). Nunca se altera nem apaga.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_forecast_scenarios', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.string('code', 20).notNullable()
      table.string('name', 120).notNullable()
      table.integer('receivable_delay_days').notNullable().defaultTo(0)
      table.decimal('collection_rate', 7, 4).notNullable().defaultTo(100)
      table.specificType('excluded_sources', 'text[]').notNullable().defaultTo('{}')
      table.string('notes', 500).nullable()
      table.string('status', 10).notNullable().defaultTo('ACTIVE')
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      table.unique(['tenant_id', 'legal_entity_id', 'code'], {
        indexName: 'finance_forecast_scenarios_code_unique',
      })
      table.check(
        `receivable_delay_days BETWEEN 0 AND 365 AND collection_rate >= 0 AND collection_rate <= 100
         AND status IN ('ACTIVE','ARCHIVED')
         AND excluded_sources <@ ARRAY['PAYMENTS','TITLES','SALES_ORDERS','PURCHASE_ORDERS','RECURRING','BUDGET']::text[]`,
        [],
        'finance_forecast_scenarios_values_check'
      )
    })

    createTenantTable(this, 'finance_forecast_scenario_lines', (table) => {
      table.uuid('scenario_id').notNullable()
      table.date('flow_date').notNullable()
      table.string('direction', 3).notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.string('description', 200).notNullable()
      tenantForeignKey(table, 'scenario_id', 'finance_forecast_scenarios')
      table.index(['tenant_id', 'scenario_id'], 'finance_forecast_scenario_lines_index')
      table.check(
        `direction IN ('IN','OUT') AND amount > 0`,
        [],
        'finance_forecast_scenario_lines_values_check'
      )
    })

    createTenantTable(this, 'finance_cash_forecasts', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('scenario_id').nullable()
      table.integer('number').notNullable()
      table.string('label', 160).notNullable()
      table.date('as_of').notNullable()
      table.date('horizon_end').notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.decimal('opening', 20, 2).notNullable()
      table.decimal('lowest_closing', 20, 2).nullable()
      table.jsonb('snapshot').notNullable()
      table.uuid('published_by').notNullable()
      table.timestamp('published_at', { useTz: true }).notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'scenario_id', 'finance_forecast_scenarios')
      table.check(`number >= 1`, [], 'finance_cash_forecasts_number_check')
    })
    this.schema
      .raw(`CREATE UNIQUE INDEX finance_cash_forecasts_number_unique ON finance_cash_forecasts
      (tenant_id, legal_entity_id, scenario_id, number) NULLS NOT DISTINCT`)
    // Versão publicada: fotografia fixa, nunca se altera nem apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_cash_forecasts_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'CASH_FORECAST_FIXED' USING ERRCODE = '23000';
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_cash_forecasts_fixed BEFORE UPDATE OR DELETE
      ON finance_cash_forecasts FOR EACH ROW EXECUTE FUNCTION finance_cash_forecasts_fixed()`)
  }

  async down() {
    this.schema.dropTable('finance_cash_forecasts')
    this.schema.raw(`DROP FUNCTION finance_cash_forecasts_fixed()`)
    this.schema.dropTable('finance_forecast_scenario_lines')
    this.schema.dropTable('finance_forecast_scenarios')
  }
}
