import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.4) — instruções e lotes de pagamento.
 *
 * - Lote: rascunho → submetido → aprovado (por outra pessoa) → executado (não por quem preparou); ou rejeitado /
 *   cancelado com motivo. Aprovado ≠ executado. Estados finais fixos; nunca se apaga.
 * - Instrução: um título a pagar e o montante. Um título só está num lote activo (rascunho, submetido ou aprovado) de
 *   cada vez — índice único parcial — para não haver lotes duplicados. Na execução, as instruções de cada contraparte
 *   tornam-se um pagamento das Finanças (11.3), executado num savepoint: o que a origem recusar fica FALHADO com o
 *   motivo e não arrasta o resto.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_payment_batches', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.date('value_date').notNullable()
      table.string('method', 10).notNullable()
      table.string('reference', 60).notNullable()
      table.string('description', 200).nullable()
      table.string('status', 12).notNullable().defaultTo('DRAFT')
      table.integer('lines_count').notNullable().defaultTo(0)
      table.decimal('total', 20, 2).notNullable().defaultTo(0)
      table.uuid('submitted_by').nullable()
      table.timestamp('submitted_at', { useTz: true }).nullable()
      table.uuid('approved_by').nullable()
      table.timestamp('approved_at', { useTz: true }).nullable()
      table.uuid('executed_by').nullable()
      table.timestamp('executed_at', { useTz: true }).nullable()
      table.integer('executed_count').notNullable().defaultTo(0)
      table.integer('failed_count').notNullable().defaultTo(0)
      table.string('decision_reason', 300).nullable()
      table.string('request_key', 80).notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      table.unique(['tenant_id', 'request_key'], {
        indexName: 'finance_payment_batches_key_unique',
      })
      table.index(
        ['tenant_id', 'legal_entity_id', 'status'],
        'finance_payment_batches_entity_index'
      )
      table.check(
        `status IN ('DRAFT','SUBMITTED','APPROVED','EXECUTED','REJECTED','CANCELLED')
         AND method IN ('TRANSFER','CHEQUE','CASH','OTHER')
         AND lines_count >= 0 AND total >= 0 AND executed_count >= 0 AND failed_count >= 0
         AND (status IN ('DRAFT','CANCELLED') OR (submitted_by IS NOT NULL AND submitted_at IS NOT NULL))
         AND (status NOT IN ('APPROVED','EXECUTED') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
         AND (status <> 'EXECUTED' OR (executed_by IS NOT NULL AND executed_at IS NOT NULL))
         AND (status NOT IN ('REJECTED','CANCELLED') OR decision_reason IS NOT NULL)
         AND (approved_by IS NULL OR (approved_by <> created_by AND approved_by <> submitted_by))
         AND (executed_by IS NULL OR (executed_by <> created_by AND executed_by <> submitted_by))`,
        [],
        'finance_payment_batches_values_check'
      )
    })
    // Transições válidas; estados finais fixos; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_payment_batches_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status IN ('EXECUTED','REJECTED','CANCELLED') THEN
          RAISE EXCEPTION 'BATCH_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
             (OLD.status = 'DRAFT' AND NEW.status IN ('SUBMITTED','CANCELLED'))
          OR (OLD.status = 'SUBMITTED' AND NEW.status IN ('APPROVED','REJECTED','CANCELLED'))
          OR (OLD.status = 'APPROVED' AND NEW.status IN ('EXECUTED','CANCELLED'))) THEN
          RAISE EXCEPTION 'BATCH_TRANSITION' USING ERRCODE = '23000';
        END IF;
        IF OLD.status <> 'DRAFT' AND (NEW.total IS DISTINCT FROM OLD.total OR NEW.lines_count IS DISTINCT FROM OLD.lines_count
           OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id OR NEW.value_date IS DISTINCT FROM OLD.value_date) THEN
          RAISE EXCEPTION 'BATCH_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_payment_batches_fixed BEFORE UPDATE OR DELETE
      ON finance_payment_batches FOR EACH ROW EXECUTE FUNCTION finance_payment_batches_fixed()`)

    createTenantTable(this, 'finance_payment_instructions', (table) => {
      table.uuid('batch_id').notNullable()
      table.uuid('title_id').notNullable()
      table.string('party_key', 220).notNullable()
      table.string('party_label', 200).notNullable()
      table.decimal('amount', 20, 2).notNullable()
      table.boolean('active').notNullable().defaultTo(true)
      table.string('status', 10).notNullable().defaultTo('PENDING')
      table.uuid('payment_id').nullable()
      table.string('error', 500).nullable()
      tenantForeignKey(table, 'batch_id', 'finance_payment_batches', 'CASCADE')
      tenantForeignKey(table, 'title_id', 'finance_titles')
      tenantForeignKey(table, 'payment_id', 'finance_payments')
      table.unique(['tenant_id', 'batch_id', 'title_id'], {
        indexName: 'finance_payment_instructions_line_unique',
      })
      table.index(['tenant_id', 'batch_id'], 'finance_payment_instructions_batch_index')
      table.check(
        `amount > 0 AND status IN ('PENDING','EXECUTED','FAILED')
         AND ((status = 'EXECUTED') = (payment_id IS NOT NULL))
         AND (status <> 'FAILED' OR error IS NOT NULL)
         AND (status = 'PENDING' OR NOT active)`,
        [],
        'finance_payment_instructions_values_check'
      )
    })
    // Um título num só lote activo de cada vez.
    this.schema.raw(`CREATE UNIQUE INDEX finance_payment_instructions_active_unique
      ON finance_payment_instructions (tenant_id, title_id) WHERE active`)
    // Instrução: só se apaga ou altera o montante com o lote em rascunho; o resultado da execução fica fixo.
    this.schema.raw(`
      CREATE FUNCTION finance_payment_instructions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE st varchar;
      BEGIN
        SELECT status INTO st FROM finance_payment_batches WHERE tenant_id = OLD.tenant_id AND id = OLD.batch_id;
        IF TG_OP = 'DELETE' THEN
          IF st IS NOT NULL AND st <> 'DRAFT' THEN
            RAISE EXCEPTION 'INSTRUCTION_FIXED' USING ERRCODE = '23000';
          END IF;
          RETURN OLD;
        END IF;
        IF OLD.status <> 'PENDING' OR NEW.title_id IS DISTINCT FROM OLD.title_id OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
           OR (NEW.amount IS DISTINCT FROM OLD.amount AND st <> 'DRAFT') THEN
          RAISE EXCEPTION 'INSTRUCTION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_payment_instructions_fixed BEFORE UPDATE OR DELETE
      ON finance_payment_instructions FOR EACH ROW EXECUTE FUNCTION finance_payment_instructions_fixed()`)
  }

  async down() {
    this.schema.dropTable('finance_payment_instructions')
    this.schema.raw(`DROP FUNCTION finance_payment_instructions_fixed()`)
    this.schema.dropTable('finance_payment_batches')
    this.schema.raw(`DROP FUNCTION finance_payment_batches_fixed()`)
  }
}
