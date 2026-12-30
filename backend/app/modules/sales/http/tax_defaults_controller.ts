import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { TaxDefaultsService } from '#modules/sales/application/tax_defaults_service'

/** Impostos por omissão dos artigos e sugestão para as linhas (permissões verificadas no serviço). */
const service = new TaxDefaultsService()

const saveBody = vine.create(
  vine.object({
    taxCodeIds: vine.array(vine.string().trim()).maxLength(5),
    expectedVersion: vine.number().withoutDecimals().min(0),
  })
)
const suggestQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid(),
    customerId: vine.string().uuid(),
    productIds: vine.string().trim().maxLength(20000),
  })
)
const productId = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class TaxDefaultsController {
  async product(ctx: HttpContext) {
    return ok(ctx, await service.product(ctx.tenantContext!, productId(ctx)))
  }
  async setProduct(ctx: HttpContext) {
    const body = await ctx.request.validateUsing(saveBody, { data: ctx.request.body() })
    return ok(ctx, await service.setProduct(ctx.tenantContext!, productId(ctx), body))
  }
  async suggest(ctx: HttpContext) {
    // O parser da query já separa "a,b" em lista.
    const qs = ctx.request.qs()
    const productIds = Array.isArray(qs.productIds) ? qs.productIds.join(',') : qs.productIds
    const q = await ctx.request.validateUsing(suggestQuery, { data: { ...qs, productIds } })
    return ok(ctx, await service.suggest(ctx.tenantContext!, q))
  }
}
