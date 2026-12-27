import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ok, sendFile } from '#shared/http/respond'
import { FinanceForecastActualsService, FinanceForecastService } from '#modules/finance/index'

/** Previsão de tesouraria (11.10a; saldo mínimo, previsto vs real e CSV no 11.10c): âmbito RBAC de `finance.forecast.*` por entidade legal, verificado no serviço. */
const forecast = new FinanceForecastService()
const actuals = new FinanceForecastActualsService()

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
const idParam = vine.create(vine.object({ id: vine.string().uuid() }))
const exportQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid(),
    source: vine.enum(['BASE', 'SCENARIO', 'VERSION', 'ACTUALS'] as const),
    id: vine.string().uuid().optional(),
  })
)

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
  async updateMinimum(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await forecast.updateMinimum(ctx.tenantContext!, b))
  }
  async actuals(ctx: HttpContext) {
    const p = await ctx.request.validateUsing(idParam, { data: ctx.params })
    return ok(ctx, await actuals.actuals(ctx.tenantContext!, p.id))
  }
  async export(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(exportQuery, { data: ctx.request.qs() })
    return sendFile(ctx, await actuals.export(ctx.tenantContext!, q))
  }
  async updateSettings(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await forecast.updateSettings(ctx.tenantContext!, b))
  }
}
