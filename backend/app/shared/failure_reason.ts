import logger from '@adonisjs/core/services/logger'
import { ApiError } from '#shared/http/api_error'

/**
 * Motivo de falha que se pode gravar e mostrar a quem usa a aplicação (eventos contabilísticos falhados, fila fiscal,
 * facturação recorrente…).
 *
 * - Recusa esperada (`ApiError`): a mensagem de negócio, que é específica e útil ("Não há regra activa…").
 * - Erro inesperado (base de dados, programação, adaptador): o detalhe técnico vai **só** para o log interno, com o
 *   contexto; quem usa vê uma mensagem segura com a referência do pedido, sem SQL, nomes de tabelas, caminhos nem
 *   tokens.
 */
export function failureReason(
  error: unknown,
  where: string,
  context: { requestId?: string | null; tenantId?: string | null; subjectId?: string | null } = {}
): { code: string; message: string } {
  if (error instanceof ApiError) {
    const detail = (error.details?.[0] as { message?: string } | undefined)?.message
    return { code: error.code, message: (detail ?? error.message).slice(0, 500) }
  }
  logger.error({ err: error, where, ...context }, `Erro técnico inesperado em ${where}`)
  const ref = context.requestId ? ` (referência ${context.requestId})` : ''
  return {
    code: 'INTERNAL_ERROR',
    message: `Erro técnico inesperado; ficou registado para análise${ref}. Pode repetir mais tarde ou contactar o suporte.`,
  }
}
