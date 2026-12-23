import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceCollectionService } from '#modules/finance/index'

/** Crédito e cobrança (11.8): âmbito RBAC de `finance.collections.*` por entidade legal, verificado no serviço. */
const collections = new FinanceCollectionService()

const entityQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid().optional(),
    asOf: vine
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    overdue: vine.boolean().optional(),
  })
)
const actionsQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid().optional(),
    status: vine.enum(['OPEN', 'DONE', 'CANCELLED']).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const anyBody = vine.create(vine.object({}).allowUnknownProperties())
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) }).allowUnknownProperties()
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class CollectionsController {
  async versions(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(entityQuery, { data: ctx.request.qs() })
    return ok(
      ctx,
      await collections.versions(ctx.tenantContext!, { legalEntityId: q.legalEntityId })
    )
  }
  async version(ctx: HttpContext) {
    return ok(ctx, await collections.version(ctx.tenantContext!, param(ctx)))
  }
  async storeVersion(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return created(ctx, await collections.createVersion(ctx.tenantContext!, b))
  }
  async updateVersion(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await collections.updateVersion(ctx.tenantContext!, param(ctx), b))
  }
  async submit(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await collections.decide(ctx.tenantContext!, param(ctx), b, 'submit'))
  }
  async approve(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await collections.decide(ctx.tenantContext!, param(ctx), b, 'approve'))
  }
  async reject(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await collections.decide(ctx.tenantContext!, param(ctx), b, 'reject'))
  }
  async portfolio(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(entityQuery, { data: ctx.request.qs() })
    return ok(
      ctx,
      await collections.portfolio(ctx.tenantContext!, {
        legalEntityId: q.legalEntityId,
        asOf: q.asOf,
        overdue: q.overdue,
      })
    )
  }
  async generate(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await collections.generate(ctx.tenantContext!, b))
  }
  async actions(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(actionsQuery, { data: ctx.request.qs() })
    const p = await collections.actions(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async done(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await collections.close(ctx.tenantContext!, param(ctx), b, 'DONE'))
  }
  async cancelAction(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await collections.close(ctx.tenantContext!, param(ctx), b, 'CANCELLED'))
  }
}
