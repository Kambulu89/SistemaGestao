import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Retenção na fonte nas compras, reconhecida na validação da factura.
 *
 *  - As linhas guardam os códigos de retenção escolhidos; a factura guarda o total retido e o detalhe (código, taxa,
 *    base) calculado pelo motor fiscal com as taxas confirmadas à data da factura.
 *  - A obrigação ao fornecedor nasce líquida (total − retenção); a retenção vai à contabilidade como montante próprio.
 *  - As notas de crédito revertem a retenção na proporção do que creditam.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('purchase_invoice_lines', (table) => {
      table.specificType('withholding_code_ids', 'uuid[]').notNullable().defaultTo('{}')
    })
    this.schema.alterTable('purchase_invoices', (table) => {
      table.decimal('withholding_total', 20, 2).notNullable().defaultTo(0)
      table.jsonb('withholdings').nullable()
      table.check(
        'withholding_total >= 0 AND withholding_total <= total_amount',
        [],
        'purchase_invoices_withholding_check'
      )
    })
    this.schema.alterTable('purchase_credit_notes', (table) => {
      table.decimal('withholding_total', 20, 2).notNullable().defaultTo(0)
      table.check(
        'withholding_total >= 0 AND withholding_total <= total_amount',
        [],
        'purchase_credit_notes_withholding_check'
      )
    })
    this.fixed(`OR NEW.withholding_total IS DISTINCT FROM OLD.withholding_total
             OR NEW.withholdings IS DISTINCT FROM OLD.withholdings`)
  }

  async down() {
    this.fixed('')
    this.schema.alterTable('purchase_credit_notes', (table) => {
      table.dropChecks('purchase_credit_notes_withholding_check')
      table.dropColumn('withholding_total')
    })
    this.schema.alterTable('purchase_invoices', (table) => {
      table.dropChecks('purchase_invoices_withholding_check')
      table.dropColumn('withholding_total')
      table.dropColumn('withholdings')
    })
    this.schema.alterTable('purchase_invoice_lines', (table) => {
      table.dropColumn('withholding_code_ids')
    })
  }

  /** A função de 0050, com a retenção também fixa enquanto há excepção pendente. */
  private fixed(extra: string) {
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION purchase_invoices_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status IN ('VALIDATED','REJECTED','CANCELLED') THEN
          RAISE EXCEPTION 'PURCHASE_INVOICE_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
           OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id THEN
          RAISE EXCEPTION 'PURCHASE_INVOICE_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status = 'PENDING_EXCEPTION' AND (
             NEW.invoice_number IS DISTINCT FROM OLD.invoice_number OR NEW.invoice_date IS DISTINCT FROM OLD.invoice_date
             OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.declared_total IS DISTINCT FROM OLD.declared_total
             OR NEW.total_amount IS DISTINCT FROM OLD.total_amount OR NEW.divergences IS DISTINCT FROM OLD.divergences
             ${extra}) THEN
          RAISE EXCEPTION 'PURCHASE_INVOICE_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
  }
}
