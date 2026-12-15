/**
 * Tipos mínimos de `proxy-addr`, a biblioteca que o servidor HTTP do AdonisJS usa para `request.ip()` (dependência dele,
 * fixada pelo lockfile). Só para os testes do IP do cliente; não se acrescentam dependências.
 */
declare module 'proxy-addr' {
  import type { IncomingMessage } from 'node:http'
  type Trust = (addr: string, i: number) => boolean
  function proxyaddr(req: IncomingMessage, trust: Trust | string | string[]): string
  namespace proxyaddr {
    function compile(val: string | string[]): Trust
  }
  export default proxyaddr
}
