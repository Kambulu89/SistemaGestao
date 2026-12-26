import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Finanças (Prompt 11, bloco 11.9b) — data do documento no livro de compromissos das Compras (P1-1, D-087).
 *
 * O livro (`procurement_commitments`, 9.10) guardava só o ano civil (`fiscal_year`) e o orçamento das Finanças é por
 * exercício contabilístico, que pode não ser civil. Cada movimento novo passa a gravar a data do documento que o
 * gerou (requisição aprovada, data da ordem, data da factura ou da nota de crédito).
 *
 * - O livro continua só de acréscimo (o gatilho `APPEND_ONLY` do 9.10 mantém-se): não se reescreve nenhuma linha antiga.
 * - `CHECK (document_date IS NOT NULL) NOT VALID`: obrigatória em todas as linhas novas, sem validar as históricas.
 * - Linhas históricas (sem data): lidas como 1 de Janeiro do seu `fiscal_year` (regra documentada em D-087).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('procurement_commitments', (table) => {
      table.date('document_date').nullable()
    })
    this.schema
      .raw(`ALTER TABLE procurement_commitments ADD CONSTRAINT procurement_commitments_document_date_check
      CHECK (document_date IS NOT NULL) NOT VALID`)
    this.schema.raw(`CREATE INDEX procurement_commitments_le_date_index
      ON procurement_commitments (tenant_id, legal_entity_id, document_date)`)
  }

  async down() {
    this.schema.raw(`DROP INDEX IF EXISTS procurement_commitments_le_date_index`)
    this.schema.raw(
      `ALTER TABLE procurement_commitments DROP CONSTRAINT IF EXISTS procurement_commitments_document_date_check`
    )
    this.schema.alterTable('procurement_commitments', (table) => {
      table.dropColumn('document_date')
    })
  }
}
