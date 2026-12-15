import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.2) — carteira de títulos a receber e a pagar.
 *
 * - Um título por documento de origem validado (índice único por origem): factura de venda emitida, obrigação de
 *   compra (factura validada), obrigação salarial (fecho do lote). As Finanças copiam-no pelos contratos das origens;
 *   não criam documentos fiscais nem lançamentos.
 * - Os factos da origem (entidade, tipo, contraparte, referência, datas, moeda, câmbio, valor) são fixos. Os ajustes
 *   (notas) e o liquidado são copiados da origem na sincronização até os pagamentos passarem para as Finanças (11.3).
 * - Prestações: planos numerados só de acréscimo; um novo plano (com motivo) substitui o anterior e o histórico fica.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_titles', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.string('kind', 10).notNullable()
      table.string('origin_type', 24).notNullable()
      table.uuid('origin_id').notNullable()
      table.string('origin_ref', 120).notNullable()
      table.uuid('partner_id').nullable()
      table.string('party_label', 200).notNullable()
      table.date('issue_date').notNullable()
      table.date('due_date').notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.decimal('exchange_rate', 20, 10).nullable()
      table.decimal('amount', 20, 2).notNullable()
      table.decimal('adjustments', 20, 2).notNullable().defaultTo(0)
      table.decimal('settled', 20, 2).notNullable().defaultTo(0)
      table.string('status', 10).notNullable().defaultTo('OPEN')
      table.integer('plan_no').notNullable().defaultTo(1)
      table.timestamp('synced_at', { useTz: true }).notNullable().defaultTo(this.now())
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'partner_id', 'business_partners')
      table.unique(['tenant_id', 'origin_type', 'origin_id'], {
        indexName: 'finance_titles_origin_unique',
      })
      table.index(
        ['tenant_id', 'legal_entity_id', 'kind', 'status'],
        'finance_titles_portfolio_index'
      )
      table.index(['tenant_id', 'partner_id'], 'finance_titles_partner_index')
      table.check(
        `kind IN ('RECEIVABLE','PAYABLE')
         AND origin_type IN ('SALES_INVOICE','PROCUREMENT_INVOICE','PAYROLL_OBLIGATION')
         AND ((kind = 'RECEIVABLE') = (origin_type = 'SALES_INVOICE'))
         AND status IN ('OPEN','SETTLED') AND amount >= 0 AND settled >= 0 AND plan_no >= 1
         AND due_date >= issue_date`,
        [],
        'finance_titles_values_check'
      )
    })
    // Factos da origem fixos; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_titles_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'TITLE_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id OR NEW.kind IS DISTINCT FROM OLD.kind
           OR NEW.origin_type IS DISTINCT FROM OLD.origin_type OR NEW.origin_id IS DISTINCT FROM OLD.origin_id
           OR NEW.origin_ref IS DISTINCT FROM OLD.origin_ref OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
           OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.due_date IS DISTINCT FROM OLD.due_date
           OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate
           OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.plan_no < OLD.plan_no THEN
          RAISE EXCEPTION 'TITLE_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_titles_fixed BEFORE UPDATE OR DELETE
      ON finance_titles FOR EACH ROW EXECUTE FUNCTION finance_titles_fixed()`)

    createTenantTable(this, 'finance_title_installments', (table) => {
      table.uuid('title_id').notNullable()
      table.integer('plan_no').notNullable()
      table.integer('seq').notNullable()
      table.date('due_date').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.string('reason', 300).nullable()
      tenantForeignKey(table, 'title_id', 'finance_titles')
      table.unique(['tenant_id', 'title_id', 'plan_no', 'seq'], {
        indexName: 'finance_title_installments_unique',
      })
      table.check(
        `plan_no >= 1 AND seq >= 1 AND amount > 0 AND (plan_no = 1 OR reason IS NOT NULL)`,
        [],
        'finance_title_installments_values_check'
      )
    })
    // Planos só de acréscimo.
    this.schema.raw(`
      CREATE FUNCTION finance_title_installments_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'INSTALLMENT_FIXED' USING ERRCODE = '23000';
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_title_installments_fixed BEFORE UPDATE OR DELETE
      ON finance_title_installments FOR EACH ROW EXECUTE FUNCTION finance_title_installments_fixed()`)
  }

  async down() {
    this.schema.dropTable('finance_title_installments')
    this.schema.raw(`DROP FUNCTION finance_title_installments_fixed()`)
    this.schema.dropTable('finance_titles')
    this.schema.raw(`DROP FUNCTION finance_titles_fixed()`)
  }
}
