import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import env from '#start/env'

const key = () => env.get('APP_KEY').release()

/** HMAC com a APP_KEY: token CSRF derivado da sessão e chaves de rate limit sem dados pessoais em claro. */
export const hmac = (purpose: string, value: string) =>
  createHmac('sha256', key()).update(`${purpose}:${value}`).digest('hex')

export const csrfTokenFor = (sessionToken: string) => hmac('csrf', sessionToken)

export function safeEqual(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Marca de "dispositivo conhecido" (D-079): emitida a cada entrada certa e ligada ao email; deixa esse browser entrar
 * mesmo durante um ataque distribuído contra a conta (o limite por email não se lhe aplica; os limites por IP e por
 * email+IP sim). Sem estado no servidor: aleatório + HMAC com a APP_KEY, válido em todas as instâncias.
 */
export function deviceTokenFor(email: string) {
  const nonce = randomBytes(16).toString('base64url')
  return `${nonce}.${hmac('device', `${email}:${nonce}`)}`
}

export function isDeviceTokenFor(token: string | null | undefined, email: string | null) {
  if (!token || !email) return false
  const [nonce, sig] = token.split('.')
  if (!nonce || !sig) return false
  return safeEqual(sig, hmac('device', `${email}:${nonce}`))
}
