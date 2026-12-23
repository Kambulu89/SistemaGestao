import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.9a) — orçamento por entidade legal e exercício contabilístico (D-086).
 *
 * - `finance_budgets`: um orçamento por entidade e exercício (`fiscal_years` da Contabilidade), aberto ou fechado. A
 *   versão activa é a referência; fechado é fixo.
 * - `finance_budget_versions`: versões numeradas, a primeira sem motivo e as revisões com motivo e a versão de origem.
 *   Rascunho → submetida → aprovada (outra pessoa que não submeteu nem criou) ou recusada → activa → substituída pela
 *   seguinte ou fechada com o orçamento. Uma só activa e uma só em curso por orçamento (índices parciais). O controlo
 *   BLOCK/WARN e a moeda funcional ficam fixos na versão. Na activação grava-se o que ficou abaixo do consumido, se o
 *   aprovador o confirmou (D2a).
 * - `finance_budget_lines`: conta × centro de custo (opcional) × período NORMAL do exercício, valor ≥ 0 em cêntimos
 *   exactos; única por versão mesmo com centro de custo nulo (`NULLS NOT DISTINCT`). Só se alteram em rascunho.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_budgets', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('fiscal_year_id').notNullable()
      table.string('code', 20).notNullable()
      table.string('name', 120).notNullable()
      table.string('status', 10).notNullable().defaultTo('OPEN')
      table.uuid('active_version_id').nullable()
      table.uuid('closed_by').nullable()
      table.timestamp('closed_at', { useTz: true }).nullable()
      table.string('close_reason', 300).nullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'fiscal_year_id', 'fiscal_years')
      table.unique(['tenant_id', 'legal_entity_id', 'fiscal_year_id'], {
        indexName: 'finance_budgets_year_unique',
      })
      table.unique(['tenant_id', 'legal_entity_id', 'code'], {
        indexName: 'finance_budgets_code_unique',
      })
      table.check(
        `status IN ('OPEN','CLOSED')
         AND ((status = 'CLOSED') = (closed_by IS NOT NULL AND closed_at IS NOT NULL AND close_reason IS NOT NULL))`,
        [],
        'finance_budgets_values_check'
      )
    })

    createTenantTable(this, 'finance_budget_versions', (table) => {
      table.uuid('budget_id').notNullable()
      table.integer('number').notNullable()
      table.uuid('based_on_version_id').nullable()
      table.string('reason', 300).nullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.string('control', 8).notNullable()
      table.string('status', 12).notNullable().defaultTo('DRAFT')
      table.uuid('submitted_by').nullable()
      table.timestamp('submitted_at', { useTz: true }).nullable()
      table.uuid('decided_by').nullable()
      table.timestamp('decided_at', { useTz: true }).nullable()
      table.string('decision_reason', 300).nullable()
      table.uuid('activated_by').nullable()
      table.timestamp('activated_at', { useTz: true }).nullable()
      table.jsonb('activation_overruns').nullable()
      table.timestamp('ended_at', { useTz: true }).nullable()
      tenantForeignKey(table, 'budget_id', 'finance_budgets')
      table.unique(['tenant_id', 'budget_id', 'number'], {
        indexName: 'finance_budget_versions_number_unique',
      })
      table.check(
        `number >= 1 AND control IN ('BLOCK','WARN')
         AND status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','ACTIVE','SUPERSEDED','CLOSED')
         AND ((number = 1) = (based_on_version_id IS NULL)) AND (number = 1 OR reason IS NOT NULL)
         AND ((status IN ('SUBMITTED','APPROVED','REJECTED','ACTIVE','SUPERSEDED','CLOSED'))
              = (submitted_by IS NOT NULL AND submitted_at IS NOT NULL))
         AND ((status IN ('APPROVED','REJECTED','ACTIVE','SUPERSEDED','CLOSED'))
              = (decided_by IS NOT NULL AND decided_at IS NOT NULL))
         AND ((status IN ('ACTIVE','SUPERSEDED','CLOSED')) = (activated_by IS NOT NULL AND activated_at IS NOT NULL))
         AND ((status IN ('SUPERSEDED','CLOSED')) = (ended_at IS NOT NULL))
         AND (decided_by IS NULL OR (decided_by <> submitted_by AND decided_by <> created_by))
         AND (status <> 'REJECTED' OR decision_reason IS NOT NULL)
         AND (activation_overruns IS NULL OR jsonb_typeof(activation_overruns) = 'array')`,
        [],
        'finance_budget_versions_values_check'
      )
    })
    // Uma só versão activa e uma só em curso (rascunho, submetida ou aprovada por activar) por orçamento.
    this.schema.raw(`CREATE UNIQUE INDEX finance_budget_versions_active_unique
      ON finance_budget_versions (tenant_id, budget_id) WHERE status = 'ACTIVE'`)
    this.schema.raw(`CREATE UNIQUE INDEX finance_budget_versions_open_unique
      ON finance_budget_versions (tenant_id, budget_id) WHERE status IN ('DRAFT','SUBMITTED','APPROVED')`)
    this.schema
      .raw(`ALTER TABLE finance_budget_versions ADD CONSTRAINT finance_budget_versions_based_on_fk
      FOREIGN KEY (tenant_id, based_on_version_id) REFERENCES finance_budget_versions (tenant_id, id) ON DELETE RESTRICT`)
    this.schema.raw(`ALTER TABLE finance_budgets ADD CONSTRAINT finance_budgets_active_version_fk
      FOREIGN KEY (tenant_id, active_version_id) REFERENCES finance_budget_versions (tenant_id, id) ON DELETE RESTRICT`)

    createTenantTable(this, 'finance_budget_lines', (table) => {
      table.uuid('version_id').notNullable()
      table.uuid('account_id').notNullable()
      table.uuid('cost_center_id').nullable()
      table.uuid('period_id').notNullable()
      table.decimal('amount', 20, 2).notNullable()
      tenantForeignKey(table, 'version_id', 'finance_budget_versions')
      tenantForeignKey(table, 'account_id', 'accounts')
      tenantForeignKey(table, 'cost_center_id', 'cost_centers')
      tenantForeignKey(table, 'period_id', 'fiscal_periods')
      table.check('amount >= 0', [], 'finance_budget_lines_amount_check')
    })
    // Uma linha por conta, centro de custo e período em cada versão, também quando o centro de custo é nulo.
    this.schema.raw(`CREATE UNIQUE INDEX finance_budget_lines_unique ON finance_budget_lines
      (tenant_id, version_id, account_id, cost_center_id, period_id) NULLS NOT DISTINCT`)

    // Orçamento: a entidade e o exercício não mudam; fechado é fixo; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_budgets_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status = 'CLOSED'
           OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
           OR NEW.fiscal_year_id IS DISTINCT FROM OLD.fiscal_year_id THEN
          RAISE EXCEPTION 'BUDGET_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_budgets_fixed BEFORE UPDATE OR DELETE
      ON finance_budgets FOR EACH ROW EXECUTE FUNCTION finance_budgets_fixed()`)

    // Versão: só as transições do ciclo; fora do rascunho o conteúdo não muda; só um rascunho se apaga.
    this.schema.raw(`
      CREATE FUNCTION finance_budget_versions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        allowed text[];
        moving text[] := ARRAY['status','submitted_by','submitted_at','decided_by','decided_at','decision_reason',
          'activated_by','activated_at','activation_overruns','ended_at','version','updated_at','updated_by'];
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.status = 'DRAFT' THEN RETURN OLD; END IF;
          RAISE EXCEPTION 'BUDGET_VERSION_FIXED' USING ERRCODE = '23000';
        END IF;
        allowed := CASE OLD.status
          WHEN 'DRAFT' THEN ARRAY['DRAFT','SUBMITTED']
          WHEN 'SUBMITTED' THEN ARRAY['APPROVED','REJECTED']
          WHEN 'APPROVED' THEN ARRAY['ACTIVE']
          WHEN 'ACTIVE' THEN ARRAY['SUPERSEDED','CLOSED']
          ELSE ARRAY[]::text[] END;
        IF NOT (NEW.status = ANY(allowed)) THEN
          RAISE EXCEPTION 'BUDGET_VERSION_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status <> 'DRAFT' AND (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
          RAISE EXCEPTION 'BUDGET_VERSION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_budget_versions_fixed BEFORE UPDATE OR DELETE
      ON finance_budget_versions FOR EACH ROW EXECUTE FUNCTION finance_budget_versions_fixed()`)

    // Linhas: só se criam, alteram ou apagam enquanto a versão é rascunho.
    this.schema.raw(`
      CREATE FUNCTION finance_budget_lines_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        st text;
      BEGIN
        SELECT status INTO st FROM finance_budget_versions
         WHERE tenant_id = COALESCE(NEW.tenant_id, OLD.tenant_id) AND id = COALESCE(NEW.version_id, OLD.version_id);
        IF st IS DISTINCT FROM 'DRAFT'
           OR (TG_OP = 'UPDATE' AND NEW.version_id IS DISTINCT FROM OLD.version_id) THEN
          RAISE EXCEPTION 'BUDGET_LINES_FIXED' USING ERRCODE = '23000';
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_budget_lines_fixed BEFORE INSERT OR UPDATE OR DELETE
      ON finance_budget_lines FOR EACH ROW EXECUTE FUNCTION finance_budget_lines_fixed()`)
  }

  async down() {
    this.schema.raw(
      `ALTER TABLE finance_budgets DROP CONSTRAINT IF EXISTS finance_budgets_active_version_fk`
    )
    this.schema.dropTable('finance_budget_lines')
    this.schema.raw(`DROP FUNCTION finance_budget_lines_fixed()`)
    this.schema.dropTable('finance_budget_versions')
    this.schema.raw(`DROP FUNCTION finance_budget_versions_fixed()`)
    this.schema.dropTable('finance_budgets')
    this.schema.raw(`DROP FUNCTION finance_budgets_fixed()`)
  }
}
