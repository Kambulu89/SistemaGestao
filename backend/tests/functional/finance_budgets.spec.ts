import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { randomUUID } from 'node:crypto'
import {
  as,
  cleanDatabase,
  createRole,
  memberWithRoles,
  type Session,
} from '#tests/support/fixtures'
import { ledger } from '#tests/support/accounting'

const A = '/api/v1/accounting'
const ORG = '/api/v1/organization'
const B = '/api/v1/finance/budgets'
const V = '/api/v1/finance/budget-versions'
const owner = () => db.connection('owner')
const ok = (r: any, status = 201) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const code = (r: any) => r.body().error?.code
const codes = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.code)

async function member(
  client: any,
  admin: Session,
  roleCode: string,
  permissions: string[],
  scope: { scopeType: string; scopeId?: string } = { scopeType: 'TENANT' }
) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  ok(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      ...scope,
    }),
    200
  )
  return as(client, m.session)
}

/** Livro de teste (exercício 2026) + contas de gastos, centros de custo e as pessoas do ciclo. */
async function setup(client: any) {
  const L = await ledger(client)
  const { api } = L
  const account = async (c: string, level: string, parentId: string | null, extra = {}) =>
    ok(
      await api.post(`${A}/accounts`, {
        chartId: L.chart.id,
        code: c,
        name: `Conta ${c}`,
        level,
        nature: 'EXPENSE',
        parentId,
        ...extra,
      })
    )
  const c6 = await account('6', 'CLASS', null)
  const c62 = await account('62', 'ACCOUNT', c6.id)
  const supplies = await account('621', 'SUBACCOUNT', c62.id, { postable: true })
  const services = await account('622', 'SUBACCOUNT', c62.id, {
    postable: true,
    requiresCostCenter: true,
  })
  const cc1 = ok(
    await api.post(`${ORG}/cost-centers`, { code: 'CC1', name: 'Oficina', legalEntityId: L.le.id })
  )
  const cc2 = ok(
    await api.post(`${ORG}/cost-centers`, { code: 'CC2', name: 'Loja', legalEntityId: L.le.id })
  )
  const all = ['finance.budgets.read', 'finance.budgets.manage', 'finance.budgets.approve']
  const prep = await member(client, L.s, 'orc_prepara', ['finance.budgets.manage'])
  const boss = await member(client, L.s, 'orc_ambos', all.slice(1))
  const approver = await member(client, L.s, 'orc_aprova', ['finance.budgets.approve'])
  const reader = await member(client, L.s, 'orc_le', ['finance.budgets.read'])
  const opts = ok(await prep.get(`${B}/options?legalEntityId=${L.le.id}`), 200)[0]
  const year = opts.fiscalYears.find((y: any) => y.id === L.year.id)
  return {
    ...L,
    client,
    supplies,
    services,
    cc1,
    cc2,
    prep,
    boss,
    approver,
    reader,
    opts,
    periods: year.periods,
  }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const line = (
  accountId: string,
  costCenterId: string | null,
  periodId: string,
  amount: string
) => ({
  accountId,
  costCenterId,
  periodId,
  amount,
})

async function newBudget(o: Ctx, lines: any[]) {
  const b = ok(
    await o.prep.post(B, {
      legalEntityId: o.le.id,
      fiscalYearId: o.year.id,
      code: 'orc26',
      name: 'Orçamento 2026',
      control: 'BLOCK',
    })
  )
  const v1 = b.versions[0]
  const saved = ok(
    await o.prep.put(`${V}/${v1.id}/lines`, { expectedVersion: v1.version, lines }),
    200
  )
  return { b, v: saved }
}

/** Submete (quem a preparou), aprova e activa (outra pessoa). */
async function approveAndActivate(o: Ctx, v: any, submitter = o.prep, extra = {}) {
  const sub = ok(await submitter.post(`${V}/${v.id}/submit`, { expectedVersion: v.version }), 200)
  const app = ok(
    await o.approver.post(`${V}/${v.id}/approve`, { expectedVersion: sub.version }),
    200
  )
  return ok(
    await o.approver.post(`${V}/${v.id}/activate`, { expectedVersion: app.version, ...extra }),
    200
  )
}

async function postEntry(o: Ctx, lines: any[]) {
  const reviewer = await memberWithRoles(o.client, o.s, [
    (
      await createRole(o.client, o.s, `rev${Math.random().toString(36).slice(2, 8)}`, [
        'accounting.read',
        'accounting.approve',
        'accounting.post',
      ])
    ).id,
  ])
  const R = as(o.client, reviewer.session)
  const draft = ok(
    await o.api.post(`${A}/entries`, {
      legalEntityId: o.le.id,
      journalId: o.journal.id,
      entryDate: '2026-03-10',
      description: 'Despesa de teste',
      lines,
    })
  )
  const sub = ok(
    await o.api.post(`${A}/entries/${draft.id}/submit`, { expectedVersion: draft.version }),
    200
  )
  const app = ok(
    await R.post(`${A}/entries/${sub.id}/approve`, { expectedVersion: sub.version }),
    200
  )
  return ok(await R.post(`${A}/entries/${app.id}/post`, { expectedVersion: app.version }), 200)
}

/**
 * Linha do livro de compromissos das Compras (inserida directamente). `postedEntryId` liga o documento a um lançamento
 * contabilizado a sério (evento do motor → lançamento POSTED): só assim deixa de estar em trânsito (11.9b).
 */
async function commitment(
  o: Ctx,
  cc: string,
  kind: 'COMMITMENT' | 'ACTUAL',
  amount: string,
  postedEntryId: string | null = null
) {
  const sourceId = randomUUID()
  const sourceType = kind === 'COMMITMENT' ? 'ORDER' : 'INVOICE'
  await owner().rawQuery(
    `insert into procurement_commitments (tenant_id, legal_entity_id, cost_center_id, fiscal_year, document_date, kind,
        source_type, source_id, amount) values (?, ?, ?, 2026, '2026-03-10', ?, ?, ?, ?)`,
    [o.s.tenantId, o.le.id, cc, kind, sourceType, sourceId, amount]
  )
  if (kind === 'ACTUAL') {
    const pe = postedEntryId
      ? (
          await owner().rawQuery(
            `insert into posting_events (tenant_id, legal_entity_id, source, event, source_ref, idempotency_key,
                occurred_on, status, entry_id, payload)
             values (?, ?, 'PROCUREMENT', 'INVOICE', 'FT teste', ?, '2026-03-10', 'POSTED', ?, '{}'::jsonb) returning id`,
            [o.s.tenantId, o.le.id, `pe-${sourceId}`, postedEntryId]
          )
        ).rows[0].id
      : null
    await owner().rawQuery(
      `insert into procurement_accounting_events (tenant_id, legal_entity_id, document_type, document_id, event,
          source_ref, occurred_on, total, amounts, idempotency_key, status, posting_event_id)
       values (?, ?, 'INVOICE', ?, 'INVOICE', 'FT teste', '2026-03-10', ?, ?::jsonb, ?, ?, ?)`,
      [
        o.s.tenantId,
        o.le.id,
        sourceId,
        amount,
        JSON.stringify({
          services: amount,
          priceVarianceUp: '0',
          priceVarianceDown: '0',
          goodsReceived: '0',
        }),
        `invoice:${sourceId}`,
        pe ? 'POSTED' : 'FAILED',
        pe,
      ]
    )
  }
}

test.group('finanças | orçamentos (11.9a)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('as opções listam todas as entidades, mesmo acima de 50', async ({ client, assert }) => {
    const L = await ledger(client)
    await owner().rawQuery(
      `insert into legal_entities (tenant_id, code, legal_name, tax_id, country_code, functional_currency)
       select tenant_id, 'Z' || lpad(n::text, 3, '0'), 'Entidade ' || n, '600' || lpad(n::text, 7, '0'), country_code, functional_currency
         from legal_entities, generate_series(1, 55) n where id = ?`,
      [L.le.id]
    )
    const reader = await member(client, L.s, 'orc_le', ['finance.budgets.read'])

    const all = ok(await reader.get(`${B}/options`), 200)
    assert.lengthOf(all, 56)
    assert.equal(all[0].legalEntity.id, L.le.id)
    assert.equal(all[55].legalEntity.code, 'Z055')
  })

  test('estrutura: exercício da entidade, contas orçamentáveis, linhas validadas e únicas mesmo sem centro de custo', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    assert.lengthOf(o.periods, 12)
    const codesOf = o.opts.accounts.map((a: any) => a.code)
    assert.includeMembers(codesOf, ['621', '622', '71'])
    assert.notInclude(codesOf, '111') // activo: não orçamentável
    assert.notInclude(codesOf, '62') // não movimentável

    const b = ok(
      await o.prep.post(B, {
        legalEntityId: o.le.id,
        fiscalYearId: o.year.id,
        code: 'orc26',
        name: 'Orçamento 2026',
      })
    )
    assert.deepInclude(b, { code: 'ORC26', status: 'OPEN', activeVersionId: null })
    assert.lengthOf(b.versions, 1)
    assert.deepInclude(b.versions[0], {
      number: 1,
      status: 'DRAFT',
      control: 'BLOCK',
      currency: 'AOA',
    })
    const dup = await o.prep.post(B, {
      legalEntityId: o.le.id,
      fiscalYearId: o.year.id,
      code: 'OUTRO',
      name: 'Repetido',
    })
    dup.assertStatus(409)
    assert.equal(code(dup), 'BUDGET_EXISTS')

    const v1 = b.versions[0]
    const [p1, p2, p3] = o.periods.map((p: any) => p.id)
    const bad = await o.prep.put(`${V}/${v1.id}/lines`, {
      expectedVersion: v1.version,
      lines: [
        line(o.cash.id, null, p1, '10'),
        line(o.services.id, null, p1, '10'),
        line(o.supplies.id, o.cc1.id, randomUUID(), '10'),
        line(o.supplies.id, o.cc1.id, p2, '1.234'),
        line(o.supplies.id, null, p1, '5'),
        line(o.supplies.id, null, p1, '6'),
      ],
    })
    bad.assertStatus(422)
    assert.sameMembers(codes(bad), ['ACCOUNT', 'REQUIRED', 'PERIOD', 'AMOUNT', 'DUPLICATE'])

    const saved = ok(
      await o.prep.put(`${V}/${v1.id}/lines`, {
        expectedVersion: v1.version,
        control: 'WARN',
        lines: [
          line(o.supplies.id, o.cc1.id, p1, '1000'),
          line(o.supplies.id, o.cc1.id, p2, '1000,50'),
          line(o.supplies.id, null, p1, '500'),
          line(o.sales.id, null, p1, '9000'),
          line(o.supplies.id, o.cc2.id, p3, '0'),
        ],
      }),
      200
    )
    assert.deepInclude(saved, {
      lineCount: 4,
      expenseTotal: '2500.50',
      revenueTotal: '9000.00',
      control: 'WARN',
    })
    // A unicidade vale também com o centro de custo nulo (NULLS NOT DISTINCT).
    await assert.rejects(() =>
      owner().rawQuery(
        `insert into finance_budget_lines (tenant_id, version_id, account_id, cost_center_id, period_id, amount)
         values (?, ?, ?, null, ?, 1)`,
        [o.s.tenantId, v1.id, o.supplies.id, p1]
      )
    )
    ;(
      await o.reader.put(`${V}/${v1.id}/lines`, { expectedVersion: saved.version, lines: [] })
    ).assertStatus(403)
    const read = ok(await o.reader.get(`${V}/${v1.id}`), 200)
    assert.lengthOf(read.lines, 4)
    assert.isFalse(read.can.edit)
  })

  test('ciclo: submeter, aprovar por outra pessoa, activar; revisão com motivo; uma só activa e uma só em curso; fixas na base', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const [p1] = o.periods.map((p: any) => p.id)
    const { b, v } = await newBudget(o, [line(o.supplies.id, o.cc1.id, p1, '1000')])
    ;(await o.prep.post(`${V}/${v.id}/approve`, { expectedVersion: v.version })).assertStatus(403)
    const active = await approveAndActivate(o, v)
    assert.equal(active.status, 'ACTIVE')
    assert.equal(ok(await o.reader.get(`${B}/${b.id}`), 200).activeVersionId, v.id)

    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_budget_lines set amount = 1 where version_id = ?`, [v.id]),
      /BUDGET_LINES_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_budget_versions set control = 'WARN' where id = ?`, [
          v.id,
        ]),
      /BUDGET_VERSION_FIXED/
    )

    const cur = ok(await o.boss.get(`${B}/${b.id}`), 200)
    const noReason = await o.boss.post(`${B}/${b.id}/revisions`, { expectedVersion: cur.version })
    noReason.assertStatus(422)
    const v2 = ok(
      await o.boss.post(`${B}/${b.id}/revisions`, {
        expectedVersion: cur.version,
        reason: 'Reforço da oficina',
      })
    )
    assert.deepInclude(v2, { number: 2, basedOnNumber: 1, status: 'DRAFT', lineCount: 1 })
    const again = await o.boss.post(`${B}/${b.id}/revisions`, {
      expectedVersion: ok(await o.boss.get(`${B}/${b.id}`), 200).version,
      reason: 'Outra revisão',
    })
    again.assertStatus(409)
    assert.equal(code(again), 'REVISION_IN_PROGRESS')

    const s2 = ok(
      await o.boss.put(`${V}/${v2.id}/lines`, {
        expectedVersion: v2.version,
        lines: [line(o.supplies.id, o.cc1.id, p1, '1500')],
      }),
      200
    )
    const sub = ok(await o.boss.post(`${V}/${v2.id}/submit`, { expectedVersion: s2.version }), 200)
    const self = await o.boss.post(`${V}/${v2.id}/approve`, { expectedVersion: sub.version })
    self.assertStatus(409)
    assert.equal(code(self), 'SELF_APPROVAL')
    const app = ok(
      await o.approver.post(`${V}/${v2.id}/approve`, { expectedVersion: sub.version }),
      200
    )
    ok(await o.approver.post(`${V}/${v2.id}/activate`, { expectedVersion: app.version }), 200)
    const detail = ok(await o.reader.get(`${B}/${b.id}`), 200)
    assert.deepEqual(
      detail.versions.map((x: any) => [x.number, x.status]),
      [
        [2, 'ACTIVE'],
        [1, 'SUPERSEDED'],
      ]
    )
    assert.equal(detail.activeVersionId, v2.id)
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_budget_versions set status = 'ACTIVE' where id = ?`, [
          v.id,
        ]),
      /BUDGET_VERSION_FIXED/
    )
    // Quem criou a revisão (boss) também não a decide, mesmo que outra pessoa a submeta.
    const v3 = ok(
      await o.boss.post(`${B}/${b.id}/revisions`, {
        expectedVersion: detail.version,
        reason: 'Corte de despesa',
      })
    )
    const sub3 = ok(await o.prep.post(`${V}/${v3.id}/submit`, { expectedVersion: v3.version }), 200)
    assert.equal(
      code(
        await o.boss.post(`${V}/${v3.id}/reject`, {
          expectedVersion: sub3.version,
          reason: 'Não aceite',
        })
      ),
      'SELF_APPROVAL'
    )
    ;(
      await o.approver.post(`${V}/${v3.id}/reject`, { expectedVersion: sub3.version })
    ).assertStatus(422)
    const rej = ok(
      await o.approver.post(`${V}/${v3.id}/reject`, {
        expectedVersion: sub3.version,
        reason: 'Sem justificação suficiente',
      }),
      200
    )
    assert.equal(rej.status, 'REJECTED')
    await assert.rejects(() =>
      owner().rawQuery(
        `update finance_budget_versions set decided_by = submitted_by where id = ?`,
        [v3.id]
      )
    )
    // Rascunho de revisão descarta-se; a versão 1 não.
    const v4 = ok(
      await o.boss.post(`${B}/${b.id}/revisions`, {
        expectedVersion: ok(await o.boss.get(`${B}/${b.id}`), 200).version,
        reason: 'Tentativa a descartar',
      })
    )
    const after = ok(
      await o.boss.post(`${V}/${v4.id}/discard`, { expectedVersion: v4.version }),
      200
    )
    assert.notInclude(
      after.versions.map((x: any) => x.id),
      v4.id
    )
    const one = ok(await o.boss.get(`${V}/${v.id}`), 200)
    assert.equal(
      code(await o.boss.post(`${V}/${v.id}/discard`, { expectedVersion: one.version })),
      'INVALID_STATE'
    )
    const actives = (
      await owner().rawQuery(
        `select count(*)::int as n from finance_budget_versions where budget_id = ? and status = 'ACTIVE'`,
        [b.id]
      )
    ).rows[0].n
    assert.equal(actives, 1)
  })

  test('activação (D2a): consumo calculado nessa hora — compromissos, trânsito e razão — exige confirmação explícita', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const [p1, p2] = o.periods.map((p: any) => p.id)
    const lines = [
      line(o.supplies.id, o.cc1.id, p1, '600'),
      line(o.services.id, o.cc1.id, p2, '400'),
      line(o.supplies.id, o.cc2.id, p1, '100'),
      line(o.supplies.id, null, p1, '500'),
    ]
    const { b, v } = await newBudget(o, lines)
    await approveAndActivate(o, v)

    // Consumo: CC1 = compromisso 1500 + razão 200 = 1700 (> 1000); CC2 = trânsito 300 (o facturado já contabilizado
    // conta só pelo razão, aqui fora do CC2) ; conta 621 sem centro = razão 700 (> 500).
    await commitment(o, o.cc1.id, 'COMMITMENT', '1500')
    await commitment(o, o.cc2.id, 'ACTUAL', '300')
    const entry = await postEntry(o, [
      { accountId: o.supplies.id, debit: '700' },
      { accountId: o.supplies.id, debit: '200', costCenterId: o.cc1.id },
      { accountId: o.cash.id, credit: '900' },
    ])
    // Factura de 400 já contabilizada (ligada a esse lançamento): conta só pelo razão, não pelas Compras.
    await commitment(o, o.cc2.id, 'ACTUAL', '400', entry.id)

    const cur = ok(await o.prep.get(`${B}/${b.id}`), 200)
    const v2 = ok(
      await o.prep.post(`${B}/${b.id}/revisions`, {
        expectedVersion: cur.version,
        reason: 'Revisão a meio do ano',
      })
    )
    const sub = ok(await o.prep.post(`${V}/${v2.id}/submit`, { expectedVersion: v2.version }), 200)
    const app = ok(
      await o.approver.post(`${V}/${v2.id}/approve`, { expectedVersion: sub.version }),
      200
    )
    const warn = ok(await o.approver.get(`${V}/${v2.id}/check`), 200)
    assert.sameDeepMembers(
      warn.overruns.map((x: any) => [
        x.kind,
        x.label.split(' ')[0],
        x.budgeted,
        x.consumed,
        x.shortfall,
      ]),
      [
        ['ACCOUNT', '621', '500.00', '700.00', '200.00'],
        ['COST_CENTER', 'CC1', '1000.00', '1700.00', '700.00'],
        ['COST_CENTER', 'CC2', '100.00', '300.00', '200.00'],
      ]
    )

    const refused = await o.approver.post(`${V}/${v2.id}/activate`, {
      expectedVersion: app.version,
    })
    refused.assertStatus(409)
    assert.equal(code(refused), 'BUDGET_BELOW_CONSUMPTION')
    assert.lengthOf(codes(refused), 3)
    assert.equal(ok(await o.reader.get(`${V}/${v2.id}`), 200).status, 'APPROVED')

    const activated = ok(
      await o.approver.post(`${V}/${v2.id}/activate`, {
        expectedVersion: app.version,
        acknowledgeOverrun: true,
      }),
      200
    )
    assert.equal(activated.status, 'ACTIVE')
    assert.lengthOf(activated.activationOverruns, 3)
    const auditRow = (
      await owner().rawQuery(
        `select metadata from audit_events where tenant_id = ? and action = 'finance_budget_version.activated' and entity_id = ?`,
        [o.s.tenantId, v2.id]
      )
    ).rows[0]
    assert.lengthOf(auditRow.metadata.overruns, 3)

    // Uma revisão que retira o CC1 do orçamento também é acusada (o consumo continua lá).
    const cur2 = ok(await o.prep.get(`${B}/${b.id}`), 200)
    const v3 = ok(
      await o.prep.post(`${B}/${b.id}/revisions`, {
        expectedVersion: cur2.version,
        reason: 'Retirar a oficina',
      })
    )
    const v3s = ok(
      await o.prep.put(`${V}/${v3.id}/lines`, {
        expectedVersion: v3.version,
        lines: [line(o.supplies.id, null, p1, '5000'), line(o.supplies.id, o.cc2.id, p1, '5000')],
      }),
      200
    )
    const sub3 = ok(
      await o.prep.post(`${V}/${v3.id}/submit`, { expectedVersion: v3s.version }),
      200
    )
    const app3 = ok(
      await o.approver.post(`${V}/${v3.id}/approve`, { expectedVersion: sub3.version }),
      200
    )
    const r3 = await o.approver.post(`${V}/${v3.id}/activate`, { expectedVersion: app3.version })
    assert.equal(code(r3), 'BUDGET_BELOW_CONSUMPTION')
    assert.lengthOf(codes(r3), 1)
  })

  test('fecho manual com motivo; fechado é fixo; âmbito por entidade e 404 fora dele', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const [p1] = o.periods.map((p: any) => p.id)
    const { b, v } = await newBudget(o, [line(o.supplies.id, o.cc1.id, p1, '1000')])
    const inProgress = await o.approver.post(`${B}/${b.id}/close`, {
      expectedVersion: ok(await o.approver.get(`${B}/${b.id}`), 200).version,
      reason: 'Fim do exercício',
    })
    assert.equal(code(inProgress), 'VERSION_IN_PROGRESS')
    await approveAndActivate(o, v)
    const cur = ok(await o.approver.get(`${B}/${b.id}`), 200)
    ;(
      await o.prep.post(`${B}/${b.id}/close`, {
        expectedVersion: cur.version,
        reason: 'Fim do exercício',
      })
    ).assertStatus(403)
    ;(await o.approver.post(`${B}/${b.id}/close`, { expectedVersion: cur.version })).assertStatus(
      422
    )
    const closed = ok(
      await o.approver.post(`${B}/${b.id}/close`, {
        expectedVersion: cur.version,
        reason: 'Fim do exercício',
      }),
      200
    )
    assert.equal(closed.status, 'CLOSED')
    assert.deepEqual(
      closed.versions.map((x: any) => x.status),
      ['CLOSED']
    )
    const rev = await o.prep.post(`${B}/${b.id}/revisions`, {
      expectedVersion: closed.version,
      reason: 'Depois do fecho',
    })
    assert.equal(code(rev), 'BUDGET_CLOSED')
    await assert.rejects(
      () => owner().rawQuery(`update finance_budgets set name = 'x' where id = ?`, [b.id]),
      /BUDGET_FIXED/
    )

    // Pessoa com âmbito só noutra entidade: não vê nem actua na entidade A.
    const leB = ok(
      await o.api.post(`${ORG}/legal-entities`, {
        code: 'LE2',
        legalName: 'Entidade Dois, Lda.',
        taxId: '5000000002',
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
    const onlyB = await member(
      client,
      o.s,
      'orc_b',
      ['finance.budgets.manage', 'finance.budgets.approve'],
      {
        scopeType: 'LEGAL_ENTITY',
        scopeId: leB.id,
      }
    )
    ;(await onlyB.get(`${B}?legalEntityId=${o.le.id}`)).assertStatus(404)
    assert.lengthOf(ok(await onlyB.get(B), 200), 0)
    ;(await onlyB.get(`${B}/${b.id}`)).assertStatus(404)
    ;(await onlyB.get(`${V}/${v.id}`)).assertStatus(404)
    ;(
      await onlyB.post(B, {
        legalEntityId: o.le.id,
        fiscalYearId: o.year.id,
        code: 'X',
        name: 'Intruso',
      })
    ).assertStatus(404)
  })
})
