import type { HttpContext } from '@adonisjs/core/http'

/** Resposta de sucesso uniforme: `{ data, meta: { requestId, ...extra } }`. */
export function ok<T>(ctx: HttpContext, data: T, meta: Record<string, unknown> = {}) {
  return { data, meta: { requestId: ctx.request.id(), ...meta } }
}

export function created<T>(ctx: HttpContext, data: T, location?: string) {
  ctx.response.status(201)
  if (location) ctx.response.header('location', location)
  return ok(ctx, data)
}

/** Codificação RFC 5987 (também `'`, `(`, `)` e `*`, que `encodeURIComponent` deixa passar). */
const rfc5987 = (v: string) =>
  encodeURIComponent(v).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** Ficheiro privado para descarregar (PDF, CSV, Excel): nome higienizado, sem cache nem detecção de tipo. */
export function sendFile(
  ctx: HttpContext,
  file: { buffer: Buffer; fileName: string; contentType: string }
) {
  ctx.response.header('content-type', file.contentType)
  ctx.response.header('content-length', String(file.buffer.length))
  // Nome ASCII para clientes antigos e o nome exacto em UTF-8 (RFC 6266), que é o que a aplicação lê.
  ctx.response.header(
    'content-disposition',
    `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${rfc5987(file.fileName)}`
  )
  ctx.response.header('x-content-type-options', 'nosniff')
  ctx.response.header('cache-control', 'private, no-store')
  return ctx.response.send(file.buffer)
}
