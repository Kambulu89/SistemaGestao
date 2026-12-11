import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceTitleService } from '#modules/finance/index'
import { ORIGIN_TYPES, TITLE_KINDS } from '#modules/finance/domain/titles'

/** Carteira de títulos (11.2): âmbito RBAC de `finance.titles.*` por entidade legal, verificado no serviço. */
const titles = new FinanceTitleService()

const DATE = /^\d{4}-\d{2}-\d{2}$/
const listQuery = vine.create(
  vine.object({
    kind: vine.enum(TITLE_KINDS).optional(),
    legalEntityId: vine.string().uuid().optional(),
    status: vine.enum(['OPEN', 'OVERDUE', 'SETTLED']).optional(),
    partnerId: vine.string().uuid().optional(),
    originType: vine.enum(ORIGIN_TYPES).optional(),
    q: vine.string().trim().maxLength(100).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const agingQuery = vine.create(
  vine.object({
    kind: vine.enum(TITLE_KINDS).optional(),
    legalEntityId: vine.string().uuid().optional(),
    asOf: vine.string().regex(DATE).optional(),
  })
)
const syncBody = vine.create(vine.object({ legalEntityId: vine.string().uuid().optional() }))
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) }).allowUnknownProperties()
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class TitlesController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await titles.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await titles.get(ctx.tenantContext!, param(ctx)))
  }
  async replan(ctx: HttpContext) {
    const body = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await titles.replan(ctx.tenantContext!, param(ctx), body))
  }
  async aging(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(agingQuery, { data: ctx.request.qs() })
    return ok(ctx, await titles.aging(ctx.tenantContext!, q))
  }
  async sync(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(syncBody, { data: ctx.request.body() })
    return ok(ctx, await titles.sync(ctx.tenantContext!, b.legalEntityId))
  }
}
