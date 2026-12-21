import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.7c) — adiantamentos a fornecedores (D-084).
 *
 * - `finance_payments.supplier_id`: pagamento de saída sem factura a um fornecedor (adiantamento); registo ≠ execução.
 * - `finance_supplier_advances`: o adiantamento criado pela execução (um por pagamento), com o câmbio do dia; o
 *   aplicado só sobe e nunca passa o valor; estornado só sem nada aplicado.
 * - `finance_supplier_advance_applications`: aplicação a uma factura do mesmo fornecedor, entidade e moeda (só de
 *   acréscimo), com o pagamento criado nas Compras.
 * - `procurement_payments`: um pagamento por adiantamento não tem conta bancária, mas tem a referência do adiantamento.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('finance_payments', (table) => {
      table.uuid('supplier_id').nullable()
      tenantForeignKey(table, 'supplier_id', 'suppliers')
    })
    this.schema.raw(`ALTER TABLE finance_payments ADD CONSTRAINT finance_payments_supplier_check
      CHECK (supplier_id IS NULL OR (direction = 'OUT' AND sales_refund_id IS NULL))`)

    createTenantTable(this, 'finance_supplier_advances', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('supplier_id').notNullable()
      table.uuid('payment_id').notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.decimal('exchange_rate', 20, 10).notNullable()
      table.decimal('applied', 20, 2).notNullable().defaultTo(0)
      table.string('status', 10).notNullable().defaultTo('OPEN')
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'supplier_id', 'suppliers')
      tenantForeignKey(table, 'payment_id', 'finance_payments')
      table.unique(['tenant_id', 'payment_id'], {
        indexName: 'finance_supplier_advances_payment_unique',
      })
      table.index(
        ['tenant_id', 'legal_entity_id', 'supplier_id', 'status'],
        'finance_supplier_advances_supplier_index'
      )
      table.check(
        `amount > 0 AND exchange_rate > 0 AND applied >= 0 AND applied <= amount
         AND status IN ('OPEN','REVERSED') AND (status = 'OPEN' OR applied = 0)`,
        [],
        'finance_supplier_advances_values_check'
      )
    })
    this.schema.raw(`
      CREATE FUNCTION finance_supplier_advances_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status = 'REVERSED' OR NEW.applied < OLD.applied
           OR (to_jsonb(NEW) - ARRAY['applied','status','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['applied','status','version','updated_at','updated_by']) THEN
          RAISE EXCEPTION 'ADVANCE_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_supplier_advances_fixed BEFORE UPDATE OR DELETE
      ON finance_supplier_advances FOR EACH ROW EXECUTE FUNCTION finance_supplier_advances_fixed()`)

    createTenantTable(this, 'finance_supplier_advance_applications', (table) => {
      table.uuid('advance_id').notNullable()
      table.uuid('title_id').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.uuid('origin_settlement_id').notNullable()
      tenantForeignKey(table, 'advance_id', 'finance_supplier_advances')
      tenantForeignKey(table, 'title_id', 'finance_titles')
      table.index(['tenant_id', 'advance_id'], 'finance_supplier_advance_applications_index')
      table.check('amount > 0', [], 'finance_supplier_advance_applications_amount_check')
    })
    this.schema.raw(`
      CREATE FUNCTION finance_supplier_advance_applications_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'APPEND_ONLY' USING ERRCODE = '23000';
      END $$`)
    this.schema
      .raw(`CREATE TRIGGER finance_supplier_advance_applications_fixed BEFORE UPDATE OR DELETE
      ON finance_supplier_advance_applications FOR EACH ROW
      EXECUTE FUNCTION finance_supplier_advance_applications_fixed()`)

    this.schema.raw(`ALTER TABLE procurement_payments ALTER COLUMN bank_account_id DROP NOT NULL`)
    this.schema.raw(`ALTER TABLE procurement_payments ADD COLUMN advance_ref uuid NULL`)
    this.schema
      .raw(`ALTER TABLE procurement_payments ADD CONSTRAINT procurement_payments_source_check
      CHECK ((bank_account_id IS NULL) <> (advance_ref IS NULL))`)
  }

  async down() {
    this.schema.raw(
      `ALTER TABLE procurement_payments DROP CONSTRAINT procurement_payments_source_check`
    )
    // Os pagamentos por adiantamento ficam sem banco: a regra antiga volta só para as linhas novas.
    this.schema
      .raw(`ALTER TABLE procurement_payments ADD CONSTRAINT procurement_payments_bank_required
      CHECK (bank_account_id IS NOT NULL) NOT VALID`)
    this.schema.raw(`ALTER TABLE procurement_payments DROP COLUMN advance_ref`)
    this.schema.dropTable('finance_supplier_advance_applications')
    this.schema.raw(`DROP FUNCTION finance_supplier_advance_applications_fixed()`)
    this.schema.dropTable('finance_supplier_advances')
    this.schema.raw(`DROP FUNCTION finance_supplier_advances_fixed()`)
    this.schema.raw(`ALTER TABLE finance_payments DROP CONSTRAINT finance_payments_supplier_check`)
    this.schema.alterTable('finance_payments', (table) => {
      table.dropForeign(['tenant_id', 'supplier_id'], 'supplier_id_tenant_fk')
      table.dropColumn('supplier_id')
    })
  }
}
