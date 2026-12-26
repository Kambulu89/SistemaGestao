import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'
import { created, ok, sendFile } from '#shared/http/respond'
import { isUuid } from '#shared/db/sql'
import {
  FinanceBudgetExecutionService,
  FinanceBudgetService,
  FinanceBudgetSettingsService,
} from '#modules/finance/index'

/** Orçamentos (11.9a): âmbito RBAC de `finance.budgets.*` por entidade legal, verificado no serviço. */
const budgets = new FinanceBudgetService()
const execution = new FinanceBudgetExecutionService()
const settings = new FinanceBudgetSettingsService()

const listQuery = vine.create(
  vine.object({
    legalEntityId: vine.string().uuid().optional(),
    status: vine.enum(['OPEN', 'CLOSED']).optional(),
  })
)
const reportQuery = vine.create(vine.object({ versionId: vine.string().uuid().optional() }))
const settingsQuery = vine.create(vine.object({ legalEntityId: vine.string().uuid() }))
const anyBody = vine.create(vine.object({}).allowUnknownProperties())
const versioned = vine.create(
  vine.object({ expectedVersion: vine.number().withoutDecimals().min(1) }).allowUnknownProperties()
)
const param = (ctx: HttpContext) => {
  const v = ctx.params.id as string
  if (!isUuid(v)) throw ApiError.notFound()
  return v
}

export default class BudgetsController {
  async index(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    return ok(ctx, await budgets.list(ctx.tenantContext!, q))
  }
  async options(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(listQuery, { data: ctx.request.qs() })
    return ok(ctx, await budgets.options(ctx.tenantContext!, { legalEntityId: q.legalEntityId }))
  }
  async store(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return created(ctx, await budgets.create(ctx.tenantContext!, b))
  }
  async show(ctx: HttpContext) {
    return ok(ctx, await budgets.show(ctx.tenantContext!, param(ctx)))
  }
  async revise(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return created(ctx, await budgets.revise(ctx.tenantContext!, param(ctx), b))
  }
  async close(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.close(ctx.tenantContext!, param(ctx), b))
  }
  async version(ctx: HttpContext) {
    return ok(ctx, await budgets.version(ctx.tenantContext!, param(ctx)))
  }
  async saveLines(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.saveLines(ctx.tenantContext!, param(ctx), b))
  }
  async discard(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.discard(ctx.tenantContext!, param(ctx), b))
  }
  async check(ctx: HttpContext) {
    return ok(ctx, await budgets.check(ctx.tenantContext!, param(ctx)))
  }
  async submit(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.decide(ctx.tenantContext!, param(ctx), b, 'submit'))
  }
  async approve(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.decide(ctx.tenantContext!, param(ctx), b, 'approve'))
  }
  async reject(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.decide(ctx.tenantContext!, param(ctx), b, 'reject'))
  }
  async activate(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(versioned, { data: ctx.request.body() })
    return ok(ctx, await budgets.activate(ctx.tenantContext!, param(ctx), b))
  }
  async report(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(reportQuery, { data: ctx.request.qs() })
    return ok(ctx, await execution.report(ctx.tenantContext!, param(ctx), q))
  }
  async reconciliation(ctx: HttpContext) {
    return ok(ctx, await execution.reconciliation(ctx.tenantContext!, param(ctx)))
  }
  async exportReport(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(reportQuery, { data: ctx.request.qs() })
    return sendFile(ctx, await execution.export(ctx.tenantContext!, param(ctx), q))
  }
  async settings(ctx: HttpContext) {
    const q = await ctx.request.validateUsing(settingsQuery, { data: ctx.request.qs() })
    return ok(ctx, await settings.show(ctx.tenantContext!, q.legalEntityId))
  }
  async updateSettings(ctx: HttpContext) {
    const b = await ctx.request.validateUsing(anyBody, { data: ctx.request.body() })
    return ok(ctx, await settings.update(ctx.tenantContext!, b))
  }
}
