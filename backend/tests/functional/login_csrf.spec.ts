import { test } from '@japa/runner'
import { cleanDatabase, createUser, PASSWORD } from '#tests/support/fixtures'

/*
 * CSRF de login: um formulário HTML noutro site (application/x-www-form-urlencoded ou text/plain) não passa pelo
 * preflight do CORS. Se o login o aceitasse, outro site podia pôr o browser da vítima a trabalhar na conta do atacante.
 * As rotas públicas que alteram estado só aceitam JSON (que um site alheio só envia depois de um preflight recusado).
 */
const PUBLIC = [
  '/api/v1/auth/login',
  '/api/v1/auth/password/forgot',
  '/api/v1/auth/password/reset',
  '/api/v1/auth/invitations/accept',
]

test.group('segurança | rotas públicas só aceitam JSON', (group) => {
  group.each.setup(() => cleanDatabase())

  test('formulário de outro site (urlencoded, multipart) é recusado sem criar sessão', async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const body = { email: user.email, password: PASSWORD }
    for (const url of PUBLIC) {
      const attempts: [string, any][] = [
        ['urlencoded', client.post(url).header('origin', 'https://evil.example').form(body)],
        ['multipart', client.post(url).header('origin', 'https://evil.example').fields(body)],
      ]
      for (const [type, req] of attempts) {
        const r = await req
        // 415 (só JSON) ou 400 (corpo recusado antes): nunca aceite.
        assert.include([400, 415], r.status(), `${url} ${type}`)
        assert.isUndefined(r.headers()['set-cookie'], `${url} ${type} não define cookies`)
      }
    }
  })

  test('em JSON (o que a aplicação envia) o login continua a funcionar', async ({
    client,
    assert,
  }) => {
    const user = await createUser()
    const r = await client
      .post('/api/v1/auth/login')
      .json({ email: user.email, password: PASSWORD })
    assert.equal(r.status(), 200)
    assert.isTrue(
      ([] as string[]).concat(r.headers()['set-cookie']).some((c) => c.includes('session'))
    )
  })
})
