import vine from '@vinejs/vine'
import { ApiError } from '#shared/http/api_error'

/** Filtros dos extractos de conta corrente (datas, entidade, moeda) e formato de exportação. */
const DATE = /^\d{4}-\d{2}-\d{2}$/
const schema = vine.create(
  vine.object({
    from: vine.string().regex(DATE).optional(),
    to: vine.string().regex(DATE).optional(),
    legalEntityId: vine.string().uuid().optional(),
    currency: vine
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    format: vine.enum(['csv', 'xlsx'] as const).optional(),
  })
)

export async function statementQuery(request: {
  qs(): Record<string, unknown>
  validateUsing(validator: typeof schema, options: { data: unknown }): Promise<any>
}) {
  const { format, ...filter } = await request.validateUsing(schema, { data: request.qs() })
  if (filter.from && filter.to && filter.from > filter.to)
    throw ApiError.validation([
      { path: 'to', code: 'BEFORE_FROM', message: 'A data final é anterior à inicial.' },
    ])
  return { format: format as 'csv' | 'xlsx' | undefined, filter }
}
