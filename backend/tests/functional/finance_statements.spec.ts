import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  as,
  cleanDatabase,
  createRole,
  memberWithRoles,
  signIn,
  tenantWithAdmin,
  type Session,
} from '#tests/support/fixtures'

const F = '/api/v1/finance'
const ST = '/api/v1/finance/statements'
const owner = () => db.connection('owner')
const ok = (r: any, status = 201) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const code = (r: any) => r.body().error?.code
const codes = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.code)
const paths = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.path)

/** Ficheiro SG-EXTRACTO-1. */
const file = (meta: Record<string, string>, lines: string[]) =>
  [
    '#formato;SG-EXTRACTO-1',
    ...Object.entries({ moeda: 'AOA', ...meta }).map(([k, v]) => `#${k};${v}`),
    'data;descricao;referencia;contraparte;montante',
    ...lines,
  ].join('\n')
const NOV = file(
  {
    numero: '2025/11',
    de: '2025-11-01',
    ate: '2025-11-30',
    saldo_inicial: '1000',
    saldo_final: '1450.50',
    conta: '0000',
  },
  ['2025-11-03;Transferência recebida;REF-1;Cliente X;500.50', '2025-11-20;Comissão;REF-2;;-50']
)
const DEC = file(
  {
    numero: '2025/12',
    de: '2025-12-01',
    ate: '2025-12-31',
    saldo_inicial: '1450.50',
    saldo_final: '1250.50',
  },
  ['2025-12-05;Pagamento a fornecedor;REF-3;Fornecedor Y;-200']
)
const jan = (n: string) =>
  file(
    {
      numero: `2026/01-${n}`,
      de: '2026-01-01',
      ate: '2026-01-31',
      saldo_inicial: '1250.50',
      saldo_final: '1260.50',
    },
    [`2026-01-10;Juros ${n};REF-J${n};;10`]
  )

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

async function setup(client: any) {
  const { tenant, admin } = await tenantWithAdmin()
  const s = await signIn(client, admin.email, tenant.id)
  const api = as(client, s)
  const le = async (c: string, tax: string) =>
    ok(
      await api.post('/api/v1/organization/legal-entities', {
        code: c,
        legalName: `Entidade ${c}, Lda.`,
        taxId: tax,
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
  const leA = await le('LEA', '5000000931')
  const leB = await le('LEB', '5000000932')
  const bank = async (leId: string, iban: string) =>
    (
      await owner().rawQuery(
        `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, iban, currency, is_default, status)
         values (?, ?, 'Titular', 'Banco de teste', ?, 'AOA', true, 'ACTIVE') returning id`,
        [tenant.id, leId, iban]
      )
    ).rows[0]
  const account = async (leId: string, c: string, bankId?: string) =>
    ok(
      await api.post(`${F}/accounts`, {
        legalEntityId: leId,
        kind: bankId ? 'BANK' : 'CASH',
        code: c,
        name: c,
        currency: 'AOA',
        ...(bankId ? { bankAccountId: bankId } : {}),
      })
    )
  const bk = await account(leA.id, 'BCO', (await bank(leA.id, 'AO06000000000000000000000')).id)
  const bkB = await account(leB.id, 'BCOB', (await bank(leB.id, 'AO06000000000000000009999')).id)
  const cx = await account(leA.id, 'CX')
  const importer = await member(client, s, 'importa_ext', ['finance.statements.import'])
  const reader = await member(client, s, 'le_ext', ['finance.statements.read'])
  return { tenant, s, api, leA, leB, bk, bkB, cx, importer, reader }
}

let seq = 0
const key = () => `ext-${Date.now()}-${++seq}`

test.group('Finanças | extractos bancários (11.5)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('importar conferido e contínuo, sem duplicar; ficheiro e linhas; anular o último; fixo na base', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const imp = (content: string, extra: Record<string, unknown> = {}) =>
      o.importer.post(ST, {
        requestKey: key(),
        accountId: o.bk.id,
        fileName: 'nov.csv',
        content,
        ...extra,
      })
    // Opções: só contas bancárias onde importa.
    const opts = ok(await o.importer.get(`${ST}/options`), 200)
    assert.equal(opts.format, 'SG-EXTRACTO-1')
    assert.sameMembers(
      opts.accounts.map((a: any) => a.code),
      ['BCO', 'BCOB']
    )
    // Pré-visualizar não grava; mostra todos os problemas.
    let pv = ok(await o.importer.post(`${ST}/preview`, { accountId: o.bk.id, content: NOV }), 200)
    assert.deepInclude(pv, {
      linesCount: 2,
      totalCredits: '500.50',
      totalDebits: '50.00',
      closingBalance: '1450.50',
    })
    assert.deepEqual(pv.issues, [])
    pv = ok(
      await o.importer.post(`${ST}/preview`, {
        accountId: o.bk.id,
        content: NOV.replace('1450.50', '1450'),
      }),
      200
    )
    assert.deepEqual(
      pv.issues.map((i: any) => i.code),
      ['UNBALANCED']
    )
    assert.lengthOf(ok(await o.reader.get(ST), 200), 0)
    // Validações, conta e permissões.
    assert.include(
      paths(await o.importer.post(ST, { requestKey: key(), accountId: o.bk.id, content: ' ' })),
      'content'
    )
    assert.equal(code(await imp(NOV, { accountId: o.cx.id })), 'ACCOUNT_KIND')
    assert.include(codes(await imp(NOV.replace('#moeda;AOA', '#moeda;USD'))), 'CURRENCY_MISMATCH')
    assert.include(codes(await imp(NOV.replace('#conta;0000', '#conta;1234'))), 'ACCOUNT_MISMATCH')
    assert.include(
      codes(await imp(NOV.replace('#ate;2025-11-30', '#ate;2099-11-30'))),
      'FUTURE_PERIOD'
    )
    assert.include(codes(await imp(NOV.replace('500.50', '500'))), 'UNBALANCED')
    assert.equal(
      (await o.reader.post(ST, { requestKey: key(), accountId: o.bk.id, content: NOV })).status(),
      403
    )

    // Importar; a mesma chave devolve o mesmo; a mesma chave com outro ficheiro é recusada.
    const k = key()
    const nov = ok(await imp(NOV, { requestKey: k }))
    assert.deepInclude(nov, {
      status: 'IMPORTED',
      number: '2025/11',
      periodFrom: '2025-11-01',
      periodTo: '2025-11-30',
      openingBalance: '1000.00',
      closingBalance: '1450.50',
      linesCount: 2,
      format: 'SG-EXTRACTO-1',
      fileName: 'nov.csv',
    })
    assert.equal(ok(await imp(NOV, { requestKey: k })).id, nov.id)
    assert.equal(code(await imp(DEC, { requestKey: k })), 'IDEMPOTENCY_MISMATCH')
    // Sem duplicar: o mesmo ficheiro, o mesmo número, a mesma referência; continuidade dos saldos e dos períodos.
    assert.include(codes(await imp(NOV)), 'STATEMENT_DUPLICATE')
    assert.include(
      codes(await imp(DEC.replace('#de;2025-12-01', '#de;2025-11-30'))),
      'STATEMENT_OVERLAP'
    )
    assert.include(
      codes(
        await imp(
          DEC.replace('#saldo_inicial;1450.50', '#saldo_inicial;1400.50').replace(
            '1250.50',
            '1200.50'
          )
        )
      ),
      'STATEMENT_DISCONTINUITY'
    )
    assert.include(codes(await imp(DEC.replace('REF-3', 'REF-1'))), 'LINE_DUPLICATE')
    const dec = ok(await imp(DEC, { fileName: 'dez.csv' }))
    // Dois extractos da conta ao mesmo tempo: entra um; o outro já se sobrepõe.
    const race = await Promise.all([imp(jan('a')), imp(jan('b'))])
    assert.deepEqual(race.map((r) => r.status()).sort(), [201, 422])
    assert.include(codes(race.find((r) => r.status() === 422)!), 'STATEMENT_OVERLAP')
    const janSt = race.find((r) => r.status() === 201)!.body().data

    // Consultar: lista, linhas com pesquisa, ficheiro original; a tesouraria não mexe.
    assert.deepEqual(
      ok(await o.reader.get(`${ST}?accountId=${o.bk.id}`), 200).map((x: any) => x.number),
      [janSt.number, '2025/12', '2025/11']
    )
    const lines = ok(await o.reader.get(`${ST}/${nov.id}/lines`), 200)
    assert.deepEqual(
      lines.map((l: any) => [l.lineNo, l.direction, l.amount, l.bankReference]),
      [
        [1, 'CREDIT', '500.50', 'REF-1'],
        [2, 'DEBIT', '50.00', 'REF-2'],
      ]
    )
    assert.deepEqual(
      ok(await o.reader.get(`${ST}/${nov.id}/lines?q=cliente`), 200).map((l: any) => l.lineNo),
      [1]
    )
    const f = await o.reader.get(`${ST}/${nov.id}/file`)
    assert.equal(f.status(), 200)
    assert.equal(f.text(), NOV)
    assert.equal(ok(await o.api.get(`${F}/accounts/${o.bk.id}`), 200).balance, '0.00')
    const ev = (
      await owner().rawQuery(
        `select count(*)::int as n from audit_events where tenant_id = ? and action = 'finance_statement.imported'`,
        [o.tenant.id]
      )
    ).rows[0].n
    assert.equal(ev, 3)

    // Anular: só o último, com motivo, por quem importa; depois o mesmo ficheiro volta a poder entrar.
    assert.isFalse(ok(await o.importer.get(`${ST}/${dec.id}`), 200).can.cancel)
    assert.equal(
      code(
        await o.importer.post(`${ST}/${dec.id}/cancel`, {
          expectedVersion: dec.version,
          reason: 'Ficheiro errado',
        })
      ),
      'STATEMENT_NOT_LAST'
    )
    assert.equal(
      (
        await o.reader.post(`${ST}/${janSt.id}/cancel`, {
          expectedVersion: janSt.version,
          reason: 'Ficheiro errado',
        })
      ).status(),
      403
    )
    assert.include(
      paths(await o.importer.post(`${ST}/${janSt.id}/cancel`, { expectedVersion: janSt.version })),
      'reason'
    )
    const cancelled = ok(
      await o.importer.post(`${ST}/${janSt.id}/cancel`, {
        expectedVersion: janSt.version,
        reason: 'Ficheiro errado',
      }),
      200
    )
    assert.deepInclude(cancelled, { status: 'CANCELLED', cancelReason: 'Ficheiro errado' })
    assert.isTrue(ok(await o.importer.get(`${ST}/${dec.id}`), 200).can.cancel)
    const again = ok(await imp(janSt.number.endsWith('a') ? jan('a') : jan('b')))
    assert.equal(again.status, 'IMPORTED')

    // Fixo na base.
    for (const [sql, params] of [
      [`update finance_bank_statements set closing_balance = 1 where id = ?`, [nov.id]],
      [`update finance_bank_statements set status = 'IMPORTED' where id = ?`, [cancelled.id]],
      [`delete from finance_bank_statements where id = ?`, [nov.id]],
      [`update finance_bank_statement_lines set amount = 1 where statement_id = ?`, [nov.id]],
      [`delete from finance_bank_statement_lines where statement_id = ?`, [nov.id]],
      [
        `insert into finance_bank_statements (tenant_id, legal_entity_id, financial_account_id, currency, period_from, period_to,
           opening_balance, closing_balance, total_credits, total_debits, lines_count, format, file_name, file_sha256, content, request_key)
         values (?, ?, ?, 'AOA', '2030-01-01', '2030-01-31', 0, 5, 1, 0, 0, 'SG-EXTRACTO-1', 'x', repeat('a', 64), 'x', 'desequilibrado-1')`,
        [o.tenant.id, o.leA.id, o.bk.id],
      ],
    ] as [string, unknown[]][]) {
      let refused = false
      try {
        await owner().rawQuery(sql, params as never[])
      } catch {
        refused = true
      }
      assert.isTrue(refused, sql)
    }
  })

  test('âmbito por entidade e outra empresa', async ({ client, assert }) => {
    const o = await setup(client)
    const nov = ok(
      await o.importer.post(ST, { requestKey: key(), accountId: o.bk.id, content: NOV })
    )
    const m = await memberWithRoles(client, o.s, [])
    const role = await createRole(client, o.s, 'ext_b', ['finance.statements.import'])
    ok(
      await o.api.post(`/api/v1/members/${m.memberId}/roles`, {
        roleId: role.id,
        scopeType: 'LEGAL_ENTITY',
        scopeId: o.leB.id,
      }),
      200
    )
    const onlyB = as(client, m.session)
    assert.lengthOf(ok(await onlyB.get(ST), 200), 0)
    assert.deepEqual(
      ok(await onlyB.get(`${ST}/options`), 200).accounts.map((a: any) => a.code),
      ['BCOB']
    )
    for (const r of [
      await onlyB.get(`${ST}/${nov.id}`),
      await onlyB.get(`${ST}/${nov.id}/lines`),
      await onlyB.get(`${ST}/${nov.id}/file`),
      await onlyB.post(`${ST}/${nov.id}/cancel`, {
        expectedVersion: nov.version,
        reason: 'Não é meu',
      }),
      await onlyB.post(ST, { requestKey: key(), accountId: o.bk.id, content: DEC }),
      await onlyB.post(`${ST}/preview`, { accountId: o.bk.id, content: DEC }),
    ])
      assert.equal(r.status(), 404)
    // Na sua entidade importa (outra conta, outra cadeia de saldos).
    ok(
      await onlyB.post(ST, {
        requestKey: key(),
        accountId: o.bkB.id,
        content: NOV.replace('#conta;0000', '#conta;9999'),
      })
    )
    const nobody = await member(client, o.s, 'sem_ext', ['sales.customers.read'])
    assert.equal((await nobody.get(ST)).status(), 403)
    assert.equal((await nobody.get(`${ST}/options`)).status(), 403)
    const other = await tenantWithAdmin()
    const B = as(client, await signIn(client, other.admin.email, other.tenant.id))
    assert.equal((await B.get(`${ST}/${nov.id}`)).status(), 404)
    assert.lengthOf(ok(await B.get(ST), 200), 0)
  })
})
