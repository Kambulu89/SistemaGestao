import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceReconciliationService } from '#modules/finance/index'

/** Conciliação bancária (11.6): âmbito RBAC de `finance.reconciliation.*` por entidade legal, verificado no serviço. */
const reconciliation = new FinanceReconciliationService()

const listQuery = vine.create(
  vine.object({
    accountId: vine.string().uuid().optional(),
    status: vine.enum(['ACTIVE', 'UNDONE']).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const ids = () => vine.array(vine.string().uuid()).maxLength(200).optional()
const matchBody = vine.create(
  vine.object({
    accountId: vine.string().uuid(),
    lineIds: ids(),
    transactionIds: ids(),
    paymentIds: ids(),
    note: vine.string().trim().maxLength(300).optional(),
  })
)
const rulesBody = vine.create(
  vine.object({
    dateWindowDays: vine.number().withoutDecimals(),
    amountTolerance: vine.string().trim().maxLength(30),
    expectedVersion: vine.number().withoutDecimals().min(1).optional(),
  })
)
const undoBody = vine.create(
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

export default class ReconciliationController {
  async accounts(ctx: HttpContext) {
    return ok(ctx, await reconciliation.accounts(ctx.tenantContext!))
  }
  async workspace(ctx: HttpContext) {
    return ok(ctx, await reconciliation.workspace(ctx.tenantContext!, param(ctx)))
  }
  async rules(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(rulesBody, { data: ctx.request.body() })
    return ok(ctx, await reconciliation.saveRules(ctx.tenantContext!, param(ctx), b))
  }
  async auto(ctx: HttpContext) {
    return ok(ctx, await reconciliation.auto(ctx.tenantContext!, param(ctx)))
  }
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await reconciliation.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await reconciliation.get(ctx.tenantContext!, param(ctx)))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(matchBody, { data: ctx.request.body() })
    return created(ctx, await reconciliation.match(ctx.tenantContext!, b))
  }
  async undo(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(undoBody, { data: ctx.request.body() })
    return ok(ctx, await reconciliation.undo(ctx.tenantContext!, param(ctx), b))
  }
}
