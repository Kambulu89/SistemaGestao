import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceBatchService } from '#modules/finance/index'

/** Lotes de pagamento (11.4): âmbito RBAC de `finance.batches.*` por entidade legal, verificado no serviço. */
const batches = new FinanceBatchService()

const listQuery = vine.create(
  vine.object({
    status: vine
      .enum(['DRAFT', 'SUBMITTED', 'APPROVED', 'EXECUTED', 'REJECTED', 'CANCELLED'])
      .optional(),
    legalEntityId: vine.string().uuid().optional(),
    q: vine.string().trim().maxLength(60).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const anyBody = vine.create(vine.object({}).allowUnknownProperties())
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) }).allowUnknownProperties()
)
const param = (ctx: HttpContext, name = 'id') => {
  const v = ctx.params[name] as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}
const vbody = (ctx: HttpContext) =>
  ctx.request.validateUsing(versioned, { data: ctx.request.body() })

export default class BatchesController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await batches.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async options(ctx: HttpContext) {
    return ok(ctx, await batches.options(ctx.tenantContext!))
  }
  async candidates(ctx: HttpContext) {
    return ok(ctx, await batches.candidates(ctx.tenantContext!, param(ctx)))
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await batches.get(ctx.tenantContext!, param(ctx)))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return created(ctx, await batches.create(ctx.tenantContext!, b))
  }
  async addInstructions(ctx: HttpContext) {
    return ok(ctx, await batches.addInstructions(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async removeInstruction(ctx: HttpContext) {
    return ok(
      ctx,
      await batches.removeInstruction(
        ctx.tenantContext!,
        param(ctx),
        param(ctx, 'titleId'),
        await vbody(ctx)
      )
    )
  }
  async submit(ctx: HttpContext) {
    return ok(ctx, await batches.submit(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async approve(ctx: HttpContext) {
    return ok(ctx, await batches.approve(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async reject(ctx: HttpContext) {
    return ok(ctx, await batches.reject(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async cancel(ctx: HttpContext) {
    return ok(ctx, await batches.cancel(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async execute(ctx: HttpContext) {
    return ok(ctx, await batches.execute(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
}
