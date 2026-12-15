import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  cleanDatabase,
  memberWithRoles,
  createRole,
  as,
  type Session,
} from '#tests/support/fixtures'
import { ledger, ok } from '#tests/support/accounting'
import { LEAKS, withFailingInsert } from '#tests/support/failing'

/*
 * Erros técnicos inesperados (base de dados, programação, adaptadores) nunca chegam a quem usa a aplicação: nem na
 * resposta nem gravados como motivo de falha que um ecrã mostra. Reproduzidos com um gatilho que falha com texto interno
 * (SQL, nomes de tabelas) no meio da contabilização. As recusas esperadas mantêm a mensagem de negócio.
 */
const F = '/api/v1/finance'
const owner = () => db.connection('owner')

async function member(client: any, admin: Session, roleCode: string, permissions: string[]) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  ok(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      scopeType: 'TENANT',
    }),
    200
  )
  return as(client, m.session)
}

test.group('erros técnicos | nunca expostos a quem usa a aplicação', (group) => {
  group.each.setup(() => cleanDatabase())

  test('tesouraria: recusa de negócio legível; erro técnico só no log, com mensagem segura', async ({
    client,
    assert,
  }) => {
    const L = await ledger(client)
    const approver = await member(client, L.s, 'aprova_tes', ['finance.treasury.confirm'])
    const bank = async (iban: string) =>
      (
        await owner().rawQuery(
          `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, iban, currency, status)
           values (?, ?, 'Entidade', 'Banco', ?, 'AOA', 'ACTIVE') returning id`,
          [L.s.tenantId, L.le.id, iban]
        )
      ).rows[0].id
    const opening = async (code: string, iban: string) => {
      const account = ok(
        await L.api.post(`${F}/accounts`, {
          legalEntityId: L.le.id,
          kind: 'BANK',
          code,
          name: code,
          bankAccountId: await bank(iban),
          openingBalance: '100',
          openingDate: '2026-06-01',
        })
      )
      return ok(await L.api.get(`${F}/transactions?accountId=${account.id}`), 200)[0]
    }
    const confirm = (tx: any) =>
      approver.post(`${F}/transactions/${tx.id}/confirm`, { expectedVersion: tx.version })
    const eventOf = async (tx: any) =>
      ok(await L.api.get(`${F}/transactions/${tx.id}`), 200).accounting[0]

    // Recusa esperada (sem regra): mensagem de negócio específica, como antes.
    const t1 = await opening('BCO1', 'AO06000000000000000012345')
    ok(await confirm(t1), 200)
    assert.deepInclude(await eventOf(t1), {
      status: 'FAILED',
      error: 'Não há regra activa para FINANCE/OPENING_BALANCE nesta entidade em 2026-06-01.',
    })

    // Erro técnico inesperado ao gravar o evento de contabilização.
    ok(
      await L.api.post('/api/v1/accounting/posting-rules', {
        legalEntityId: L.le.id,
        code: 'FIN_OPEN',
        name: 'Saldo inicial',
        source: 'FINANCE',
        event: 'OPENING_BALANCE',
        journalId: L.journal.id,
        autoPost: true,
        validFrom: '2026-01-01',
        lines: [
          { side: 'DEBIT', accountId: L.cash.id, amountKey: 'amount' },
          { side: 'CREDIT', accountId: L.sales.id, amountKey: 'amount' },
        ],
      })
    )
    const t2 = await opening('BCO2', 'AO06000000000000000067890')
    const confirmed: any = await withFailingInsert('posting_events', () => confirm(t2))
    assert.equal(confirmed.status(), 200, 'o movimento confirma-se; o evento falhado não bloqueia')
    const ev = await eventOf(t2)
    const stored = (
      await owner().rawQuery(`select status, error from finance_accounting_events where id = ?`, [
        ev.id,
      ])
    ).rows[0] as any
    assert.equal(stored.status, 'FAILED')
    for (const text of [stored.error, JSON.stringify(ev), JSON.stringify(confirmed.body())])
      for (const leak of [...LEAKS, 'posting_events']) assert.notInclude(text, leak)
    assert.match(
      stored.error,
      /^Erro técnico inesperado; ficou registado para análise \(referência [0-9a-f-]{36}\)/
    )
    assert.equal(ev.error, stored.error)
    // Resolvida a causa, repetir contabiliza (o erro não deixa o evento preso).
    const retried = ok(
      await L.api.post(`${F}/events/${ev.id}/retry`, { expectedVersion: ev.version }),
      200
    )
    assert.deepInclude(retried, { status: 'POSTED', error: null })
  })
})
