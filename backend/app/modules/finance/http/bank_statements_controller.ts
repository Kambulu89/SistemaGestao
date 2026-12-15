import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import { FinanceStatementService } from '#modules/finance/index'

/** Extractos bancários (11.5): âmbito RBAC de `finance.statements.*` por entidade legal, verificado no serviço. */
const statements = new FinanceStatementService()

const listQuery = vine.create(
  vine.object({
    accountId: vine.string().uuid().optional(),
    status: vine.enum(['IMPORTED', 'CANCELLED']).optional(),
    limit: vine.number().withoutDecimals().min(1).max(200).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const linesQuery = vine.create(
  vine.object({
    q: vine.string().trim().maxLength(80).optional(),
    limit: vine.number().withoutDecimals().min(1).max(500).optional(),
    offset: vine.number().withoutDecimals().min(0).optional(),
  })
)
const fileBody = vine.create(
  vine
    .object({
      accountId: vine.string().optional(),
      fileName: vine.string().maxLength(200).optional(),
      content: vine.string().maxLength(800_000),
    })
    .allowUnknownProperties()
)
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) }).allowUnknownProperties()
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class BankStatementsController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    const p = await statements.list(ctx.tenantContext!, {
      ...q,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async options(ctx: HttpContext) {
    return ok(ctx, await statements.options(ctx.tenantContext!))
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await statements.get(ctx.tenantContext!, param(ctx)))
  }
  async lines(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(linesQuery, { data: ctx.request.qs() })
    const p = await statements.lines(ctx.tenantContext!, param(ctx), {
      ...q,
      limit: q.limit ?? 100,
      offset: q.offset ?? 0,
    })
    return ok(ctx, p.items, { total: p.total })
  }
  async file(ctx: HttpContext) {
    const f = await statements.file(ctx.tenantContext!, param(ctx))
    ctx.response.header('content-type', 'text/csv; charset=utf-8')
    ctx.response.header(
      'content-disposition',
      `attachment; filename="${f.fileName.replace(/[^\w.-]+/g, '_')}"`
    )
    return ctx.response.send(f.content)
  }
  async preview(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(fileBody, { data: ctx.request.body() })
    return ok(ctx, await statements.preview(ctx.tenantContext!, b))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(fileBody, { data: ctx.request.body() })
    return created(ctx, await statements.import(ctx.tenantContext!, b))
  }
  async cancel(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await statements.cancel(ctx.tenantContext!, param(ctx), b))
  }
}
