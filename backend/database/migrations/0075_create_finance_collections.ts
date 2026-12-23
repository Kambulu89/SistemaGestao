import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.8) — políticas de cobrança e acções de cobrança sobre a carteira (D-085).
 *
 * - `finance_collection_policy_versions`: por entidade legal, versões datadas (em vigor a partir de `valid_from`) com
 *   juro de mora anual, base de dias, dias de tolerância, desconto de pronto pagamento e níveis de cobrança, com a
 *   fonte (contrato ou condições gerais). Rascunho → submetida → aprovada por outra pessoa (ou recusada); submetida e
 *   aprovada são fixas; nada se apaga. Uma aprovada por entidade e data.
 * - `finance_collection_actions`: uma acção por título a receber e nível atingido (gerada de forma idempotente), que
 *   alguém executa e regista (feita, com resultado) ou cancela com motivo. Fechada é fixa.
 * Juros e descontos só se calculam e mostram; nada é cobrado nem concedido automaticamente.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_collection_policy_versions', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.date('valid_from').notNullable()
      table.decimal('interest_rate', 9, 4).notNullable()
      table.integer('day_count').notNullable()
      table.integer('grace_days').notNullable()
      table.decimal('discount_rate', 9, 4).notNullable()
      table.integer('discount_days').notNullable()
      table.jsonb('levels').notNullable()
      table.string('source', 300).notNullable()
      table.string('status', 10).notNullable().defaultTo('DRAFT')
      table.uuid('submitted_by').nullable()
      table.timestamp('submitted_at', { useTz: true }).nullable()
      table.uuid('decided_by').nullable()
      table.timestamp('decided_at', { useTz: true }).nullable()
      table.string('decision_reason', 300).nullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      table.index(
        ['tenant_id', 'legal_entity_id', 'status'],
        'finance_collection_policy_versions_index'
      )
      table.check(
        `status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED')
         AND interest_rate >= 0 AND interest_rate <= 100 AND day_count IN (360, 365)
         AND grace_days BETWEEN 0 AND 365 AND discount_rate >= 0 AND discount_rate <= 100
         AND discount_days BETWEEN 0 AND 365 AND ((discount_rate = 0) = (discount_days = 0))
         AND jsonb_typeof(levels) = 'array'
         AND ((status IN ('SUBMITTED','APPROVED','REJECTED')) = (submitted_by IS NOT NULL AND submitted_at IS NOT NULL))
         AND ((status IN ('APPROVED','REJECTED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL))
         AND (decided_by IS NULL OR decided_by <> submitted_by)
         AND (status <> 'REJECTED' OR decision_reason IS NOT NULL)`,
        [],
        'finance_collection_policy_versions_values_check'
      )
    })
    this.schema.raw(`CREATE UNIQUE INDEX finance_collection_policy_versions_approved_unique
      ON finance_collection_policy_versions (tenant_id, legal_entity_id, valid_from) WHERE status = 'APPROVED'`)
    this.schema.raw(`
      CREATE FUNCTION finance_collection_policy_versions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' AND OLD.status = 'DRAFT' THEN
          RETURN OLD;
        END IF;
        IF TG_OP = 'DELETE' OR OLD.status IN ('APPROVED','REJECTED') THEN
          RAISE EXCEPTION 'POLICY_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status = 'SUBMITTED' AND (NEW.status NOT IN ('APPROVED','REJECTED')
           OR (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_reason','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_reason','version','updated_at','updated_by'])) THEN
          RAISE EXCEPTION 'POLICY_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status = 'DRAFT' AND NEW.status NOT IN ('DRAFT','SUBMITTED') THEN
          RAISE EXCEPTION 'POLICY_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_collection_policy_versions_fixed BEFORE UPDATE OR DELETE
      ON finance_collection_policy_versions FOR EACH ROW EXECUTE FUNCTION finance_collection_policy_versions_fixed()`)

    createTenantTable(this, 'finance_collection_actions', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('title_id').notNullable()
      table.uuid('policy_version_id').notNullable()
      table.integer('level_no').notNullable()
      table.integer('days_threshold').notNullable()
      table.string('action', 16).notNullable()
      table.string('instructions', 300).nullable()
      table.date('due_on').notNullable()
      table.string('status', 10).notNullable().defaultTo('OPEN')
      table.string('result', 500).nullable()
      table.uuid('closed_by').nullable()
      table.timestamp('closed_at', { useTz: true }).nullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'title_id', 'finance_titles')
      tenantForeignKey(table, 'policy_version_id', 'finance_collection_policy_versions')
      table.unique(['tenant_id', 'title_id', 'level_no'], {
        indexName: 'finance_collection_actions_level_unique',
      })
      table.index(
        ['tenant_id', 'legal_entity_id', 'status'],
        'finance_collection_actions_status_index'
      )
      table.check(
        `level_no >= 1 AND days_threshold >= 1
         AND action IN ('REMINDER','CALL','LETTER','VISIT','CREDIT_REVIEW','LEGAL')
         AND status IN ('OPEN','DONE','CANCELLED')
         AND ((status IN ('DONE','CANCELLED')) = (closed_by IS NOT NULL AND closed_at IS NOT NULL AND result IS NOT NULL))`,
        [],
        'finance_collection_actions_values_check'
      )
    })
    this.schema.raw(`
      CREATE FUNCTION finance_collection_actions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status <> 'OPEN'
           OR (to_jsonb(NEW) - ARRAY['status','result','closed_by','closed_at','version','updated_at','updated_by'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','result','closed_by','closed_at','version','updated_at','updated_by']) THEN
          RAISE EXCEPTION 'ACTION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_collection_actions_fixed BEFORE UPDATE OR DELETE
      ON finance_collection_actions FOR EACH ROW EXECUTE FUNCTION finance_collection_actions_fixed()`)
  }

  async down() {
    this.schema.dropTable('finance_collection_actions')
    this.schema.raw(`DROP FUNCTION finance_collection_actions_fixed()`)
    this.schema.dropTable('finance_collection_policy_versions')
    this.schema.raw(`DROP FUNCTION finance_collection_policy_versions_fixed()`)
  }
}
