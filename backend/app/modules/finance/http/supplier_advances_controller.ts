import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceSupplierAdvanceService } from '#modules/finance/index'

/** Adiantamentos a fornecedores (11.7c): âmbito RBAC de `finance.payments.*` por entidade legal, verificado no serviço. */
const advances = new FinanceSupplierAdvanceService()

const listQuery = vine.create(
  vine.object({
    status: vine.enum(['OPEN', 'REVERSED']).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const registerBody = vine.create(
  vine
    .object({
      requestKey: vine.string().trim().maxLength(80),
      accountId: vine.string().uuid(),
      supplierId: vine.string().uuid(),
      amount: vine.string().trim().maxLength(30),
      valueDate: vine.string().trim().maxLength(10),
      method: vine.string().trim().maxLength(10),
      reference: vine.string().trim().maxLength(60),
      notes: vine.string().trim().maxLength(300).optional(),
    })
    .allowUnknownProperties()
)
const applyBody = vine.create(
  vine.object({
    titleId: vine.string().uuid(),
    amount: vine.string().trim().maxLength(30),
    expectedVersion: vine.number().withoutDecimals().min(1),
  })
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class SupplierAdvancesController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await advances.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async options(ctx: HttpContext) {
    return ok(ctx, await advances.options(ctx.tenantContext!))
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await advances.get(ctx.tenantContext!, param(ctx)))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(registerBody, { data: ctx.request.body() })
    return created(ctx, await advances.register(ctx.tenantContext!, b))
  }
  async apply(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(applyBody, { data: ctx.request.body() })
    return ok(ctx, await advances.apply(ctx.tenantContext!, param(ctx), b))
  }
}
