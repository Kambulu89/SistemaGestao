import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import {
  FinancialAccountService,
  TreasuryCategoryService,
  TreasuryTransactionService,
} from '#modules/finance/index'
import { ACCOUNT_KINDS, DIRECTIONS, TX_KINDS, TX_STATUSES } from '#modules/finance/domain/treasury'

/** Tesouraria (11.1): âmbito RBAC de `finance.*` por entidade legal, verificado no serviço. */
const accounts = new FinancialAccountService()
const categories = new TreasuryCategoryService()
const transactions = new TreasuryTransactionService()

const DATE = /^\d{4}-\d{2}-\d{2}$/
const page = {
  limit: vine.number().withoutDecimals().min(1).max(200).optional(),
  offset: vine.number().withoutDecimals().min(0).optional(),
}
const accountQuery = vine.create(
  vine.object({
    kind: vine.enum(ACCOUNT_KINDS).optional(),
    status: vine.enum(['ACTIVE', 'INACTIVE']).optional(),
    legalEntityId: vine.string().uuid().optional(),
    q: vine.string().trim().maxLength(100).optional(),
    ...page,
  })
)
const txQuery = vine.create(
  vine.object({
    accountId: vine.string().uuid().optional(),
    legalEntityId: vine.string().uuid().optional(),
    status: vine.enum(TX_STATUSES).optional(),
    kind: vine.enum(TX_KINDS).optional(),
    direction: vine.enum(DIRECTIONS).optional(),
    from: vine.string().regex(DATE).optional(),
    to: vine.string().regex(DATE).optional(),
    q: vine.string().trim().maxLength(100).optional(),
    ...page,
  })
)
const eventQuery = vine.create(
  vine.object({
    status: vine.enum(['PENDING', 'POSTED', 'DRAFTED', 'FAILED']).optional(),
    ...page,
  })
)
const anyBody = vine.create(vine.object({}).allowUnknownProperties())
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(0) }).allowUnknownProperties()
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}
const body = (ctx: HttpContext) => ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
const vbody = (ctx: HttpContext) =>
  ctx.request.validateUsing(versioned, { data: ctx.request.body() })

export default class TreasuryController {
  async options(ctx: HttpContext) {
    return ok(ctx, await accounts.options(ctx.tenantContext!))
  }
  async categories(ctx: HttpContext) {
    return ok(ctx, await categories.list(ctx.tenantContext!))
  }
  async storeCategory(ctx: HttpContext) {
    const id = await categories.create(ctx.tenantContext!, await body(ctx))
    return created(
      ctx,
      (await categories.list(ctx.tenantContext!)).find((c) => c.id === id)
    )
  }
  async updateCategory(ctx: HttpContext) {
    const id = param(ctx)
    await categories.update(ctx.tenantContext!, id, await vbody(ctx))
    return ok(
      ctx,
      (await categories.list(ctx.tenantContext!)).find((c) => c.id === id)
    )
  }

  async accounts(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(accountQuery, { data: ctx.request.qs() })
    const p = await accounts.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async showAccount(ctx: HttpContext) {
    return ok(ctx, await accounts.get(ctx.tenantContext!, param(ctx)))
  }
  async storeAccount(ctx: HttpContext) {
    return created(ctx, await accounts.create(ctx.tenantContext!, await body(ctx)))
  }
  async updateAccount(ctx: HttpContext) {
    return ok(ctx, await accounts.update(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async sessions(ctx: HttpContext) {
    return ok(ctx, await accounts.sessions(ctx.tenantContext!, param(ctx)))
  }
  async openSession(ctx: HttpContext) {
    return ok(ctx, await accounts.openSession(ctx.tenantContext!, param(ctx), await body(ctx)))
  }
  async closeSession(ctx: HttpContext) {
    return ok(ctx, await accounts.closeSession(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }

  async transactions(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(txQuery, { data: ctx.request.qs() })
    const p = await transactions.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async showTransaction(ctx: HttpContext) {
    return ok(ctx, await transactions.get(ctx.tenantContext!, param(ctx)))
  }
  async storeMovement(ctx: HttpContext) {
    return created(ctx, await transactions.createMovement(ctx.tenantContext!, await body(ctx)))
  }
  async storeTransfer(ctx: HttpContext) {
    return created(ctx, await transactions.createTransfer(ctx.tenantContext!, await body(ctx)))
  }
  async confirm(ctx: HttpContext) {
    return ok(ctx, await transactions.confirm(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async cancel(ctx: HttpContext) {
    return ok(ctx, await transactions.cancel(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
  async reverse(ctx: HttpContext) {
    return created(
      ctx,
      await transactions.reverse(ctx.tenantContext!, param(ctx), await vbody(ctx))
    )
  }
  async events(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(eventQuery, { data: ctx.request.qs() })
    const p = await transactions.events(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async retryEvent(ctx: HttpContext) {
    return ok(ctx, await transactions.retryEvent(ctx.tenantContext!, param(ctx), await vbody(ctx)))
  }
}
