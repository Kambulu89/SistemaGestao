import { test } from '@japa/runner'
import { trustedProxies } from '#config/app'

test.group('configuração | proxies de confiança', () => {
  test('por omissão só a própria máquina; listas de endereços e sub-redes passam', ({ assert }) => {
    assert.equal(trustedProxies(undefined), 'loopback')
    assert.equal(trustedProxies('  '), 'loopback')
    assert.equal(trustedProxies('loopback, 10.0.0.0/8'), 'loopback, 10.0.0.0/8')
  })

  test('recusa confiar em todos (qualquer cliente escolheria o próprio IP)', ({ assert }) => {
    for (const v of ['true', '*', '0.0.0.0/0', '::/0', 'loopback, 0.0.0.0/0'])
      assert.throws(() => trustedProxies(v), /todos os endereços/)
  })
})
