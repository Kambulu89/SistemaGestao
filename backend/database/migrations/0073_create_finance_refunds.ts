import { BaseSchema } from '@adonisjs/lucid/schema'
import { tenantForeignKey } from '#database/support/tables'

const REFUNDS_CHECK_OLD = `status IN ('PENDING','CONFIRMED','REJECTED','CANCELLED')
         AND method IN ('CASH','TRANSFER','CARD','CHEQUE','OTHER') AND amount > 0
         AND (status <> 'CONFIRMED' OR confirmed_by IS NOT NULL)
         AND (confirmed_by IS NULL OR confirmed_by <> created_by)
         AND (status NOT IN ('REJECTED','CANCELLED') OR decision_reason IS NOT NULL)`

/**
 * Finanças (Prompt 11, bloco 11.7b) — reembolsos ao cliente pagos pelas Finanças (D-083).
 *
 * - `sales_refunds`: o reembolso é do crédito de uma nota (como no 10.8) ou do adiantamento por usar de um recibo
 *   (novo): exactamente uma das duas origens.
 * - `sales_receipts.advance_refunded`: o adiantamento reembolsado; usado + reembolsado nunca passa o adiantamento e
 *   só sobe.
 * - `finance_payments.sales_refund_id`: o pagamento das Finanças que pagou um reembolso (um por reembolso, só saída).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(`ALTER TABLE sales_refunds ALTER COLUMN note_id DROP NOT NULL`)
    this.schema.raw(
      `ALTER TABLE sales_refunds DROP CONSTRAINT IF EXISTS sales_refunds_note_required`
    )
    this.schema.alterTable('sales_refunds', (table) => {
      table.uuid('receipt_id').nullable()
      tenantForeignKey(table, 'receipt_id', 'sales_receipts')
      table.unique(['tenant_id', 'receipt_id', 'request_key'], {
        indexName: 'sales_refunds_receipt_key_unique',
      })
    })
    this.schema.raw(`ALTER TABLE sales_refunds DROP CONSTRAINT sales_refunds_values_check`)
    this.schema.raw(`ALTER TABLE sales_refunds ADD CONSTRAINT sales_refunds_values_check CHECK (
      ${REFUNDS_CHECK_OLD} AND ((note_id IS NULL) <> (receipt_id IS NULL)))`)

    this.schema.raw(
      `ALTER TABLE sales_receipts ADD COLUMN advance_refunded numeric(20,2) NOT NULL DEFAULT 0`
    )
    this.schema.raw(`ALTER TABLE sales_receipts ADD CONSTRAINT sales_receipts_advance_refund_check
      CHECK (advance_refunded >= 0 AND advance_used + advance_refunded <= advance_total)`)
    this.schema.raw(`
      CREATE FUNCTION sales_receipts_refund_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.advance_refunded < OLD.advance_refunded THEN
          RAISE EXCEPTION 'RECEIPT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER sales_receipts_refund_fixed BEFORE UPDATE
      ON sales_receipts FOR EACH ROW EXECUTE FUNCTION sales_receipts_refund_fixed()`)

    this.schema.alterTable('finance_payments', (table) => {
      table.uuid('sales_refund_id').nullable()
      tenantForeignKey(table, 'sales_refund_id', 'sales_refunds')
      table.unique(['tenant_id', 'sales_refund_id'], {
        indexName: 'finance_payments_refund_unique',
      })
    })
    this.schema.raw(`ALTER TABLE finance_payments ADD CONSTRAINT finance_payments_refund_check
      CHECK (sales_refund_id IS NULL OR direction = 'OUT')`)
  }

  async down() {
    this.schema.raw(`ALTER TABLE finance_payments DROP CONSTRAINT finance_payments_refund_check`)
    this.schema.alterTable('finance_payments', (table) => {
      table.dropUnique(['tenant_id', 'sales_refund_id'], 'finance_payments_refund_unique')
      table.dropForeign(['tenant_id', 'sales_refund_id'], 'sales_refund_id_tenant_fk')
      table.dropColumn('sales_refund_id')
    })
    this.schema.raw(`DROP TRIGGER sales_receipts_refund_fixed ON sales_receipts`)
    this.schema.raw(`DROP FUNCTION sales_receipts_refund_fixed()`)
    this.schema.raw(
      `ALTER TABLE sales_receipts DROP CONSTRAINT sales_receipts_advance_refund_check`
    )
    this.schema.raw(`ALTER TABLE sales_receipts DROP COLUMN advance_refunded`)
    this.schema.raw(`ALTER TABLE sales_refunds DROP CONSTRAINT sales_refunds_values_check`)
    this.schema.raw(
      `ALTER TABLE sales_refunds ADD CONSTRAINT sales_refunds_values_check CHECK (${REFUNDS_CHECK_OLD}) NOT VALID`
    )
    this.schema.alterTable('sales_refunds', (table) => {
      table.dropUnique(
        ['tenant_id', 'receipt_id', 'request_key'],
        'sales_refunds_receipt_key_unique'
      )
      table.dropForeign(['tenant_id', 'receipt_id'], 'receipt_id_tenant_fk')
      table.dropColumn('receipt_id')
    })
    // Os reembolsos de adiantamento ficam sem nota: a regra antiga volta só para as linhas novas.
    this.schema.raw(`ALTER TABLE sales_refunds ADD CONSTRAINT sales_refunds_note_required
      CHECK (note_id IS NOT NULL) NOT VALID`)
  }
}
