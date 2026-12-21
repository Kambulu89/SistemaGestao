import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

const PAYMENTS_CHECK_OLD = `direction IN ('IN','OUT') AND amount > 0 AND advance >= 0 AND advance <= amount
         AND (direction = 'IN' OR advance = 0)
         AND method IN ('CASH','TRANSFER','CARD','CHEQUE','OTHER')
         AND status IN ('PENDING','CONFIRMED','CANCELLED')
         AND ((status = 'CONFIRMED') = (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL AND treasury_transaction_id IS NOT NULL))
         AND (confirmed_by IS NULL OR confirmed_by <> created_by)
         AND (status <> 'CANCELLED' OR decision_reason IS NOT NULL)`

const RECEIPTS_CHECK_OLD = `purpose IN ('RECEIPT','INVOICE_RECEIPT') AND (purpose = 'RECEIPT' OR invoice_id IS NOT NULL)
         AND status IN ('PENDING','CONFIRMED','REJECTED','CANCELLED')
         AND method IN ('CASH','TRANSFER','CARD','CHEQUE','OTHER')
         AND amount > 0 AND allocated_total >= 0 AND advance_total >= 0 AND advance_used >= 0
         AND allocated_total + advance_total <= amount AND advance_used <= advance_total
         AND (status <> 'CONFIRMED' OR (confirmed_by IS NOT NULL AND allocated_total + advance_total = amount))
         AND (confirmed_by IS NULL OR confirmed_by <> created_by)
         AND (status NOT IN ('REJECTED','CANCELLED') OR decision_reason IS NOT NULL)
         AND ((number IS NULL) = (fiscal_number IS NULL))`

/**
 * Finanças (Prompt 11, bloco 11.7a) — estorno de pagamentos e recebimentos executados (D-082).
 *
 * - `finance_payment_reversals`: pedido de estorno com motivo (pendente) e decisão de outra pessoa (executado ou
 *   recusado); anulável por quem pediu. Um pedido activo (pendente ou executado) por pagamento. Decidido é fixo.
 * - O pagamento executado passa a `REVERSED` (só essa transição; o resto continua fixo).
 * - As origens desfazem a liquidação só por acréscimo:
 *   - Compras e salários: linha de pagamento negativa ligada à original (`reversal_of_id`, uma por pagamento); o pago da
 *     obrigação só desce dentro da operação de estorno (`app.settlement_reversal` na transacção).
 *   - Vendas: o recibo confirmado passa a `REVERSED` (anulado em simulação, com motivo e quem anulou); o recebido da
 *     factura só desce dentro da operação de estorno.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'finance_payment_reversals', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.uuid('payment_id').notNullable()
      table.string('reason', 300).notNullable()
      table.string('status', 10).notNullable().defaultTo('PENDING')
      table.uuid('decided_by').nullable()
      table.timestamp('decided_at', { useTz: true }).nullable()
      table.string('decision_reason', 300).nullable()
      table.uuid('treasury_transaction_id').nullable()
      table.string('request_key', 80).notNullable()
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'payment_id', 'finance_payments')
      tenantForeignKey(table, 'treasury_transaction_id', 'treasury_transactions')
      table.unique(['tenant_id', 'request_key'], {
        indexName: 'finance_payment_reversals_key_unique',
      })
      table.index(['tenant_id', 'status'], 'finance_payment_reversals_status_index')
      table.check(
        `status IN ('PENDING','EXECUTED','REJECTED','CANCELLED')
         AND ((status IN ('EXECUTED','REJECTED','CANCELLED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL))
         AND (status NOT IN ('EXECUTED','REJECTED') OR decided_by <> created_by)
         AND (status <> 'CANCELLED' OR decided_by = created_by)
         AND (status NOT IN ('REJECTED','CANCELLED') OR decision_reason IS NOT NULL)
         AND ((status = 'EXECUTED') = (treasury_transaction_id IS NOT NULL))`,
        [],
        'finance_payment_reversals_values_check'
      )
    })
    this.schema.raw(`CREATE UNIQUE INDEX finance_payment_reversals_active_unique
      ON finance_payment_reversals (tenant_id, payment_id) WHERE status IN ('PENDING','EXECUTED')`)
    this.schema.raw(`
      CREATE FUNCTION finance_payment_reversals_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING'
           OR NEW.payment_id IS DISTINCT FROM OLD.payment_id OR NEW.reason IS DISTINCT FROM OLD.reason
           OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.request_key IS DISTINCT FROM OLD.request_key THEN
          RAISE EXCEPTION 'REVERSAL_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER finance_payment_reversals_fixed BEFORE UPDATE OR DELETE
      ON finance_payment_reversals FOR EACH ROW EXECUTE FUNCTION finance_payment_reversals_fixed()`)

    // Pagamento: executado → estornado (só o estado muda).
    this.schema.raw(`ALTER TABLE finance_payments DROP CONSTRAINT finance_payments_values_check`)
    this.schema
      .raw(`ALTER TABLE finance_payments ADD CONSTRAINT finance_payments_values_check CHECK (
      ${PAYMENTS_CHECK_OLD.replace(
        "'CONFIRMED','CANCELLED')",
        "'CONFIRMED','CANCELLED','REVERSED')"
      ).replace("((status = 'CONFIRMED') =", "((status IN ('CONFIRMED','REVERSED')) =")})`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION finance_payments_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status = 'CONFIRMED' AND NEW.status = 'REVERSED'
           AND (to_jsonb(NEW) - ARRAY['status','version','updated_at','updated_by'])
               = (to_jsonb(OLD) - ARRAY['status','version','updated_at','updated_by']) THEN
          RETURN NEW;
        END IF;
        IF OLD.status <> 'PENDING' THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.advance IS DISTINCT FROM OLD.advance
           OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id OR NEW.direction IS DISTINCT FROM OLD.direction
           OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.request_key IS DISTINCT FROM OLD.request_key
           OR NEW.status = 'REVERSED' THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)

    // Compras: pagamento negativo ligado ao original; o pago só desce dentro do estorno.
    this.schema.alterTable('procurement_payments', (table) => {
      table.uuid('reversal_of_id').nullable()
      table.unique(['tenant_id', 'reversal_of_id'], {
        indexName: 'procurement_payments_reversal_unique',
      })
    })
    this.schema
      .raw(`ALTER TABLE procurement_payments ADD CONSTRAINT procurement_payments_reversal_fk
      FOREIGN KEY (tenant_id, reversal_of_id) REFERENCES procurement_payments (tenant_id, id) ON DELETE RESTRICT`)
    this.schema.raw(
      `ALTER TABLE procurement_payments DROP CONSTRAINT procurement_payments_values_check`
    )
    this.schema
      .raw(`ALTER TABLE procurement_payments ADD CONSTRAINT procurement_payments_values_check CHECK (
      (reversal_of_id IS NULL AND amount > 0 AND amount_functional >= 0)
      OR (reversal_of_id IS NOT NULL AND amount < 0 AND amount_functional <= 0))`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION procurement_payables_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.amount <> OLD.amount
           OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.exchange_rate <> OLD.exchange_rate
           OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
           OR (NEW.paid_amount < OLD.paid_amount AND coalesce(current_setting('app.settlement_reversal', true), '') <> 'on')
           OR NEW.credited_amount < OLD.credited_amount THEN
          RAISE EXCEPTION 'PROCUREMENT_PAYABLE_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)

    // Salários: pagamento negativo ligado ao original.
    this.schema.alterTable('payroll_obligation_payments', (table) => {
      table.uuid('reversal_of_id').nullable()
      table.unique(['tenant_id', 'reversal_of_id'], {
        indexName: 'payroll_obligation_payments_reversal_unique',
      })
    })
    this.schema
      .raw(`ALTER TABLE payroll_obligation_payments ADD CONSTRAINT payroll_obligation_payments_reversal_fk
      FOREIGN KEY (tenant_id, reversal_of_id) REFERENCES payroll_obligation_payments (tenant_id, id) ON DELETE RESTRICT`)
    this.schema.raw(
      `ALTER TABLE payroll_obligation_payments DROP CONSTRAINT payroll_obligation_payments_amount_check`
    )
    this.schema
      .raw(`ALTER TABLE payroll_obligation_payments ADD CONSTRAINT payroll_obligation_payments_amount_check
      CHECK ((reversal_of_id IS NULL AND amount > 0) OR (reversal_of_id IS NOT NULL AND amount < 0))`)

    // Vendas: recibo confirmado → anulado (em simulação), com motivo; o recebido da factura só desce no estorno.
    this.schema.raw(`ALTER TABLE sales_receipts ADD COLUMN reversal_reason varchar(300) NULL,
      ADD COLUMN reversed_by uuid NULL, ADD COLUMN reversed_at timestamptz NULL`)
    this.schema.raw(`ALTER TABLE sales_receipts DROP CONSTRAINT sales_receipts_values_check`)
    this.schema.raw(`ALTER TABLE sales_receipts ADD CONSTRAINT sales_receipts_values_check CHECK (
      ${RECEIPTS_CHECK_OLD.replace(
        "'REJECTED','CANCELLED')\n",
        "'REJECTED','CANCELLED','REVERSED')\n"
      ).replace("(status <> 'CONFIRMED' OR", "(status NOT IN ('CONFIRMED','REVERSED') OR")}
      AND ((status = 'REVERSED') = (reversal_reason IS NOT NULL AND reversed_by IS NOT NULL AND reversed_at IS NOT NULL)))`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sales_receipts_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status = 'CONFIRMED' AND NEW.status = 'REVERSED'
           AND (to_jsonb(NEW) - ARRAY['status','reversal_reason','reversed_by','reversed_at','version','updated_at','updated_by'])
               = (to_jsonb(OLD) - ARRAY['status','reversal_reason','reversed_by','reversed_at','version','updated_at','updated_by']) THEN
          RETURN NEW;
        END IF;
        IF OLD.status <> 'PENDING' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.amount IS DISTINCT FROM OLD.amount
            OR NEW.allocated_total IS DISTINCT FROM OLD.allocated_total OR NEW.advance_total IS DISTINCT FROM OLD.advance_total
            OR NEW.number IS DISTINCT FROM OLD.number OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
            OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.received_date IS DISTINCT FROM OLD.received_date) THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.advance_used < OLD.advance_used OR OLD.status = 'REVERSED' THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sales_invoices_kind_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status <> 'DRAFT' AND NEW.document_kind IS DISTINCT FROM OLD.document_kind THEN
          RAISE EXCEPTION 'INVOICE_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.paid_total < OLD.paid_total AND coalesce(current_setting('app.settlement_reversal', true), '') <> 'on' THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
  }

  async down() {
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sales_invoices_kind_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status <> 'DRAFT' AND NEW.document_kind IS DISTINCT FROM OLD.document_kind THEN
          RAISE EXCEPTION 'INVOICE_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.paid_total < OLD.paid_total THEN
          RAISE EXCEPTION 'PAYMENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sales_receipts_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status <> 'PENDING' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.amount IS DISTINCT FROM OLD.amount
            OR NEW.allocated_total IS DISTINCT FROM OLD.allocated_total OR NEW.advance_total IS DISTINCT FROM OLD.advance_total
            OR NEW.number IS DISTINCT FROM OLD.number OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
            OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.received_date IS DISTINCT FROM OLD.received_date) THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.advance_used < OLD.advance_used THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`ALTER TABLE sales_receipts DROP CONSTRAINT sales_receipts_values_check`)
    this.schema.raw(
      `ALTER TABLE sales_receipts ADD CONSTRAINT sales_receipts_values_check CHECK (${RECEIPTS_CHECK_OLD}) NOT VALID`
    )
    this.schema
      .raw(`ALTER TABLE sales_receipts DROP COLUMN reversal_reason, DROP COLUMN reversed_by,
      DROP COLUMN reversed_at`)
    this.schema.raw(
      `ALTER TABLE payroll_obligation_payments DROP CONSTRAINT payroll_obligation_payments_amount_check`
    )
    this.schema
      .raw(`ALTER TABLE payroll_obligation_payments ADD CONSTRAINT payroll_obligation_payments_amount_check
      CHECK (amount > 0) NOT VALID`)
    this.schema.raw(
      `ALTER TABLE payroll_obligation_payments DROP CONSTRAINT payroll_obligation_payments_reversal_fk`
    )
    this.schema.alterTable('payroll_obligation_payments', (table) => {
      table.dropUnique(
        ['tenant_id', 'reversal_of_id'],
        'payroll_obligation_payments_reversal_unique'
      )
      table.dropColumn('reversal_of_id')
    })
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION procurement_payables_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.amount <> OLD.amount
           OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.exchange_rate <> OLD.exchange_rate
           OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
           OR NEW.paid_amount < OLD.paid_amount OR NEW.credited_amount < OLD.credited_amount THEN
          RAISE EXCEPTION 'PROCUREMENT_PAYABLE_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(
      `ALTER TABLE procurement_payments DROP CONSTRAINT procurement_payments_values_check`
    )
    this.schema
      .raw(`ALTER TABLE procurement_payments ADD CONSTRAINT procurement_payments_values_check
      CHECK (amount > 0 AND amount_functional >= 0) NOT VALID`)
    this.schema.raw(
      `ALTER TABLE procurement_payments DROP CONSTRAINT procurement_payments_reversal_fk`
    )
    this.schema.alterTable('procurement_payments', (table) => {
      table.dropUnique(['tenant_id', 'reversal_of_id'], 'procurement_payments_reversal_unique')
      table.dropColumn('reversal_of_id')
    })
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION finance_payments_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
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
    this.schema.raw(`ALTER TABLE finance_payments DROP CONSTRAINT finance_payments_values_check`)
    this.schema.raw(
      `ALTER TABLE finance_payments ADD CONSTRAINT finance_payments_values_check CHECK (${PAYMENTS_CHECK_OLD}) NOT VALID`
    )
    this.schema.dropTable('finance_payment_reversals')
    this.schema.raw(`DROP FUNCTION finance_payment_reversals_fixed()`)
  }
}
