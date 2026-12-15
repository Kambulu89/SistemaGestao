import { test } from '@japa/runner'
import proxyaddr from 'proxy-addr'
import { trustedProxies } from '#config/app'
import { LOGIN_POLICY, loginDelayMs } from '#modules/identity/application/auth_service'

/** Pedido mínimo como o que o servidor HTTP recebe (socket + cabeçalhos). */
const req = (socket: string, xff?: string) =>
  ({
    socket: { remoteAddress: socket },
    connection: { remoteAddress: socket },
    headers: xff ? { 'x-forwarded-for': xff } : {},
  }) as any
const clientIp = (proxies: string | undefined, socket: string, xff?: string) =>
  proxyaddr(req(socket, xff), proxyaddr.compile(trustedProxies(proxies)))

test.group('segurança | política de entradas e IP do cliente (D-079)', () => {
  test('atraso progressivo por falha do mesmo par, com tecto', ({ assert }) => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 10].map(loginDelayMs), [0, 200, 400, 800, 1600, 2000, 2000])
    assert.isBelow(LOGIN_POLICY.pairFailures, LOGIN_POLICY.emailFailures)
  })

  test('sem proxy de confiança: o X-Forwarded-For enviado pelo cliente é ignorado', ({
    assert,
  }) => {
    // Cliente na Internet a falar directamente com o servidor e a inventar o IP.
    assert.equal(clientIp(undefined, '203.0.113.9', '1.2.3.4'), '203.0.113.9')
    // Proxy noutra máquina não configurado: todos os clientes parecem vir do IP do proxy (configurar TRUSTED_PROXIES).
    assert.equal(clientIp(undefined, '10.0.0.5', '203.0.113.9'), '10.0.0.5')
  })

  test('proxy de confiança (sub-rede interna): usa o cliente que o proxy acrescentou, não o que o cliente inventou', ({
    assert,
  }) => {
    // O proxy (10.0.0.5) acrescenta o IP real ao que o cliente enviou: "inventado, real".
    assert.equal(clientIp('10.0.0.0/8', '10.0.0.5', '1.2.3.4, 203.0.113.9'), '203.0.113.9')
    // Proxy local (loopback, o predefinido).
    assert.equal(clientIp(undefined, '127.0.0.1', '203.0.113.9'), '203.0.113.9')
    // Um endereço fora da lista que envie o cabeçalho não é tratado como proxy.
    assert.equal(clientIp('10.0.0.0/8', '192.168.1.20', '1.2.3.4'), '192.168.1.20')
  })
})
