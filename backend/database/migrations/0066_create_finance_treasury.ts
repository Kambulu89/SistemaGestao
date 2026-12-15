import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Finanças (Prompt 11, bloco 11.1) — tesouraria: contas financeiras (bancárias, sobre as contas bancárias aprovadas
 * das configurações, e caixas), sessões de caixa, categorias de tesouraria e movimentos.
 *
 * - O saldo de cada conta é derivado dos movimentos CONFIRMADOS por gatilho (nunca editado à mão) e não fica negativo
 *   salvo se a conta o permitir.
 * - Movimento confirmado é só de acréscimo: não se altera nem apaga; corrige-se com um contra-movimento (`REVERSAL`,
 *   um por movimento).
 * - Registo ≠ confirmação: os movimentos manuais e as transferências nascem PENDENTES e só contam quando outra pessoa
 *   os confirma (a base recusa `confirmed_by = created_by`). Excepções, registadas: o movimento de caixa feito na
 *   sessão aberta pelo operador, e a diferença de contagem ao abrir/fechar a caixa (com motivo).
 * - Cada pedido de registo traz uma chave idempotente (repetir devolve o mesmo movimento).
 * - Eventos contabilísticos (origem `FINANCE`), um por facto, como nas vendas (D-070).
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'treasury_categories', (table) => {
      table.string('code', 30).notNullable()
      table.string('name', 120).notNullable()
      table.string('direction', 4).notNullable()
      table.string('status', 10).notNullable().defaultTo('ACTIVE')
      table.unique(['tenant_id', 'code'], { indexName: 'treasury_categories_code_unique' })
      table.check(
        `direction IN ('IN','OUT','BOTH') AND status IN ('ACTIVE','INACTIVE') AND code ~ '^[A-Z0-9_]+$'`,
        [],
        'treasury_categories_values_check'
      )
    })

    createTenantTable(this, 'financial_accounts', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('branch_id').nullable()
      table.string('kind', 4).notNullable()
      table.string('code', 30).notNullable()
      table.string('name', 120).notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.uuid('bank_account_id').nullable()
      table.decimal('balance', 20, 2).notNullable().defaultTo(0)
      table.boolean('allow_negative').notNullable().defaultTo(false)
      table.string('status', 10).notNullable().defaultTo('ACTIVE')
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'branch_id', 'branches')
      tenantForeignKey(table, 'bank_account_id', 'bank_accounts')
      table.unique(['tenant_id', 'code'], { indexName: 'financial_accounts_code_unique' })
      table.unique(['tenant_id', 'bank_account_id'], {
        indexName: 'financial_accounts_bank_unique',
      })
      table.index(['tenant_id', 'legal_entity_id'], 'financial_accounts_entity_index')
      table.check(
        `kind IN ('BANK','CASH') AND status IN ('ACTIVE','INACTIVE') AND code ~ '^[A-Z0-9_]+$'
         AND ((kind = 'BANK') = (bank_account_id IS NOT NULL))
         AND (allow_negative OR balance >= 0)`,
        [],
        'financial_accounts_values_check'
      )
    })

    createTenantTable(this, 'cash_sessions', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.string('status', 10).notNullable().defaultTo('OPEN')
      table.uuid('opened_by').notNullable()
      table.timestamp('opened_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.decimal('opening_expected', 20, 2).notNullable()
      table.decimal('opening_counted', 20, 2).notNullable()
      table.string('opening_reason', 300).nullable()
      table.uuid('closed_by').nullable()
      table.timestamp('closed_at', { useTz: true }).nullable()
      table.decimal('closing_expected', 20, 2).nullable()
      table.decimal('closing_counted', 20, 2).nullable()
      table.string('closing_reason', 300).nullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      table.index(['tenant_id', 'financial_account_id'], 'cash_sessions_account_index')
      table.check(
        `status IN ('OPEN','CLOSED') AND opening_counted >= 0
         AND (opening_counted = opening_expected OR opening_reason IS NOT NULL)
         AND ((status = 'CLOSED') = (closed_at IS NOT NULL AND closed_by IS NOT NULL AND closing_counted IS NOT NULL AND closing_expected IS NOT NULL))
         AND (closing_counted IS NULL OR closing_counted >= 0)
         AND (closing_counted IS NULL OR closing_counted = closing_expected OR closing_reason IS NOT NULL)`,
        [],
        'cash_sessions_values_check'
      )
    })
    // Uma sessão aberta por caixa.
    this.schema
      .raw(`CREATE UNIQUE INDEX cash_sessions_open_unique ON cash_sessions (tenant_id, financial_account_id)
      WHERE status = 'OPEN'`)

    createTenantTable(this, 'treasury_transactions', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('financial_account_id').notNullable()
      table.uuid('cash_session_id').nullable()
      table.string('direction', 3).notNullable()
      table.string('kind', 16).notNullable()
      table.uuid('category_id').nullable()
      table.decimal('amount', 20, 2).notNullable()
      table.specificType('currency', 'char(3)').notNullable()
      table.date('value_date').notNullable()
      table.string('reference', 80).nullable()
      table.string('description', 300).notNullable()
      table.string('counterparty', 160).nullable()
      table.uuid('transfer_id').nullable()
      table.uuid('reversal_of_id').nullable()
      table.string('status', 10).notNullable().defaultTo('PENDING')
      table.uuid('confirmed_by').nullable()
      table.timestamp('confirmed_at', { useTz: true }).nullable()
      table.string('decision_reason', 300).nullable()
      table.string('request_key', 80).nullable()
      table.string('request_hash', 64).nullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'financial_account_id', 'financial_accounts')
      tenantForeignKey(table, 'cash_session_id', 'cash_sessions')
      tenantForeignKey(table, 'category_id', 'treasury_categories')
      table.unique(['tenant_id', 'reversal_of_id'], {
        indexName: 'treasury_transactions_reversal_unique',
      })
      table.index(
        ['tenant_id', 'financial_account_id', 'value_date'],
        'treasury_transactions_account_index'
      )
      table.index(['tenant_id', 'transfer_id'], 'treasury_transactions_transfer_index')
      table.index(['tenant_id', 'status'], 'treasury_transactions_status_index')
      table.check(
        `direction IN ('IN','OUT') AND amount > 0
         AND kind IN ('OPENING','MANUAL','TRANSFER','CASH_DIFFERENCE','REVERSAL')
         AND status IN ('PENDING','CONFIRMED','CANCELLED')
         AND ((status = 'CONFIRMED') = (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
         AND (status <> 'CANCELLED' OR decision_reason IS NOT NULL)
         AND ((kind = 'REVERSAL') = (reversal_of_id IS NOT NULL))
         AND (kind <> 'REVERSAL' OR decision_reason IS NOT NULL)
         AND ((kind = 'TRANSFER') = (transfer_id IS NOT NULL))
         AND (kind <> 'CASH_DIFFERENCE' OR cash_session_id IS NOT NULL)
         AND (kind NOT IN ('MANUAL','OPENING','TRANSFER') OR confirmed_by IS NULL OR confirmed_by <> created_by
              OR cash_session_id IS NOT NULL)`,
        [],
        'treasury_transactions_values_check'
      )
    })
    this.schema.raw(`ALTER TABLE treasury_transactions ADD CONSTRAINT reversal_of_id_tenant_fk
      FOREIGN KEY (tenant_id, reversal_of_id) REFERENCES treasury_transactions (tenant_id, id) ON DELETE RESTRICT`)
    // Uma chave de pedido por empresa (a transferência gera dois movimentos com a mesma chave, um por sentido).
    this.schema.raw(`CREATE UNIQUE INDEX treasury_transactions_key_unique ON treasury_transactions
      (tenant_id, request_key, direction) WHERE request_key IS NOT NULL`)

    // Movimento: só PENDENTE → CONFIRMADO ou CANCELADO; confirmado/cancelado é fixo; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION treasury_transactions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'TRANSACTION_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status <> 'PENDING' THEN
          RAISE EXCEPTION 'TRANSACTION_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.direction IS DISTINCT FROM OLD.direction
           OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id OR NEW.currency IS DISTINCT FROM OLD.currency
           OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
           OR NEW.transfer_id IS DISTINCT FROM OLD.transfer_id OR NEW.reversal_of_id IS DISTINCT FROM OLD.reversal_of_id
           OR NEW.request_key IS DISTINCT FROM OLD.request_key OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
          RAISE EXCEPTION 'TRANSACTION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER treasury_transactions_fixed BEFORE UPDATE OR DELETE
      ON treasury_transactions FOR EACH ROW EXECUTE FUNCTION treasury_transactions_fixed()`)

    // Saldo derivado: cada movimento que fica CONFIRMADO soma (entrada) ou subtrai (saída) ao saldo da conta.
    this.schema.raw(`
      CREATE FUNCTION treasury_transactions_balance() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'CONFIRMED' AND (TG_OP = 'INSERT' OR OLD.status <> 'CONFIRMED') THEN
          UPDATE financial_accounts
             SET balance = balance + CASE WHEN NEW.direction = 'IN' THEN NEW.amount ELSE -NEW.amount END
           WHERE tenant_id = NEW.tenant_id AND id = NEW.financial_account_id;
        END IF;
        RETURN NULL;
      END $$`)
    this.schema.raw(`CREATE TRIGGER treasury_transactions_balance AFTER INSERT OR UPDATE
      ON treasury_transactions FOR EACH ROW EXECUTE FUNCTION treasury_transactions_balance()`)

    // Conta: o saldo só muda pelo gatilho dos movimentos; a moeda, a entidade, o tipo e a conta bancária são fixos.
    this.schema.raw(`
      CREATE FUNCTION financial_accounts_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'ACCOUNT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.balance IS DISTINCT FROM OLD.balance AND pg_trigger_depth() < 2 THEN
          RAISE EXCEPTION 'BALANCE_DERIVED' USING ERRCODE = '23000';
        END IF;
        IF NEW.currency IS DISTINCT FROM OLD.currency OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
           OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id
           OR NEW.code IS DISTINCT FROM OLD.code THEN
          RAISE EXCEPTION 'ACCOUNT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER financial_accounts_fixed BEFORE UPDATE OR DELETE
      ON financial_accounts FOR EACH ROW EXECUTE FUNCTION financial_accounts_fixed()`)

    // Sessão fechada é fixa; nunca se apaga.
    this.schema.raw(`
      CREATE FUNCTION cash_sessions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status = 'CLOSED' THEN
          RAISE EXCEPTION 'SESSION_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.opening_counted IS DISTINCT FROM OLD.opening_counted OR NEW.opening_expected IS DISTINCT FROM OLD.opening_expected
           OR NEW.opened_by IS DISTINCT FROM OLD.opened_by OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id THEN
          RAISE EXCEPTION 'SESSION_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER cash_sessions_fixed BEFORE UPDATE OR DELETE
      ON cash_sessions FOR EACH ROW EXECUTE FUNCTION cash_sessions_fixed()`)

    createTenantTable(this, 'finance_accounting_events', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('transaction_id').notNullable()
      table.string('event', 40).notNullable()
      table.string('source_ref', 120).notNullable()
      table.date('occurred_on').notNullable()
      table.decimal('total', 20, 2).nullable()
      table.jsonb('amounts').nullable()
      table.string('idempotency_key', 120).notNullable()
      table.string('status', 10).notNullable().defaultTo('PENDING')
      table.uuid('posting_event_id').nullable()
      table.string('error', 500).nullable()
      table.integer('attempts').notNullable().defaultTo(0)
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'transaction_id', 'treasury_transactions')
      tenantForeignKey(table, 'posting_event_id', 'posting_events')
      table.unique(['tenant_id', 'idempotency_key'], {
        indexName: 'finance_accounting_events_key_unique',
      })
      table.index(['tenant_id', 'transaction_id'], 'finance_accounting_events_tx_index')
      table.index(['tenant_id', 'status'], 'finance_accounting_events_status_index')
      table.check(
        `status IN ('PENDING','POSTED','DRAFTED','FAILED') AND attempts >= 0
         AND (status NOT IN ('POSTED','DRAFTED') OR (posting_event_id IS NOT NULL AND amounts IS NOT NULL))
         AND (status <> 'FAILED' OR error IS NOT NULL)`,
        [],
        'finance_accounting_events_values_check'
      )
    })
    this.schema.raw(`
      CREATE FUNCTION finance_accounting_events_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'EVENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
           OR NEW.event IS DISTINCT FROM OLD.event THEN
          RAISE EXCEPTION 'EVENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status IN ('POSTED','DRAFTED') AND (NEW.status IS DISTINCT FROM OLD.status
            OR NEW.amounts IS DISTINCT FROM OLD.amounts OR NEW.posting_event_id IS DISTINCT FROM OLD.posting_event_id) THEN
          RAISE EXCEPTION 'EVENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_accounting_events_fixed BEFORE UPDATE OR DELETE
      ON finance_accounting_events FOR EACH ROW EXECUTE FUNCTION finance_accounting_events_fixed()`)
  }

  async down() {
    this.schema.dropTable('finance_accounting_events')
    this.schema.raw(`DROP FUNCTION finance_accounting_events_fixed()`)
    this.schema.dropTable('treasury_transactions')
    this.schema.raw(`DROP FUNCTION treasury_transactions_fixed()`)
    this.schema.raw(`DROP FUNCTION treasury_transactions_balance()`)
    this.schema.dropTable('cash_sessions')
    this.schema.raw(`DROP FUNCTION cash_sessions_fixed()`)
    this.schema.dropTable('financial_accounts')
    this.schema.raw(`DROP FUNCTION financial_accounts_fixed()`)
    this.schema.dropTable('treasury_categories')
  }
}
