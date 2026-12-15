import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { ApiError } from '#shared/http/api_error'

/**
 * Rotas públicas que alteram estado (login, recuperação, convites) só aceitam `application/json`.
 *
 * Não têm sessão, por isso não há token CSRF; um formulário HTML noutro site (urlencoded, multipart, text/plain) não
 * passa pelo preflight do CORS e permitiria um CSRF de login (pôr o browser da vítima na conta do atacante). Um pedido
 * JSON de outra origem exige preflight, que o CORS recusa às origens não permitidas.
 */
export default class JsonOnlyMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!ctx.request.is(['json'])) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envie o pedido em JSON.')
    }
    return next()
  }
}
