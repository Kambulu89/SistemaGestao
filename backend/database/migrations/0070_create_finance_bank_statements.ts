import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.5) — extractos bancários importados de ficheiros no formato documentado
 * `SG-EXTRACTO-1`.
 *
 * - Extracto: período, saldos inicial e final, totais e o ficheiro original (texto e SHA-256). A base exige que
 *   saldo inicial + créditos − débitos = saldo final. Importado é fixo; só se anula (com motivo), e só o último da
 *   conta, para a cadeia de saldos não ficar com buracos. Nunca se apaga.
 * - O mesmo ficheiro não entra duas vezes na mesma conta, nem o mesmo número de extracto (índices únicos parciais
 *   sobre os importados). A continuidade (período seguinte ao último e saldo inicial igual ao último saldo final) é
 *   verificada no serviço sob bloqueio da conta.
 * - Linha: data, data-valor, sentido, montante, descrição, referência e contraparte. A referência do banco é única por
 *   conta entre as linhas activas. Fixa; só deixa de estar activa quando o extracto é anulado.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_bank_statements', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.string('statement_number', 40).nullable()
      table.date('period_from').notNullable()
      table.date('period_to').notNullable()
      table.decimal('opening_balance', 20, 2).notNullable()
      table.decimal('closing_balance', 20, 2).notNullable()
      table.decimal('total_credits', 20, 2).notNullable()
      table.decimal('total_debits', 20, 2).notNullable()
      table.integer('lines_count').notNullable()
      table.string('format', 20).notNullable()
      table.string('file_name', 200).notNullable()
      table.specificType('file_sha256', 'char(64)').notNullable()
      table.text('content').notNullable()
      table.string('status', 10).notNullable().defaultTo('IMPORTED')
      table.string('cancel_reason', 300).nullable()
      table.uuid('cancelled_by').nullable()
      table.timestamp('cancelled_at', { useTz: true }).nullable()
      table.string('request_key', 80).notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      table.unique(['tenant_id', 'request_key'], {
        indexName: 'finance_bank_statements_key_unique',
      })
      table.index(
        ['tenant_id', 'financial_account_id', 'period_to'],
        'finance_bank_statements_account_index'
      )
      table.check(
        `status IN ('IMPORTED','CANCELLED') AND period_from <= period_to
         AND total_credits >= 0 AND total_debits >= 0 AND lines_count >= 0
         AND opening_balance + total_credits - total_debits = closing_balance
         AND ((status = 'CANCELLED') = (cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL))`,
        [],
        'finance_bank_statements_values_check'
      )
    })
    this.schema.raw(`CREATE UNIQUE INDEX finance_bank_statements_file_unique
      ON finance_bank_statements (tenant_id, financial_account_id, file_sha256) WHERE status = 'IMPORTED'`)
    this.schema.raw(`CREATE UNIQUE INDEX finance_bank_statements_number_unique
      ON finance_bank_statements (tenant_id, financial_account_id, statement_number)
      WHERE status = 'IMPORTED' AND statement_number IS NOT NULL`)
    // Importado é fixo; só passa a anulado (com motivo); nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_bank_statements_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status = 'CANCELLED' THEN
          RAISE EXCEPTION 'STATEMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.status <> 'CANCELLED'
           OR (to_jsonb(NEW) - ARRAY['status','cancel_reason','cancelled_by','cancelled_at','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','cancel_reason','cancelled_by','cancelled_at','version','updated_at','updated_by']) THEN
          RAISE EXCEPTION 'STATEMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_bank_statements_fixed BEFORE UPDATE OR DELETE
      ON finance_bank_statements FOR EACH ROW EXECUTE FUNCTION finance_bank_statements_fixed()`)

    createTenantTable(this, 'finance_bank_statement_lines', (table) => {
      table.uuid('statement_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.integer('line_no').notNullable()
      table.date('booking_date').notNullable()
      table.date('value_date').nullable()
      table.string('direction', 6).notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.string('description', 300).notNullable()
      table.string('bank_reference', 80).nullable()
      table.string('counterparty', 200).nullable()
      table.boolean('active').notNullable().defaultTo(true)
      tenantForeignKey(table, 'statement_id', 'finance_bank_statements')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      table.unique(['tenant_id', 'statement_id', 'line_no'], {
        indexName: 'finance_bank_statement_lines_no_unique',
      })
      table.index(
        ['tenant_id', 'financial_account_id', 'booking_date'],
        'finance_bank_statement_lines_account_index'
      )
      table.check(
        `amount > 0 AND direction IN ('CREDIT','DEBIT') AND line_no > 0`,
        [],
        'finance_bank_statement_lines_values_check'
      )
    })
    this.schema.raw(`CREATE UNIQUE INDEX finance_bank_statement_lines_reference_unique
      ON finance_bank_statement_lines (tenant_id, financial_account_id, bank_reference)
      WHERE active AND bank_reference IS NOT NULL`)
    // Linha fixa: só deixa de estar activa (anulação do extracto); nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_bank_statement_lines_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR NOT OLD.active OR NEW.active
           OR (to_jsonb(NEW) - ARRAY['active','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['active','version','updated_at','updated_by']) THEN
          RAISE EXCEPTION 'STATEMENT_LINE_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_bank_statement_lines_fixed BEFORE UPDATE OR DELETE
      ON finance_bank_statement_lines FOR EACH ROW EXECUTE FUNCTION finance_bank_statement_lines_fixed()`)
  }

  async down() {
    this.schema.dropTable('finance_bank_statement_lines')
    this.schema.raw(`DROP FUNCTION finance_bank_statement_lines_fixed()`)
    this.schema.dropTable('finance_bank_statements')
    this.schema.raw(`DROP FUNCTION finance_bank_statements_fixed()`)
  }
}
