import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceRefundService } from '#modules/finance/index'

/** Reembolsos ao cliente pagos pelas Finanças (11.7b): âmbito de `finance.payments.*` por entidade, no serviço. */
const refunds = new FinanceRefundService()

const executeBody = vine.create(
  vine.object({
    accountId: vine.string().uuid(),
    expectedVersion: vine.number().withoutDecimals().min(1),
  })
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class FinanceRefundsController {
  async index(ctx: HttpContext) {
    return ok(ctx, await refunds.list(ctx.tenantContext!))
  }
  async execute(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(executeBody, { data: ctx.request.body() })
    return ok(ctx, await refunds.execute(ctx.tenantContext!, param(ctx), b))
  }
}
