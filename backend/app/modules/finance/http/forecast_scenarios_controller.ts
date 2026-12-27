import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { created, ok } from '#shared/http/respond'
import { FinanceForecastScenarioService } from '#modules/finance/index'

/**
 * Cenários e versões publicadas da previsão de tesouraria (11.10b): âmbito RBAC de `finance.forecast.read|manage|publish`
 * por entidade legal, verificado no serviço.
 */
const scenarios = new FinanceForecastScenarioService()

const entityQuery = vine.create(vine.object({ legalEntityId: vine.string().uuid() }))
const idParam = vine.create(vine.object({ id: vine.string().uuid() }))
const compareQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid(),
    scenarioIds: vine.array(vine.string().uuid()).maxLength(5).optional(),
    versionIds: vine.array(vine.string().uuid()).maxLength(5).optional(),
  })
)
const anyBody = vine.create(vine.object({}).allowUnknownProperties())
/** Lista na query: repetida (`?a=1&a=2`) ou separada por vírgulas (`?a=1,2`). */
const asList = (v: unknown) =>
  v === undefined || v === ''
    ? undefined
    : (Array.isArray(v) ? v : [v]).flatMap((x) => String(x).split(',')).filter(Boolean)

export default class ForecastScenariosController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(entityQuery, { data: ctx.request.qs() })
    return ok(ctx, await scenarios.list(ctx.tenantContext!, q.legalEntityId))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return created(ctx, await scenarios.create(ctx.tenantContext!, b))
  }
  async show(ctx: HttpContext) {
    const p = await ctx.request.validateUsing(idParam, { data: ctx.params })
    return ok(ctx, await scenarios.show(ctx.tenantContext!, p.id))
  }
  async update(ctx: HttpContext) {
    const p = await ctx.request.validateUsing(idParam, { data: ctx.params })
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await scenarios.update(ctx.tenantContext!, p.id, b))
  }
  async archive(ctx: HttpContext) {
    const p = await ctx.request.validateUsing(idParam, { data: ctx.params })
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await scenarios.archive(ctx.tenantContext!, p.id, b))
  }
  async evaluate(ctx: HttpContext) {
    const p = await ctx.request.validateUsing(idParam, { data: ctx.params })
    return ok(ctx, await scenarios.evaluate(ctx.tenantContext!, p.id))
  }
  async publish(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return created(ctx, await scenarios.publish(ctx.tenantContext!, b))
  }
  async versions(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(entityQuery, { data: ctx.request.qs() })
    return ok(ctx, await scenarios.versions(ctx.tenantContext!, q.legalEntityId))
  }
  async version(ctx: HttpContext) {
    const p = await ctx.request.validateUsing(idParam, { data: ctx.params })
    return ok(ctx, await scenarios.version(ctx.tenantContext!, p.id))
  }
  async compare(ctx: HttpContext) {
    const qs = ctx.request.qs()
    const q = await ctx.request.validateUsing(compareQuery, {
      data: { ...qs, scenarioIds: asList(qs.scenarioIds), versionIds: asList(qs.versionIds) },
    })
    return ok(
      ctx,
      await scenarios.compare(ctx.tenantContext!, {
        legalEntityId: q.legalEntityId,
        scenarioIds: q.scenarioIds ?? [],
        versionIds: q.versionIds ?? [],
      })
    )
  }
}
