import { test } from '@japa/runner'
import { cleanDatabase } from '#tests/support/fixtures'
import { ok } from '#tests/support/accounting'
import { BG, code, day, member, ORG, owner, P, setup, V } from '#tests/support/budget_flow'

/*
 * Controlo das Compras pelo orçamento (11.9c, D-088): precedência orçamento das Finanças (activo/fechado) > verba
 * antiga do 9.10 > política da entidade; BUDGET_CLOSED só para aumentos; concorrência sob o bloqueio; verbas antigas só
 * de leitura; política com RBAC e âmbito por entidade.
 */

type X = Awaited<ReturnType<typeof setup>>

/** Requisição submetida (por aprovar) de 1 serviço ao preço dado, no centro de custo CC1. */
async function pending(x: X, price: string) {
  let req = ok(
    await x.api.post(`${P}/requisitions`, {
      departmentId: x.dept.id,
      costCenterId: x.cc.id,
      neededBy: day(20),
      purpose: 'Reparação na oficina',
      lines: [{ productId: x.service.id, quantity: '1', estimatedUnitPrice: price }],
    })
  )
  req = ok(
    await x.api.post(`${P}/requisitions/${req.id}/submit`, { expectedVersion: req.version }),
    200
  )
  return req
}
const approve = (x: X, req: any) =>
  x.approver.post(`${P}/requisitions/${req.id}/approve`, { expectedVersion: req.version })
const committed = async (x: X, b: any) =>
  (await x.report(b)).costCenters.find((c: any) => c.costCenter.code === 'CC1')?.totals.committed
const legacy = (x: X, amount: string, control = 'BLOCK') =>
  owner().rawQuery(
    `insert into procurement_budgets (tenant_id, legal_entity_id, cost_center_id, fiscal_year, amount, control)
     values (?, ?, ?, ?, ?, ?)`,
    [x.s.tenantId, x.le.id, x.cc.id, new Date().getFullYear(), amount, control]
  )
const audits = async (action: string) =>
  (await owner().rawQuery(`select count(*)::int as n from audit_events where action = ?`, [action]))
    .rows[0].n as number

test.group('finanças | controlo das Compras pelo orçamento (11.9c)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('orçamento activo manda sobre a verba antiga: BLOCK recusa o excesso, WARN deixa passar e regista', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    // Verba antiga de 100 com bloqueio: com orçamento activo das Finanças, deixa de contar.
    await legacy(x, '100')
    const b = await x.budget([{ accountId: x.accounts.services.id, amount: '3000' }])
    ok(await approve(x, await pending(x, '2000')), 200)
    assert.equal(await committed(x, b), '2000.00')
    const r2 = await pending(x, '1500')
    const refused = await approve(x, r2)
    assert.equal(code(refused), 'BUDGET_EXCEEDED')
    assert.include(refused.body().error.message, 'ORC')
    assert.include(refused.body().error.message, '500.00')
    assert.equal(ok(await x.api.get(`${P}/requisitions/${r2.id}`), 200).status, 'PENDING_APPROVAL')
    assert.equal(await committed(x, b), '2000.00')

    // Revisão com o controlo WARN: o excesso passa e fica registado na auditoria.
    const cur = ok(await x.api.get(`${BG}/${b.id}`), 200)
    let v2 = ok(
      await x.api.post(`${BG}/${b.id}/revisions`, {
        expectedVersion: cur.version,
        reason: 'Passa a só avisar',
      })
    )
    v2 = ok(
      await x.api.put(`${V}/${v2.id}/lines`, {
        expectedVersion: v2.version,
        control: 'WARN',
        lines: [
          {
            accountId: x.accounts.services.id,
            costCenterId: x.cc.id,
            periodId: x.thisMonth.id,
            amount: '3000',
          },
        ],
      }),
      200
    )
    v2 = ok(await x.api.post(`${V}/${v2.id}/submit`, { expectedVersion: v2.version }), 200)
    v2 = ok(await x.approver.post(`${V}/${v2.id}/approve`, { expectedVersion: v2.version }), 200)
    ok(await x.approver.post(`${V}/${v2.id}/activate`, { expectedVersion: v2.version }), 200)
    ok(await approve(x, ok(await x.api.get(`${P}/requisitions/${r2.id}`), 200)), 200)
    assert.equal(await committed(x, b), '3500.00')
    assert.equal(await audits('procurement_commitment.budget_warning'), 1)
  })

  test('orçamento fechado: recusa aumentos (mesmo com WARN) e deixa converter e libertar', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const b = await x.budget([{ accountId: x.accounts.services.id, amount: '10000' }], 'WARN')
    const r1 = ok(await approve(x, await pending(x, '2000')), 200)
    const r2 = ok(await approve(x, await pending(x, '1000')), 200)
    const cur = ok(await x.approver.get(`${BG}/${b.id}`), 200)
    ok(
      await x.approver.post(`${BG}/${b.id}/close`, {
        expectedVersion: cur.version,
        reason: 'Fim do exercício',
      }),
      200
    )
    const closed = await approve(x, await pending(x, '1'))
    assert.equal(code(closed), 'BUDGET_CLOSED')
    // Ordem que encomenda a requisição já aprovada: aumento líquido zero, passa.
    await x.order([{ requisitionLineId: r1.lines[0].id, quantity: '1', unitPrice: '2000' }])
    assert.equal(await committed(x, b), '3000.00')
    // Ordem acima do aprovado na requisição: aumento líquido de 500, recusada.
    let po = ok(
      await x.api.post(`${P}/orders`, {
        legalEntityId: x.le.id,
        supplierId: x.sup.id,
        warehouseId: x.wh.id,
        costCenterId: x.cc.id,
        lines: [{ requisitionLineId: r2.lines[0].id, quantity: '1', unitPrice: '1500' }],
      })
    )
    po = ok(await x.api.post(`${P}/orders/${po.id}/submit`, { expectedVersion: po.version }), 200)
    po = ok(
      await x.approver.post(`${P}/orders/${po.id}/approve`, { expectedVersion: po.version }),
      200
    )
    assert.equal(
      code(await x.api.post(`${P}/orders/${po.id}/issue`, { expectedVersion: po.version })),
      'BUDGET_CLOSED'
    )
    // Libertar é sempre possível: cancelar a requisição tira os 1 000 do comprometido.
    const r2now = ok(await x.api.get(`${P}/requisitions/${r2.id}`), 200)
    ok(
      await x.api.post(`${P}/requisitions/${r2.id}/cancel`, {
        expectedVersion: r2now.version,
        reason: 'Já não é preciso',
      }),
      200
    )
    assert.equal(await committed(x, b), '2000.00')
  })

  test('sem orçamento das Finanças: verba antiga (D5a), e sem ela a política da entidade (D4a) com RBAC', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    // Por omissão ALLOW: passa sem orçamento nem verba.
    ok(await approve(x, await pending(x, '500')), 200)
    // Política BLOCK: só quem aprova orçamentos a muda; o leitor vê mas não altera.
    const S = '/api/v1/finance/budget-settings'
    const s0 = ok(await x.reader.get(`${S}?legalEntityId=${x.le.id}`), 200)
    assert.deepInclude(s0, { missingBudgetPolicy: 'ALLOW', version: 0, canManage: false })
    assert.equal(
      code(
        await x.reader.put(S, {
          legalEntityId: x.le.id,
          missingBudgetPolicy: 'BLOCK',
          expectedVersion: 0,
        })
      ),
      'OUT_OF_SCOPE'
    )
    assert.equal(
      code(
        await x.approver.put(S, {
          legalEntityId: x.le.id,
          missingBudgetPolicy: 'NEVER',
          expectedVersion: 0,
        })
      ),
      'VALIDATION_ERROR'
    )
    let st = ok(
      await x.approver.put(S, {
        legalEntityId: x.le.id,
        missingBudgetPolicy: 'BLOCK',
        expectedVersion: 0,
      }),
      200
    )
    assert.deepInclude(st, { missingBudgetPolicy: 'BLOCK', version: 1 })
    const rBlock = await pending(x, '500')
    assert.equal(code(await approve(x, rBlock)), 'NO_BUDGET')
    // Com verba antiga do ano, é ela que decide (recurso D5a): dentro da verba passa.
    await legacy(x, '5000')
    ok(await approve(x, ok(await x.api.get(`${P}/requisitions/${rBlock.id}`), 200)), 200)
    const big = await pending(x, '9000')
    assert.equal(code(await approve(x, big)), 'BUDGET_EXCEEDED')
    // Um orçamento das Finanças só em rascunho não conta: continua a verba antiga.
    ok(
      await x.api.post(BG, {
        legalEntityId: x.le.id,
        fiscalYearId: x.fy.id,
        code: 'RASC',
        name: 'Rascunho',
      })
    )
    assert.equal(
      code(await approve(x, ok(await x.api.get(`${P}/requisitions/${big.id}`), 200))),
      'BUDGET_EXCEEDED'
    )
    // WARN sem orçamento nem verba: noutro centro de custo passa e fica registado.
    await owner().rawQuery(`delete from procurement_budgets`)
    st = ok(
      await x.approver.put(S, {
        legalEntityId: x.le.id,
        missingBudgetPolicy: 'WARN',
        expectedVersion: st.version,
      }),
      200
    )
    ok(await approve(x, ok(await x.api.get(`${P}/requisitions/${big.id}`), 200)), 200)
    assert.equal(await audits('procurement_commitment.no_budget_warning'), 1)
    assert.equal(await audits('finance_budget_settings.updated'), 2)

    // Outra entidade e outra empresa: 404.
    const le2 = ok(
      await x.api.post(`${ORG}/legal-entities`, {
        code: 'LE2',
        legalName: 'Entidade Dois, Lda.',
        taxId: '5000000002',
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
    const onlyB = await member(client, x.s, 'orc_b', ['finance.budgets.approve'], {
      scopeType: 'LEGAL_ENTITY',
      scopeId: le2.id,
    })
    assert.equal((await onlyB.get(`${S}?legalEntityId=${x.le.id}`)).status(), 404)
    assert.equal(
      (
        await onlyB.put(S, {
          legalEntityId: x.le.id,
          missingBudgetPolicy: 'ALLOW',
          expectedVersion: st.version,
        })
      ).status(),
      404
    )
    ok(await onlyB.get(`${S}?legalEntityId=${le2.id}`), 200)
  })

  test('concorrência no limite: duas aprovações em paralelo com BLOCK — só uma passa', async ({
    client,
    assert,
  }) => {
    const x = await setup(client)
    const b = await x.budget([{ accountId: x.accounts.services.id, amount: '3000' }])
    const [a1, a2] = [await pending(x, '2000'), await pending(x, '2000')]
    const results = await Promise.all([approve(x, a1), approve(x, a2)])
    const statuses = results.map((r) => r.status()).sort()
    assert.deepEqual(statuses, [200, 409])
    assert.equal(code(results.find((r) => r.status() === 409)!), 'BUDGET_EXCEEDED')
    assert.equal(await committed(x, b), '2000.00')
  })

  test('verbas antigas só de leitura: 409 sem mexer nos dados', async ({ client, assert }) => {
    const x = await setup(client)
    await legacy(x, '1500')
    const list = ok(await x.api.get(`${P}/budgets`), 200)
    assert.lengthOf(list, 1)
    const before = list[0]
    assert.equal(
      code(
        await x.api.post(`${P}/budgets`, {
          costCenterId: x.cc.id,
          fiscalYear: new Date().getFullYear() + 1,
          amount: '1',
        })
      ),
      'BUDGET_MOVED_TO_FINANCE'
    )
    assert.equal(
      code(
        await x.api.put(`${P}/budgets/${before.id}`, {
          expectedVersion: before.version,
          amount: '1',
          control: 'WARN',
        })
      ),
      'BUDGET_MOVED_TO_FINANCE'
    )
    const after = ok(await x.api.get(`${P}/budgets/${before.id}`), 200)
    assert.deepInclude(after.budget ?? after, {
      amount: '1500.00',
      control: 'BLOCK',
      version: before.version,
    })
    assert.lengthOf(ok(await x.api.get(`${P}/budgets`), 200), 1)
  })
})
