import { BaseSchema } from '@adonisjs/lucid/schema'
import { createTenantTable, tenantForeignKey } from '#database/support/tables'

/**
 * Impostos por omissão nas vendas — módulo `sales`.
 *
 *  - `customers.withholds_tax`: o cliente retém na fonte.
 *  - `sales_product_taxes`: impostos e retenções a que cada artigo está sujeito (um registo por artigo).
 *
 * Só pré-preenchem as linhas da factura (sempre editáveis antes de emitir): o imposto vem do artigo; a retenção só
 * quando o cliente retém na fonte **e** o artigo está sujeito a ela. Nenhuma taxa é pré-carregada.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('customers', (table) => {
      table.boolean('withholds_tax').notNullable().defaultTo(false)
    })
    createTenantTable(this, 'sales_product_taxes', (table) => {
      table.uuid('product_id').notNullable()
      table.specificType('tax_code_ids', 'uuid[]').notNullable()
      tenantForeignKey(table, 'product_id', 'products')
      table.unique(['tenant_id', 'product_id'], { indexName: 'sales_product_taxes_product_unique' })
      table.check('cardinality(tax_code_ids) <= 5', [], 'sales_product_taxes_values_check')
    })
  }

  async down() {
    this.schema.dropTable('sales_product_taxes')
    this.schema.alterTable('customers', (table) => {
      table.dropColumn('withholds_tax')
    })
  }
}
