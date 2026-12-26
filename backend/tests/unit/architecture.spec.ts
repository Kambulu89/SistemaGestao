import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from '@japa/runner'

const root = join(import.meta.dirname, '..', '..')
const modulesDir = join(root, 'app', 'modules')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
  })
}

test.group('arquitectura | fronteiras dos módulos', () => {
  test('um módulo só importa outro pela sua API pública (index.ts)', ({ assert }) => {
    const violations: string[] = []
    for (const file of files(modulesDir)) {
      const own = relative(modulesDir, file).split('/')[0]
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/from '#modules\/([a-z_]+)\/([^']+)'/g)) {
        const [, target, rest] = match
        if (target !== own && rest !== 'index')
          violations.push(`${relative(root, file)} → ${match[0]}`)
      }
    }
    assert.deepEqual(violations, [])
  })

  test('as Compras não importam as Finanças (o orçamento chega pela porta #shared/budget_gate)', ({
    assert,
  }) => {
    const offenders = files(join(modulesDir, 'procurement')).filter((f) =>
      readFileSync(f, 'utf8').includes("'#modules/finance/")
    )
    assert.deepEqual(offenders, [])
    const usesGate = files(join(modulesDir, 'procurement')).some((f) =>
      readFileSync(f, 'utf8').includes("from '#shared/budget_gate'")
    )
    assert.isTrue(usesGate)
  })

  test('o código partilhado (app/shared) não depende de módulos', ({ assert }) => {
    const offenders = files(join(root, 'app', 'shared')).filter((f) =>
      readFileSync(f, 'utf8').includes("'#modules/")
    )
    assert.deepEqual(offenders, [])
  })
})

/*
 * Tabelas com `tenant_id` mas sem RLS (plano de controlo; decisão D-078). A RLS não as protege, por isso só os ficheiros
 * auditados as podem ler ou escrever: aí o tenant vem sempre do servidor (contexto resolvido, membership lida sob RLS
 * ou rotas /platform só para administradores da plataforma), nunca do pedido de um utilizador de empresa.
 */
const UNPROTECTED_TENANT_TABLES: Record<string, string[]> = {
  one_time_tokens: [
    'app/modules/identity/infrastructure/token_repository.ts',
    'app/modules/identity/application/account_service.ts',
  ],
  subscriptions: ['app/modules/subscription/infrastructure/subscription_repository.ts'],
  subscription_events: ['app/modules/subscription/infrastructure/subscription_repository.ts'],
  tenant_entitlement_overrides: [
    'app/modules/subscription/infrastructure/subscription_repository.ts',
  ],
}

test.group('arquitectura | tabelas de tenant sem RLS', () => {
  test('só os ficheiros auditados lêem ou escrevem as tabelas de tenant sem RLS', ({ assert }) => {
    const violations: string[] = []
    for (const file of files(join(root, 'app'))) {
      const rel = relative(root, file)
      if (rel === 'app/modules/tenancy/domain/platform_tables.ts') continue
      const source = readFileSync(file, 'utf8')
      for (const [table, allowed] of Object.entries(UNPROTECTED_TENANT_TABLES))
        if (
          new RegExp(`\\b(from|join|into|update|table)\\s+${table}\\b`, 'i').test(source) &&
          !allowed.includes(rel)
        )
          violations.push(`${rel} → ${table}`)
    }
    assert.deepEqual(violations, [])
  })
})
