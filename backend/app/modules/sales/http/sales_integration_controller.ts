import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { SalesIntegrationService } from '#modules/sales/application/sales_integration_service'

/** Integração de Vendas (10.12): âmbito de `sales.integration.read|manage` por entidade legal, no serviço. */
const integration = new SalesIntegrationService()

const listQuery = vine.create(
  vine.object({
    q: vine.string().trim().maxLength(100).optional(),
    status: vine.enum(['PENDING', 'POSTED', 'DRAFTED', 'FAILED']).optional(),
    documentType: vine
      .enum(['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'RECEIPT', 'ADVANCE', 'REFUND'])
      .optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const settlementsQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid(),
    from: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
)
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) }).allowUnknownProperties()
)
const param = (ctx: HttpContext, name = 'id') => {
  const v = ctx.params[name] as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class SalesIntegrationController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await integration.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total, counts: p.counts })
  }
  async forDocument(ctx: HttpContext) {
    return ok(ctx, await integration.forDocument(ctx.tenantContext!, param(ctx, 'documentId')))
  }
  async retry(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await integration.retry(ctx.tenantContext!, param(ctx), b))
  }
  async retryFailed(ctx: HttpContext) {
    return ok(ctx, await integration.retryFailed(ctx.tenantContext!))
  }
  async settlements(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(settlementsQuery, { data: ctx.request.qs() })
    return ok(ctx, await integration.settlements(ctx.tenantContext!, q))
  }
}
