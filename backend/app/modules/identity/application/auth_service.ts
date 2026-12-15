import hash from '@adonisjs/core/services/hash'
import { ApiError } from '#shared/http/api_error'
import { normalizeEmail, type User } from '#modules/identity/domain/user'
import { UserRepository } from '#modules/identity/infrastructure/user_repository'
import { SessionRepository } from '#modules/identity/infrastructure/session_repository'
import logger from '@adonisjs/core/services/logger'
import {
  hitRateLimit,
  peekRateLimits,
  resetRateLimit,
} from '#modules/identity/infrastructure/rate_limiter'
import { deviceTokenFor, hmac, isDeviceTokenFor } from '#modules/identity/infrastructure/secrets'

/** Usado quando o email não existe, para o tempo de resposta não revelar se a conta existe. */
let dummyHash: string | undefined

export interface LoginResult {
  user: User
  sessionToken: string
  /** Nova marca de dispositivo conhecido para este browser (D-079). */
  deviceToken: string
}

/**
 * Política de tentativas de entrada (D-079). Contam-se só **falhas**, em janelas de 15 minutos guardadas no PostgreSQL
 * (partilhadas por todas as instâncias):
 * - por IP: 100 falhas → esse IP deixa de poder tentar (força bruta a partir de um sítio);
 * - por email + IP: 5 falhas → só esse par fica bloqueado (o atacante, não a vítima noutro sítio);
 * - por email (todos os IPs): 20 falhas → abuso distribuído; bloqueia as tentativas sem marca de dispositivo conhecido
 *   (o browser onde a pessoa já entrou continua a poder entrar).
 * Cada falha do mesmo par espera mais antes de responder (200 ms, 400 ms… até 2 s). Uma entrada certa não conta e repõe o
 * contador do par. As respostas são sempre as mesmas para conta inexistente e palavra-passe errada.
 */
export const LOGIN_POLICY = {
  windowSeconds: 900,
  ipFailures: 100,
  pairFailures: 5,
  emailFailures: 20,
  delayBaseMs: 200,
  delayMaxMs: 2000,
} as const

export const loginDelayMs = (pairFailures: number) =>
  pairFailures < 2
    ? 0
    : Math.min(LOGIN_POLICY.delayBaseMs * 2 ** (pairFailures - 2), LOGIN_POLICY.delayMaxMs)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Entrada e saída de sessão. Mensagens genéricas: nunca dizem se o email existe. */
export class AuthService {
  constructor(
    private readonly users = new UserRepository(),
    private readonly sessions = new SessionRepository()
  ) {}

  async login(
    input: { email: unknown; password: unknown },
    meta: { ip: string | null; userAgent: string | null; deviceToken?: string | null }
  ): Promise<LoginResult> {
    const email = normalizeEmail(input.email)
    const password = typeof input.password === 'string' ? input.password : ''
    const emailId = hmac('email', email ?? '-')
    const keys = {
      ip: `login:fail:ip:${hmac('ip', meta.ip ?? '-')}`,
      pair: `login:fail:pair:${hmac('pair', `${emailId}:${meta.ip ?? '-'}`)}`,
      email: `login:fail:email:${emailId}`,
    }
    const P = LOGIN_POLICY
    const known = isDeviceTokenFor(meta.deviceToken, email)
    const counts = await peekRateLimits(Object.values(keys))
    const over = (key: string, limit: number) => {
      const c = counts.get(key)
      return c && c.hits >= limit ? c.retryAfterSeconds : null
    }
    const retryAfter =
      over(keys.ip, P.ipFailures) ??
      over(keys.pair, P.pairFailures) ??
      (known ? null : over(keys.email, P.emailFailures))
    if (retryAfter !== null) throw ApiError.tooManyRequests(retryAfter)

    const found = email ? await this.users.credentials(email) : null
    dummyHash ??= await hash.make('palavra-passe-ficticia-para-tempo-constante')
    const valid = await hash.verify(found?.passwordHash ?? dummyHash, password)
    if (!found || !found.passwordHash || !valid || found.user.status !== 'ACTIVE') {
      // Só as falhas contam (incrementos atómicos, seguros entre instâncias e pedidos simultâneos).
      const hits = {
        ip: (await hitRateLimit(keys.ip, P.ipFailures, P.windowSeconds)).hits,
        pair: (await hitRateLimit(keys.pair, P.pairFailures, P.windowSeconds)).hits,
        email: (await hitRateLimit(keys.email, P.emailFailures, P.windowSeconds)).hits,
      }
      for (const [scope, limit] of [
        ['ip', P.ipFailures],
        ['pair', P.pairFailures],
        ['email', P.emailFailures],
      ] as const)
        if (hits[scope] === limit)
          // Sem email, IP, palavra-passe nem token: só o âmbito e um prefixo da chave derivada.
          logger.warn(
            { event: 'login.limit_reached', scope, key: keys[scope].slice(-12) },
            'Limite de tentativas de entrada atingido'
          )
      await sleep(loginDelayMs(hits.pair))
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email ou palavra-passe incorrectos.')
    }
    await resetRateLimit(keys.pair)
    await this.users.touchLogin(found.user.id)
    const sessionToken = await this.sessions.create(found.user.id, meta)
    return { user: found.user, sessionToken, deviceToken: deviceTokenFor(email!) }
  }

  logout(sessionToken: string) {
    return this.sessions.revoke(sessionToken)
  }

  /** Utilizador da sessão, se a sessão é válida e a conta está activa. */
  async resolve(sessionToken: string): Promise<{ user: User; sessionId: string } | null> {
    const session = await this.sessions.resolve(sessionToken)
    if (!session) return null
    const user = await this.users.find(session.userId)
    if (!user || user.status !== 'ACTIVE') return null
    return { user, sessionId: session.id }
  }
}
