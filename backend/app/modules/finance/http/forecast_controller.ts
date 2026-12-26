import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ok } from '#shared/http/respond'
import { FinanceForecastService } from '#modules/finance/index'

/** Previsão de tesouraria (11.10a): âmbito RBAC de `finance.forecast.*` por entidade legal, verificado no serviço. */
const forecast = new FinanceForecastService()

const entityQuery = vine.create(vine.object({ legalEntityId: vine.string().uuid() }))
const itemsQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid(),
    period: vine
      .string()
      .regex(/^(W\d{2}|M\d{4}-\d{2})$/)
      .optional(),
    category: vine
      .string()
      .regex(/^[A-Z_]{3,30}$/)
      .optional(),
  })
)
const anyBody = vine.create(vine.object({}).allowUnknownProperties())

export default class ForecastController {
  async entities(ctx: HttpContext) {
    return ok(ctx, await forecast.entities(ctx.tenantContext!))
  }
  async show(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(entityQuery, { data: ctx.request.qs() })
    return ok(ctx, await forecast.forecast(ctx.tenantContext!, q.legalEntityId))
  }
  async items(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(itemsQuery, { data: ctx.request.qs() })
    return ok(ctx, await forecast.items(ctx.tenantContext!, q))
  }
  async settings(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(entityQuery, { data: ctx.request.qs() })
    return ok(ctx, await forecast.settings(ctx.tenantContext!, q.legalEntityId))
  }
  async updateSettings(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await forecast.updateSettings(ctx.tenantContext!, b))
  }
}
