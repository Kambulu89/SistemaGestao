import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { cleanDatabase, createUser, PASSWORD } from '#tests/support/fixtures'

/*
 * Limitador de entradas (D-079): conta só falhas, por IP, por email+IP e por email; atrasos progressivos; um terceiro
 * não consegue bloquear a entrada de outra pessoa; entradas certas e simultâneas não se bloqueiam entre si.
 * O IP vem de X-Forwarded-For porque o teste fala com o servidor a partir da própria máquina (proxy de confiança).
 */
const owner = () => db.connection('owner')
const login = (client: any, email: string, password: string, ip: string, cookie?: string) => {
  const r = client.post('/api/v1/auth/login').header('x-forwarded-for', ip)
  return (cookie ? r.header('cookie', cookie) : r).json({ email, password })
}
const deviceCookieOf = (r: any) =>
  ([] as string[])
    .concat(r.headers()['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .find((c) => /sg_device=/.test(c))

test.group('segurança | limitador de entradas (D-079)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('terceiro com 10 IPs não bloqueia a entrada da vítima (com a palavra-passe certa, noutro IP)', async ({
    client,
  }) => {
    const victim = await createUser()
    for (let i = 1; i <= 10; i++)
      (await login(client, victim.email, 'errada-errada', `203.0.113.${i}`)).assertStatus(401)
    ;(await login(client, victim.email, PASSWORD, '198.51.100.7')).assertStatus(200)
  })

  test('entradas certas e simultâneas da mesma conta não recebem 429', async ({
    client,
    assert,
  }) => {
    const u = await createUser()
    const rs = await Promise.all(
      Array.from({ length: 25 }, (_, i) => login(client, u.email, PASSWORD, `198.51.100.${i + 1}`))
    )
    assert.deepEqual(
      rs.map((r: any) => r.status()),
      rs.map(() => 200)
    )
  })

  test('falhas repetidas do mesmo IP: o par email+IP fica bloqueado; a vítima noutro IP continua a entrar', async ({
    client,
    assert,
  }) => {
    const u = await createUser()
    const statuses: number[] = []
    for (let i = 0; i < 7; i++)
      statuses.push((await login(client, u.email, 'errada', '203.0.113.50')).status())
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429])
    const blocked = await login(client, u.email, PASSWORD, '203.0.113.50')
    blocked.assertStatus(429)
    assert.isAbove(Number(blocked.header('retry-after')), 0)
    ;(await login(client, u.email, PASSWORD, '198.51.100.9')).assertStatus(200)
  })

  test('ataque distribuído (20 IPs): sem dispositivo conhecido bloqueia; com dispositivo conhecido entra', async ({
    client,
  }) => {
    const u = await createUser()
    // A vítima já entrou neste browser antes: recebe o cookie de dispositivo conhecido.
    const first = await login(client, u.email, PASSWORD, '198.51.100.20')
    first.assertStatus(200)
    const device = deviceCookieOf(first)!
    for (let i = 1; i <= 20; i++)
      (await login(client, u.email, 'errada', `203.0.113.${100 + i}`)).assertStatus(401)
    // Um IP novo sem o cookie: bloqueado (abuso distribuído contra a conta).
    ;(await login(client, u.email, PASSWORD, '198.51.100.21')).assertStatus(429)
    // A vítima no seu browser (dispositivo conhecido) entra.
    ;(await login(client, u.email, PASSWORD, '198.51.100.22', device)).assertStatus(200)
  })

  test('o cookie de dispositivo de outra conta não serve', async ({ client }) => {
    const a = await createUser()
    const b = await createUser()
    const deviceA = deviceCookieOf(await login(client, a.email, PASSWORD, '198.51.100.30'))!
    for (let i = 1; i <= 20; i++)
      (await login(client, b.email, 'errada', `203.0.113.${150 + i}`)).assertStatus(401)
    ;(await login(client, b.email, PASSWORD, '198.51.100.31', deviceA)).assertStatus(429)
  })

  test('conta inexistente: mesmas respostas que a palavra-passe errada, também quando bloqueia', async ({
    client,
    assert,
  }) => {
    const u = await createUser()
    const seq = async (email: string, ip: string) => {
      const out: string[] = []
      for (let i = 0; i < 6; i++) {
        const r = await login(client, email, 'errada', ip)
        out.push(`${r.status()} ${r.body().error.code} ${r.body().error.message}`)
      }
      return out
    }
    assert.deepEqual(
      await seq(u.email, '203.0.113.200'),
      await seq('nao-existe@teste.invalid', '203.0.113.201')
    )
  })

  test('a janela expira: o par volta a poder tentar', async ({ client }) => {
    const u = await createUser()
    for (let i = 0; i < 5; i++) await login(client, u.email, 'errada', '203.0.113.60')
    ;(await login(client, u.email, PASSWORD, '203.0.113.60')).assertStatus(429)
    await owner().rawQuery(
      `update rate_limit_counters set window_ends_at = now() - interval '1 second'`
    )
    ;(await login(client, u.email, PASSWORD, '203.0.113.60')).assertStatus(200)
  })

  test('atraso progressivo nas falhas do mesmo par (a primeira não espera)', async ({
    client,
    assert,
  }) => {
    const u = await createUser()
    const ms: number[] = []
    for (let i = 0; i < 4; i++) {
      const t0 = Date.now()
      await login(client, u.email, 'errada', '203.0.113.70')
      ms.push(Date.now() - t0)
    }
    // 1.ª sem atraso; 4.ª com pelo menos 800 ms de atraso deliberado.
    assert.isBelow(ms[0], 700)
    assert.isAtLeast(ms[3], 800)
    assert.isAbove(ms[3], ms[1])
  })

  test('nada de dados sensíveis nos contadores (só chaves derivadas)', async ({
    client,
    assert,
  }) => {
    const u = await createUser()
    await login(client, u.email, 'palavra-errada-unica', '203.0.113.80')
    const rows = (await owner().rawQuery(`select key from rate_limit_counters`)).rows as any[]
    const all = JSON.stringify(rows)
    for (const leak of [u.email, 'palavra-errada-unica', '203.0.113.80'])
      assert.notInclude(all, leak)
  })
})
