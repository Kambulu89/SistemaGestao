import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinancePaymentReversalService } from '#modules/finance/index'

/** Estornos de pagamentos executados (11.7a): âmbito RBAC de `finance.payments.*` por entidade, verificado no serviço. */
const reversals = new FinancePaymentReversalService()

const listQuery = vine.create(
  vine.object({
    status: vine.enum(['PENDING', 'EXECUTED', 'REJECTED', 'CANCELLED']).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const requestBody = vine.create(
  vine.object({
    requestKey: vine.string().trim().maxLength(80),
    reason: vine.string().trim().maxLength(300),
  })
)
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) })
)
const decision = vine.create(
  vine.object({
    expectedVersion: vine.number().withoutDecimals().min(1),
    reason: vine.string().trim().maxLength(300),
  })
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class PaymentReversalsController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await reversals.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await reversals.get(ctx.tenantContext!, param(ctx)))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(requestBody, { data: ctx.request.body() })
    return created(ctx, await reversals.request(ctx.tenantContext!, param(ctx), b))
  }
  async execute(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await reversals.execute(ctx.tenantContext!, param(ctx), b))
  }
  async reject(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(decision, { data: ctx.request.body() })
    return ok(ctx, await reversals.decide(ctx.tenantContext!, param(ctx), b, 'REJECTED'))
  }
  async cancel(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(decision, { data: ctx.request.body() })
    return ok(ctx, await reversals.decide(ctx.tenantContext!, param(ctx), b, 'CANCELLED'))
  }
}
