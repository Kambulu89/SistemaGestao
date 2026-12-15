import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

const OLD_TX_CHECK = `direction IN ('IN','OUT') AND amount > 0
  AND kind IN ('OPENING','MANUAL','TRANSFER','CASH_DIFFERENCE','REVERSAL')
  AND status IN ('PENDING','CONFIRMED','CANCELLED')
  AND ((status = 'CONFIRMED') = (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
  AND (status <> 'CANCELLED' OR decision_reason IS NOT NULL)
  AND ((kind = 'REVERSAL') = (reversal_of_id IS NOT NULL))
  AND (kind <> 'REVERSAL' OR decision_reason IS NOT NULL)
  AND ((kind = 'TRANSFER') = (transfer_id IS NOT NULL))
  AND (kind <> 'CASH_DIFFERENCE' OR cash_session_id IS NOT NULL)
  AND (kind NOT IN ('MANUAL','OPENING','TRANSFER') OR confirmed_by IS NULL OR confirmed_by <> created_by
       OR cash_session_id IS NOT NULL)`

/**
 * Finanças (Prompt 11, bloco 11.3) — pagamentos e recebimentos.
 *
 * - `finance_settings`: por entidade, se as liquidações passam para as Finanças (as origens deixam de as registar
 *   directamente).
 * - `finance_payments`: um pagamento (saída) ou recebimento (entrada) numa conta financeira, afectado a um ou mais
 *   títulos da mesma contraparte e moeda. Registo ≠ execução: a execução por outra pessoa liquida cada título na origem
 *   (pelos contratos), move a conta (movimento `SETTLEMENT`, já confirmado) e fica fixa.
 * - `finance_payment_allocations`: o montante por título e o registo criado na origem.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_settings', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.boolean('settlement_in_finance').notNullable().defaultTo(false)
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      table.unique(['tenant_id', 'legal_entity_id'], {
        indexName: 'finance_settings_entity_unique',
      })
    })

    createTenantTable(this, 'finance_payments', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.string('direction', 3).notNullable()
      table.uuid('financial_account_id').notNullable()
      table.uuid('partner_id').nullable()
      table.string('party_label', 200).notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.decimal('advance', 20, 2).notNullable().defaultTo(0)
      table.date('value_date').notNullable()
      table.string('method', 10).notNullable()
      table.string('reference', 60).nullable()
      table.string('notes', 300).nullable()
      table.string('status', 10).notNullable().defaultTo('PENDING')
      table.uuid('confirmed_by').nullable()
      table.timestamp('confirmed_at', { useTz: true }).nullable()
      table.string('decision_reason', 300).nullable()
      table.uuid('treasury_transaction_id').nullable()
      table.string('request_key', 80).notNullable()
      table.string('request_hash', 64).notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      tenantForeignKey(table, 'partner_id', 'business_partners')
      tenantForeignKey(table, 'treasury_transaction_id', 'treasury_transactions')
      table.unique(['tenant_id', 'request_key'], { indexName: 'finance_payments_key_unique' })
      table.index(['tenant_id', 'legal_entity_id', 'status'], 'finance_payments_entity_index')
      table.check(
        `direction IN ('IN','OUT') AND amount > 0 AND advance >= 0 AND advance <= amount
         AND (direction = 'IN' OR advance = 0)
         AND method IN ('CASH','TRANSFER','CARD','CHEQUE','OTHER')
         AND status IN ('PENDING','CONFIRMED','CANCELLED')
         AND ((status = 'CONFIRMED') = (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL AND treasury_transaction_id IS NOT NULL))
         AND (confirmed_by IS NULL OR confirmed_by <> created_by)
         AND (status <> 'CANCELLED' OR decision_reason IS NOT NULL)`,
        [],
        'finance_payments_values_check'
      )
    })
    // Pagamento: só PENDENTE → EXECUTADO ou CANCELADO; o resto é fixo; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_payments_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING' THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.advance IS DISTINCT FROM OLD.advance
           OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id OR NEW.direction IS DISTINCT FROM OLD.direction
           OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.request_key IS DISTINCT FROM OLD.request_key THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_payments_fixed BEFORE UPDATE OR DELETE
      ON finance_payments FOR EACH ROW EXECUTE FUNCTION finance_payments_fixed()`)

    createTenantTable(this, 'finance_payment_allocations', (table) => {
      table.uuid('payment_id').notNullable()
      table.uuid('title_id').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.uuid('origin_settlement_id').nullable()
      tenantForeignKey(table, 'payment_id', 'finance_payments')
      tenantForeignKey(table, 'title_id', 'finance_titles')
      table.unique(['tenant_id', 'payment_id', 'title_id'], {
        indexName: 'finance_payment_allocations_unique',
      })
      table.index(['tenant_id', 'title_id'], 'finance_payment_allocations_title_index')
      table.check('amount > 0', [], 'finance_payment_allocations_amount_check')
    })
    // Afectação: só se lhe junta o registo da origem, uma vez; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_payment_allocations_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.origin_settlement_id IS NOT NULL
           OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.title_id IS DISTINCT FROM OLD.title_id
           OR NEW.payment_id IS DISTINCT FROM OLD.payment_id THEN
          RAISE EXCEPTION 'ALLOCATION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_payment_allocations_fixed BEFORE UPDATE OR DELETE
      ON finance_payment_allocations FOR EACH ROW EXECUTE FUNCTION finance_payment_allocations_fixed()`)

    // Movimento de tesouraria de uma liquidação: tipo SETTLEMENT, ligado ao pagamento (um por pagamento).
    this.schema.alterTable('treasury_transactions', (table) => {
      table.uuid('payment_id').nullable()
      tenantForeignKey(table, 'payment_id', 'finance_payments')
      table.unique(['tenant_id', 'payment_id'], {
        indexName: 'treasury_transactions_payment_unique',
      })
    })
    this.schema.raw(
      `ALTER TABLE treasury_transactions DROP CONSTRAINT treasury_transactions_values_check`
    )
    this.schema
      .raw(`ALTER TABLE treasury_transactions ADD CONSTRAINT treasury_transactions_values_check CHECK (
      ${OLD_TX_CHECK.replace("'REVERSAL')", "'REVERSAL','SETTLEMENT')")}
      AND ((kind = 'SETTLEMENT') = (payment_id IS NOT NULL)))`)
  }

  async down() {
    this.schema.raw(
      `ALTER TABLE treasury_transactions DROP CONSTRAINT treasury_transactions_values_check`
    )
    this.schema.raw(
      `ALTER TABLE treasury_transactions ADD CONSTRAINT treasury_transactions_values_check CHECK (${OLD_TX_CHECK}) NOT VALID`
    )
    this.schema.alterTable('treasury_transactions', (table) => {
      table.dropUnique(['tenant_id', 'payment_id'], 'treasury_transactions_payment_unique')
      table.dropForeign(['tenant_id', 'payment_id'], 'payment_id_tenant_fk')
      table.dropColumn('payment_id')
    })
    this.schema.dropTable('finance_payment_allocations')
    this.schema.raw(`DROP FUNCTION finance_payment_allocations_fixed()`)
    this.schema.dropTable('finance_payments')
    this.schema.raw(`DROP FUNCTION finance_payments_fixed()`)
    this.schema.dropTable('finance_settings')
  }
}
