import type { HttpContext } from '@adonisjs/core/http'
import { ok, sendFile } from '#shared/http/respond'
import { statementQuery } from '#shared/http/statement_query'
import { SupplierStatementService } from '#modules/procurement/application/account_statement_service'

/** Conta corrente: permissões por entidade legal verificadas no serviço. */
const statements = new SupplierStatementService()

export default class AccountStatementController {
  async show(ctx: HttpContext) {
    const { format, filter } = await statementQuery(ctx.request)
    const id = ctx.params.id as string
    if (format)
      return sendFile(ctx, await statements.export(ctx.tenantContext!, id, filter, format))
    return ok(ctx, await statements.statement(ctx.tenantContext!, id, filter))
  }
}
