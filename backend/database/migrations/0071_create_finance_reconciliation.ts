import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.6) — conciliação bancária: liga as linhas dos extractos (11.5) aos movimentos
 * confirmados da tesouraria (11.1, incluindo os das liquidações do 11.3).
 *
 * - Regras por conta: janela de datas e tolerância de montante. Sem regra gravada vale o mais estrito (data e montante
 *   exactos); a tolerância só serve para mostrar candidatos próximos, nunca para conciliar com diferença.
 * - Conciliação: um grupo de linhas e movimentos da mesma conta cujas somas (com sinal) são iguais (verificação na
 *   base). Automática ou manual, com os critérios que a explicam. Activa é fixa; só se desfaz, com motivo; nada se apaga.
 * - Item: uma linha do extracto ou um movimento. Uma linha e um movimento só estão numa conciliação activa de cada vez
 *   (índices únicos parciais). O item só deixa de estar activo quando a conciliação é desfeita.
 * - Uma linha conciliada não deixa de estar activa: o extracto com linhas conciliadas não se anula.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_reconciliation_rules', (table) => {
      table.uuid('financial_account_id').notNullable()
      table.integer('date_window_days').notNullable()
      table.decimal('amount_tolerance', 20, 2).notNullable()
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      table.unique(['tenant_id', 'financial_account_id'], {
        indexName: 'finance_reconciliation_rules_account_unique',
      })
      table.check(
        `date_window_days BETWEEN 0 AND 31 AND amount_tolerance >= 0`,
        [],
        'finance_reconciliation_rules_values_check'
      )
    })

    createTenantTable(this, 'finance_reconciliations', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.string('method', 6).notNullable()
      table.jsonb('criteria').notNullable()
      table.decimal('lines_total', 20, 2).notNullable()
      table.decimal('transactions_total', 20, 2).notNullable()
      table.integer('lines_count').notNullable()
      table.integer('transactions_count').notNullable()
      table.string('note', 300).nullable()
      table.string('status', 10).notNullable().defaultTo('ACTIVE')
      table.string('undo_reason', 300).nullable()
      table.uuid('undone_by').nullable()
      table.timestamp('undone_at', { useTz: true }).nullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      table.index(
        ['tenant_id', 'financial_account_id', 'status'],
        'finance_reconciliations_account_index'
      )
      table.check(
        `method IN ('AUTO','MANUAL') AND status IN ('ACTIVE','UNDONE')
         AND lines_count >= 0 AND transactions_count >= 0 AND lines_count + transactions_count >= 2
         AND lines_total = transactions_total
         AND NOT (lines_count > 1 AND transactions_count > 1)
         AND ((status = 'UNDONE') = (undo_reason IS NOT NULL AND undone_by IS NOT NULL AND undone_at IS NOT NULL))`,
        [],
        'finance_reconciliations_values_check'
      )
    })
    // Activa é fixa; só passa a desfeita (com motivo); nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_reconciliations_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status = 'UNDONE' OR NEW.status <> 'UNDONE'
           OR (to_jsonb(NEW) - ARRAY['status','undo_reason','undone_by','undone_at','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','undo_reason','undone_by','undone_at','version','updated_at','updated_by']) THEN
          RAISE EXCEPTION 'RECONCILIATION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_reconciliations_fixed BEFORE UPDATE OR DELETE
      ON finance_reconciliations FOR EACH ROW EXECUTE FUNCTION finance_reconciliations_fixed()`)

    createTenantTable(this, 'finance_reconciliation_items', (table) => {
      table.uuid('reconciliation_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.uuid('statement_line_id').nullable()
      table.uuid('transaction_id').nullable()
      table.decimal('amount', 20, 2).notNullable()
      table.boolean('active').notNullable().defaultTo(true)
      tenantForeignKey(table, 'reconciliation_id', 'finance_reconciliations')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      tenantForeignKey(table, 'statement_line_id', 'finance_bank_statement_lines')
      tenantForeignKey(table, 'transaction_id', 'treasury_transactions')
      table.index(['tenant_id', 'reconciliation_id'], 'finance_reconciliation_items_rec_index')
      table.check(
        `(statement_line_id IS NULL) <> (transaction_id IS NULL) AND amount <> 0`,
        [],
        'finance_reconciliation_items_values_check'
      )
    })
    this.schema.raw(`CREATE UNIQUE INDEX finance_reconciliation_items_line_unique
      ON finance_reconciliation_items (tenant_id, statement_line_id) WHERE active AND statement_line_id IS NOT NULL`)
    this.schema.raw(`CREATE UNIQUE INDEX finance_reconciliation_items_tx_unique
      ON finance_reconciliation_items (tenant_id, transaction_id) WHERE active AND transaction_id IS NOT NULL`)
    // Item: só deixa de estar activo (conciliação desfeita); nada mais muda; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_reconciliation_items_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR NOT OLD.active OR NEW.active
           OR (to_jsonb(NEW) - ARRAY['active','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['active','version','updated_at','updated_by']) THEN
          RAISE EXCEPTION 'RECONCILIATION_ITEM_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_reconciliation_items_fixed BEFORE UPDATE OR DELETE
      ON finance_reconciliation_items FOR EACH ROW EXECUTE FUNCTION finance_reconciliation_items_fixed()`)

    // Segunda barreira: uma linha conciliada não deixa de estar activa (o extracto não se anula).
    this.schema.raw(`
      CREATE FUNCTION finance_bank_statement_lines_reconciled() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.active AND NOT NEW.active AND EXISTS (
          SELECT 1 FROM finance_reconciliation_items i
           WHERE i.tenant_id = OLD.tenant_id AND i.statement_line_id = OLD.id AND i.active) THEN
          RAISE EXCEPTION 'LINE_RECONCILED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_bank_statement_lines_reconciled BEFORE UPDATE
      ON finance_bank_statement_lines FOR EACH ROW EXECUTE FUNCTION finance_bank_statement_lines_reconciled()`)
  }

  async down() {
    this.schema.raw(
      `DROP TRIGGER finance_bank_statement_lines_reconciled ON finance_bank_statement_lines`
    )
    this.schema.raw(`DROP FUNCTION finance_bank_statement_lines_reconciled()`)
    this.schema.dropTable('finance_reconciliation_items')
    this.schema.raw(`DROP FUNCTION finance_reconciliation_items_fixed()`)
    this.schema.dropTable('finance_reconciliations')
    this.schema.raw(`DROP FUNCTION finance_reconciliations_fixed()`)
    this.schema.dropTable('finance_reconciliation_rules')
  }
}
