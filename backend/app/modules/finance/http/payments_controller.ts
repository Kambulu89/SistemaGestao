import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinancePaymentService, FinanceSettingsService } from '#modules/finance/index'
import { PAYMENT_STATUSES } from '#modules/finance/domain/payments'

/** Pagamentos e recebimentos (11.3): âmbito RBAC de `finance.payments.*` por entidade legal, verificado no serviço. */
const payments = new FinancePaymentService()
const settings = new FinanceSettingsService()

const listQuery = vine.create(
  vine.object({
    direction: vine.enum(['IN', 'OUT']).optional(),
    status: vine.enum(PAYMENT_STATUSES).optional(),
    legalEntityId: vine.string().uuid().optional(),
    accountId: vine.string().uuid().optional(),
    q: vine.string().trim().maxLength(100).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const titlesQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid(),
    direction: vine.enum(['IN', 'OUT']),
    partnerId: vine.string().uuid().optional(),
  })
)
const anyBody = vine.create(vine.object({}).allowUnknownProperties())
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(0) }).allowUnknownProperties()
)
const param = (ctx: HttpContext, name = 'id') => {
  const v = ctx.params[name] as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class PaymentsController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await payments.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async options(ctx: HttpContext) {
    return ok(ctx, await payments.options(ctx.tenantContext!))
  }
  async openTitles(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(titlesQuery, { data: ctx.request.qs() })
    return ok(ctx, await payments.openTitles(ctx.tenantContext!, q))
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await payments.get(ctx.tenantContext!, param(ctx)))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return created(ctx, await payments.register(ctx.tenantContext!, b))
  }
  async confirm(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await payments.confirm(ctx.tenantContext!, param(ctx), b))
  }
  async cancel(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await payments.cancel(ctx.tenantContext!, param(ctx), b))
  }
  async settings(ctx: HttpContext) {
    return ok(ctx, await settings.list(ctx.tenantContext!))
  }
  async updateSettings(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await settings.set(ctx.tenantContext!, param(ctx, 'legalEntityId'), b))
  }
}
