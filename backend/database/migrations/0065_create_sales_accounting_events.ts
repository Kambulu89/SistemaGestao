import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Integração de Vendas (Prompt 10, bloco 10.12) — eventos enviados ao motor de contabilização (origem `SALES`):
 * emissão de factura/factura-recibo, notas de crédito e débito, recebimentos confirmados, usos de adiantamento e
 * reembolsos confirmados. Um evento por facto (chave idempotente única); os montantes (na moeda funcional) calculam-se
 * no envio a partir do documento, por isso um evento falhado (sem regra, sem câmbio) repete-se sem bloquear o documento
 * e sem duplicar o lançamento (o motor também é idempotente pela chave). O stock e o custo das vendas continuam a ser
 * contabilizados pelo Inventário (expedição e devolução, 8.10), nunca aqui.
 */
export default class extends BaseSchema {
  async up() {
    createTenantTable(this, 'sales_accounting_events', (table) => {
      table.uuid('legal_entity_id').notNullable()
      table.string('document_type', 16).notNullable()
      table.uuid('document_id').notNullable()
      table.string('event', 40).notNullable()
      table.string('source_ref', 120).notNullable()
      table.date('occurred_on').notNullable()
      table.decimal('total', 20, 2).nullable()
      table.jsonb('amounts').nullable()
      table.string('third_party_ref', 80).nullable()
      table.string('idempotency_key', 120).notNullable()
      table.string('status', 10).notNullable().defaultTo('PENDING')
      table.uuid('posting_event_id').nullable()
      table.string('error', 500).nullable()
      table.integer('attempts').notNullable().defaultTo(0)
      tenantForeignKey(table, 'legal_entity_id', 'legal_entities')
      tenantForeignKey(table, 'posting_event_id', 'posting_events')
      table.unique(['tenant_id', 'idempotency_key'], {
        indexName: 'sales_accounting_events_key_unique',
      })
      table.index(
        ['tenant_id', 'document_type', 'document_id'],
        'sales_accounting_events_doc_index'
      )
      table.index(['tenant_id', 'status'], 'sales_accounting_events_status_index')
      table.check(
        `document_type IN ('INVOICE','CREDIT_NOTE','DEBIT_NOTE','RECEIPT','ADVANCE','REFUND')
         AND status IN ('PENDING','POSTED','DRAFTED','FAILED') AND attempts >= 0
         AND (status NOT IN ('POSTED','DRAFTED') OR (posting_event_id IS NOT NULL AND amounts IS NOT NULL))
         AND (status <> 'FAILED' OR error IS NOT NULL)`,
        [],
        'sales_accounting_events_values_check'
      )
    })
    // Contabilizado não volta atrás nem muda de montantes; não se apaga.
    this.schema.raw(`
      CREATE FUNCTION sales_accounting_events_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'EVENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.document_id IS DISTINCT FROM OLD.document_id
           OR NEW.event IS DISTINCT FROM OLD.event THEN
          RAISE EXCEPTION 'EVENT_FIXED' USING ERRCODE = '23000';
        END IF;
        IF OLD.status IN ('POSTED','DRAFTED') AND (NEW.status IS DISTINCT FROM OLD.status
            OR NEW.amounts IS DISTINCT FROM OLD.amounts OR NEW.posting_event_id IS DISTINCT FROM OLD.posting_event_id) THEN
          RAISE EXCEPTION 'EVENT_FIXED' USING ERRCODE = '23000';
        END IF;
        RETURN NEW;
      END $$`)
    this.schema.raw(`CREATE TRIGGER sales_accounting_events_fixed BEFORE UPDATE OR DELETE
      ON sales_accounting_events FOR EACH ROW EXECUTE FUNCTION sales_accounting_events_fixed()`)
  }

  async down() {
    this.schema.dropTable('sales_accounting_events')
    this.schema.raw(`DROP FUNCTION sales_accounting_events_fixed()`)
  }
}
