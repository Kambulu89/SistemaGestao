import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { ok, sendFile } from '#shared/http/respond'
import { SalesReportService } from '#modules/sales/application/report_service'
import { REPORT_FORMATS, REPORT_KINDS } from '#modules/sales/domain/reports'

/** Relatórios de vendas (10.13): âmbito RBAC de `sales.reports.read` por entidade legal, verificado no serviço. */
const reports = new SalesReportService()

const DATE = /^\d{4}-\d{2}-\d{2}$/
const query = vine.create(
  vine.object({
    from: vine.string().regex(DATE).optional(),
    to: vine.string().regex(DATE).optional(),
    legalEntityId: vine.string().uuid().optional(),
    format: vine.enum(REPORT_FORMATS).optional(),
  })
)
const kindParam = vine.create(vine.object({ kind: vine.enum(REPORT_KINDS) }))

export default class SalesReportsController {
  async options(ctx: HttpContext) {
    return ok(ctx, await reports.options(ctx.tenantContext!))
  }

  async show(ctx: HttpContext) {
    const { kind } = await ctx.request.validateUsing(kindParam, { data: ctx.params })
    const { format, ...f } = await ctx.request.validateUsing(query, { data: ctx.request.qs() })
    if (format === 'csv' || format === 'xlsx')
      return sendFile(ctx, await reports.export(ctx.tenantContext!, { kind, ...f }, format))
    return ok(ctx, await reports.run(ctx.tenantContext!, { kind, ...f }))
  }
}
