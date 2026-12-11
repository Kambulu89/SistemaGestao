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
import { ledger, ok } from '#tests/support/accounting'

const F = '/api/v1/finance'
const A = '/api/v1/accounting'
const owner = () => db.connection('owner')
const code = (r: any) => r.body().error?.code
const paths = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.path)
const res = (r: any, status = 200) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const statuses = (rs: any[]) => rs.map((r) => r.status()).sort()
// Datas dentro do exercício de 2026 aberto pelo `ledger` (nunca futuras).
const D1 = '2026-06-10'
const D2 = '2026-06-20'
let seq = 0
const key = () => `pedido-${Date.now()}-${++seq}`

async function member(
  client: any,
  admin: Session,
  roleCode: string,
  permissions: string[],
  scope: { scopeType: string; scopeId?: string } = { scopeType: 'TENANT' }
) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  res(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      ...scope,
    })
  )
  return as(client, m.session)
}

async function setup(client: any) {
  const L = await ledger(client)
  const { api, le } = L
  const tenantId = L.s.tenantId
  const bank = (
    await owner().rawQuery(
      `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, iban, currency, is_default, status)
       values (?, ?, 'Entidade Um', 'Banco de teste', 'AO06000000000000000012345', 'AOA', true, 'ACTIVE') returning id`,
      [tenantId, le.id]
    )
  ).rows[0]
  const usd = (
    await owner().rawQuery(
      `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, account_number, currency, status)
       values (?, ?, 'Entidade Um', 'Banco USD', '9988776655', 'USD', 'ACTIVE') returning id`,
      [tenantId, le.id]
    )
  ).rows[0]
  const pendingBank = (
    await owner().rawQuery(
      `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, account_number, currency, status)
       values (?, ?, 'Entidade Um', 'Banco pendente', '1111222233', 'AOA', 'PENDING_APPROVAL') returning id`,
      [tenantId, le.id]
    )
  ).rows[0]
  const treasurer = await member(client, L.s, 'tesouraria', [
    'finance.treasury.manage',
    'finance.accounts.read',
  ])
  const approver = await member(client, L.s, 'aprova_tes', ['finance.treasury.confirm'])
  const cashier = await member(client, L.s, 'caixa', ['finance.cash.operate'])
  const reader = await member(client, L.s, 'leitor_fin', ['finance.accounts.read'])
  const cat = async (c: string, direction: string) =>
    ok(await api.post(`${F}/categories`, { code: c, name: `Categoria ${c}`, direction }))
  const income = await cat('JUROS', 'IN')
  const expense = await cat('DESPESAS', 'OUT')
  const both = await cat('DIVERSOS', 'BOTH')
  const account = async (body: Record<string, unknown>) =>
    ok(await api.post(`${F}/accounts`, { legalEntityId: le.id, ...body }))
  const move = (who: any, body: Record<string, unknown>) =>
    who.post(`${F}/transactions`, {
      requestKey: key(),
      valueDate: D1,
      categoryId: both.id,
      description: 'Movimento de teste',
      ...body,
    })
  const confirm = async (who: any, tx: any) =>
    who.post(`${F}/transactions/${tx.id}/confirm`, { expectedVersion: tx.version })
  return {
    ...L,
    tenantId,
    bank,
    usd,
    pendingBank,
    treasurer,
    approver,
    cashier,
    reader,
    income,
    expense,
    both,
    account,
    move,
    confirm,
  }
}

const acc = async (L: any, c: string, nature: string, parentId: string | null, postable = false) =>
  ok(
    await L.api.post(`${A}/accounts`, {
      chartId: L.chart.id,
      code: c,
      name: `Conta ${c}`,
      level: parentId ? 'ACCOUNT' : 'CLASS',
      nature,
      parentId,
      ...(postable ? { postable: true } : {}),
    })
  )

test.group('Finanças | tesouraria: contas, caixas e movimentos (11.1)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('contas sobre bancos aprovados e caixas; registo ≠ confirmação; saldo derivado; idempotência; estorno', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    // Validações e conta bancária só aprovada, da entidade, uma vez.
    assert.includeMembers(paths(await o.api.post(`${F}/accounts`, { kind: 'BANK' })), [
      'code',
      'name',
      'legalEntityId',
      'bankAccountId',
    ])
    assert.include(
      paths(
        await o.api.post(`${F}/accounts`, {
          legalEntityId: o.le.id,
          kind: 'BANK',
          code: 'X',
          name: 'X',
          bankAccountId: o.pendingBank.id,
        })
      ),
      'bankAccountId'
    )
    assert.equal(
      (
        await o.reader.post(`${F}/accounts`, {
          legalEntityId: o.le.id,
          kind: 'CASH',
          code: 'CX',
          name: 'Caixa',
          currency: 'AOA',
        })
      ).status(),
      403
    )
    let bk = await o.account({
      kind: 'BANK',
      code: 'bco1',
      name: 'Banco principal',
      bankAccountId: o.bank.id,
      openingBalance: '1000',
      openingDate: D1,
    })
    assert.deepInclude(bk, { code: 'BCO1', currency: 'AOA', balance: '0.00', pendingCount: 1 })
    assert.equal(bk.bank.identifier, '••••••••2345')
    assert.notInclude(JSON.stringify(bk), 'AO06000000000000000012345')
    assert.equal(
      code(
        await o.api.post(`${F}/accounts`, {
          legalEntityId: o.le.id,
          kind: 'BANK',
          code: 'BCO2',
          name: 'Outro',
          bankAccountId: o.bank.id,
        })
      ),
      'BANK_ACCOUNT_LINKED'
    )
    assert.equal(
      code(
        await o.api.post(`${F}/accounts`, {
          legalEntityId: o.le.id,
          kind: 'CASH',
          code: 'BCO1',
          name: 'Repetida',
          currency: 'AOA',
        })
      ),
      'CODE_TAKEN'
    )

    // Saldo inicial: confirmado por outra pessoa (quem registou não confirma).
    const opening = res(await o.api.get(`${F}/transactions?accountId=${bk.id}`))[0]
    assert.deepInclude(opening, { kind: 'OPENING', status: 'PENDING', amount: '1000.00' })
    assert.equal(code(await o.confirm(o.api, opening)), 'SELF_CONFIRMATION')
    assert.equal((await o.confirm(o.treasurer, opening)).status(), 403)
    res(await o.confirm(o.approver, opening))
    bk = res(await o.api.get(`${F}/accounts/${bk.id}`))
    assert.equal(bk.balance, '1000.00')

    // Movimento manual: validações, categoria do sentido, registo idempotente, pendente não conta.
    assert.includeMembers(paths(await o.treasurer.post(`${F}/transactions`, {})), [
      'requestKey',
      'accountId',
      'direction',
      'amount',
      'valueDate',
      'categoryId',
      'description',
    ])
    assert.include(
      paths(
        await o.move(o.treasurer, {
          accountId: bk.id,
          direction: 'OUT',
          amount: '1',
          valueDate: '2999-01-01',
        })
      ),
      'valueDate'
    )
    assert.include(
      paths(
        await o.move(o.treasurer, {
          accountId: bk.id,
          direction: 'OUT',
          amount: '10',
          categoryId: o.income.id,
        })
      ),
      'categoryId'
    )
    assert.equal(
      (await o.move(o.reader, { accountId: bk.id, direction: 'OUT', amount: '10' })).status(),
      403
    )
    const body = {
      requestKey: 'saida-renda-0001',
      accountId: bk.id,
      direction: 'OUT',
      amount: '400',
      categoryId: o.expense.id,
      reference: 'REN-06',
      counterparty: 'Senhorio',
    }
    const out1 = ok(await o.move(o.treasurer, body))
    assert.equal(ok(await o.move(o.treasurer, body)).id, out1.id)
    assert.equal(
      code(await o.move(o.treasurer, { ...body, amount: '401' })),
      'IDEMPOTENCY_MISMATCH'
    )
    assert.deepInclude(out1, { status: 'PENDING', amount: '400.00' })
    assert.equal(res(await o.api.get(`${F}/accounts/${bk.id}`)).balance, '1000.00')

    // Duas saídas de 400 e 700 confirmadas em paralelo com 1 000: passa uma (sem saldo negativo).
    const out2 = ok(
      await o.move(o.treasurer, { ...body, requestKey: 'saida-renda-0002', amount: '700' })
    )
    const both = await Promise.all([o.confirm(o.approver, out1), o.confirm(o.approver, out2)])
    assert.deepEqual(statuses(both), [200, 409])
    assert.include(both.map(code), 'INSUFFICIENT_FUNDS')
    const after = res(await o.api.get(`${F}/accounts/${bk.id}`)).balance
    assert.include(['600.00', '300.00'], after)
    // A mesma confirmação duas vezes em paralelo: uma passa.
    const loser = both[0].status() === 200 ? out2 : out1
    const cancelled = res(
      await o.treasurer.post(`${F}/transactions/${loser.id}/cancel`, {
        expectedVersion: loser.version,
        reason: 'Sem saldo',
      })
    )
    assert.equal(cancelled.status, 'CANCELLED')
    const in1 = ok(
      await o.move(o.treasurer, {
        accountId: bk.id,
        direction: 'IN',
        amount: '50',
        categoryId: o.income.id,
      })
    )
    const twice = await Promise.all([o.confirm(o.approver, in1), o.confirm(o.approver, in1)])
    assert.deepEqual(statuses(twice), [200, 409])
    const winner = both.find((r) => r.status() === 200)!.body().data
    const expected = (1000 - Number(winner.amount) + 50).toFixed(2)
    assert.equal(res(await o.api.get(`${F}/accounts/${bk.id}`)).balance, expected)

    // Confirmado é fixo: cancelar recusado; a base recusa alterar, apagar ou mexer no saldo.
    assert.equal(
      code(
        await o.treasurer.post(`${F}/transactions/${in1.id}/cancel`, {
          expectedVersion: in1.version + 1,
          reason: 'Tentativa',
        })
      ),
      'INVALID_STATE'
    )
    for (const sql of [
      `update treasury_transactions set amount = 1 where id = ?`,
      `delete from treasury_transactions where id = ?`,
      `update financial_accounts set balance = 999999 where id = (select financial_account_id from treasury_transactions where id = ?)`,
    ]) {
      let refused = false
      try {
        await owner().rawQuery(sql, [in1.id])
      } catch {
        refused = true
      }
      assert.isTrue(refused, sql)
    }

    // Estorno: contra-movimento confirmado, uma vez, com motivo; o saldo volta.
    const confirmedIn = res(await o.api.get(`${F}/transactions/${in1.id}`))
    // Quem só regista não estorna; quem confirma sim.
    assert.isFalse(res(await o.treasurer.get(`${F}/transactions/${in1.id}`)).can.reverse)
    assert.isTrue(res(await o.approver.get(`${F}/transactions/${in1.id}`)).can.reverse)
    assert.include(
      paths(
        await o.approver.post(`${F}/transactions/${in1.id}/reverse`, {
          expectedVersion: confirmedIn.version,
        })
      ),
      'reason'
    )
    const rev = await Promise.all(
      [1, 2].map(() =>
        o.approver.post(`${F}/transactions/${in1.id}/reverse`, {
          expectedVersion: confirmedIn.version,
          reason: 'Juros lançados em duplicado',
        })
      )
    )
    assert.deepEqual(statuses(rev), [201, 409])
    const r1 = rev.find((r) => r.status() === 201)!.body().data
    assert.deepInclude(r1, {
      kind: 'REVERSAL',
      direction: 'OUT',
      status: 'CONFIRMED',
      reversalOfId: in1.id,
    })
    assert.equal(
      res(await o.api.get(`${F}/accounts/${bk.id}`)).balance,
      (Number(expected) - 50).toFixed(2)
    )
    assert.equal(
      code(
        await o.approver.post(`${F}/transactions/${r1.id}/reverse`, {
          expectedVersion: r1.version,
          reason: 'Estornar o estorno',
        })
      ),
      'INVALID_STATE'
    )
    // O saldo é sempre a soma dos confirmados.
    const sum = (
      await owner().rawQuery(
        `select sum(case when direction = 'IN' then amount else -amount end)::text as s from treasury_transactions
          where financial_account_id = ? and status = 'CONFIRMED'`,
        [bk.id]
      )
    ).rows[0].s
    assert.equal(Number(sum).toFixed(2), res(await o.api.get(`${F}/accounts/${bk.id}`)).balance)
    // Auditoria dos factos.
    const actions = (
      await owner().rawQuery(
        `select action from audit_events where tenant_id = ? and action like 'treasury.%' or action like 'financial_account.%' and tenant_id = ?`,
        [o.tenantId, o.tenantId]
      )
    ).rows.map((x: any) => x.action)
    assert.includeMembers(actions, [
      'financial_account.created',
      'treasury.movement_registered',
      'treasury.movement_confirmed',
      'treasury.movement_cancelled',
      'treasury.movement_reversed',
    ])
  })

  test('caixa: abrir e fechar com contagem, operador regista na sessão, diferenças com motivo, fechada não mexe', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    let cx = await o.account({ kind: 'CASH', code: 'CX1', name: 'Caixa da loja', currency: 'AOA' })
    // O operador, com a caixa fechada, não regista nem a fecha; pode abri-la.
    const seen = res(await o.cashier.get(`${F}/accounts/${cx.id}`))
    assert.deepInclude(seen.can, { move: false, openSession: true, closeSession: false })
    // Caixa fechada: o operador não regista; quem gere regista pendente, mas não se confirma sem a caixa aberta.
    assert.equal(
      (await o.move(o.cashier, { accountId: cx.id, direction: 'IN', amount: '100' })).status(),
      403
    )
    const pend = ok(await o.move(o.treasurer, { accountId: cx.id, direction: 'IN', amount: '100' }))
    assert.equal(code(await o.confirm(o.approver, pend)), 'CASH_CLOSED')
    // Abrir: contado ≠ esperado exige motivo; sobra entra como diferença confirmada.
    assert.include(
      paths(await o.cashier.post(`${F}/accounts/${cx.id}/sessions`, { counted: '20' })),
      'reason'
    )
    assert.equal(
      (await o.reader.post(`${F}/accounts/${cx.id}/sessions`, { counted: '0' })).status(),
      403
    )
    const opened = await Promise.all(
      [1, 2].map(() =>
        o.cashier.post(`${F}/accounts/${cx.id}/sessions`, {
          counted: '20',
          reason: 'Trocos do dia anterior',
        })
      )
    )
    assert.deepEqual(statuses(opened), [200, 409])
    cx = opened.find((r) => r.status() === 200)!.body().data
    assert.deepInclude(cx.openSession, { openingExpected: '0.00', openingCounted: '20.00' })
    assert.equal(cx.balance, '20.00')
    assert.isTrue(cx.can.moveConfirmed)
    // O operador regista na sessão que abriu: conta logo (sem segunda pessoa); sem saldo, não sai.
    const sale = ok(
      await o.move(o.cashier, {
        accountId: cx.id,
        direction: 'IN',
        amount: '500',
        description: 'Venda a dinheiro',
      })
    )
    assert.deepInclude(sale, { status: 'CONFIRMED', cashSessionId: cx.openSession.id })
    assert.equal(
      code(await o.move(o.cashier, { accountId: cx.id, direction: 'OUT', amount: '9999' })),
      'INSUFFICIENT_FUNDS'
    )
    // O pendente de quem gere confirma-se agora que a caixa está aberta.
    res(await o.confirm(o.approver, pend))
    assert.equal(res(await o.api.get(`${F}/accounts/${cx.id}`)).balance, '620.00')
    // Fechar: com pendentes é recusado; contado com falta exige motivo; a falta sai como diferença.
    const p2 = ok(await o.move(o.treasurer, { accountId: cx.id, direction: 'OUT', amount: '10' }))
    const sid = cx.openSession.id
    assert.equal(
      code(
        await o.cashier.post(`${F}/cash-sessions/${sid}/close`, {
          expectedVersion: 1,
          counted: '610',
        })
      ),
      'PENDING_TRANSACTIONS'
    )
    res(
      await o.treasurer.post(`${F}/transactions/${p2.id}/cancel`, {
        expectedVersion: p2.version,
        reason: 'Não se pagou',
      })
    )
    assert.include(
      paths(
        await o.cashier.post(`${F}/cash-sessions/${sid}/close`, {
          expectedVersion: 1,
          counted: '610',
        })
      ),
      'reason'
    )
    cx = res(
      await o.cashier.post(`${F}/cash-sessions/${sid}/close`, {
        expectedVersion: 1,
        counted: '610',
        reason: 'Falta de 10 na contagem',
      })
    )
    assert.isNull(cx.openSession)
    assert.equal(cx.balance, '610.00')
    const sessions = res(await o.reader.get(`${F}/accounts/${cx.id}/sessions`))
    assert.deepInclude(sessions[0], {
      status: 'CLOSED',
      closingExpected: '620.00',
      closingCounted: '610.00',
      closingReason: 'Falta de 10 na contagem',
    })
    const diffs = res(await o.api.get(`${F}/transactions?accountId=${cx.id}&kind=CASH_DIFFERENCE`))
    assert.deepEqual(diffs.map((d: any) => [d.direction, d.amount, d.status]).sort(), [
      ['IN', '20.00', 'CONFIRMED'],
      ['OUT', '10.00', 'CONFIRMED'],
    ])
    // Fechar de novo e mexer na sessão fechada: recusado.
    assert.equal(
      code(
        await o.cashier.post(`${F}/cash-sessions/${sid}/close`, {
          expectedVersion: 2,
          counted: '610',
        })
      ),
      'INVALID_STATE'
    )
    let refused = false
    try {
      await owner().rawQuery(`update cash_sessions set closing_counted = 0 where id = ?`, [sid])
    } catch {
      refused = true
    }
    assert.isTrue(refused)
    // Desactivar a caixa: sem sessão aberta nem pendentes.
    cx = res(
      await o.api.patch(`${F}/accounts/${cx.id}`, {
        expectedVersion: cx.version,
        status: 'INACTIVE',
      })
    )
    assert.equal(cx.status, 'INACTIVE')
    assert.equal(
      code(await o.cashier.post(`${F}/accounts/${cx.id}/sessions`, { counted: '610' })),
      'ACCOUNT_INACTIVE'
    )
  })

  test('transferências (mesma moeda e câmbio), eventos contabilísticos únicos, falhados repetíveis e âmbito por entidade', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const bk = await o.account({
      kind: 'BANK',
      code: 'BCO',
      name: 'Banco AOA',
      bankAccountId: o.bank.id,
    })
    const us = await o.account({
      kind: 'BANK',
      code: 'BUSD',
      name: 'Banco USD',
      bankAccountId: o.usd.id,
    })
    const cx = await o.account({
      kind: 'CASH',
      code: 'CX',
      name: 'Caixa',
      currency: 'AOA',
      allowNegative: false,
    })
    res(await o.cashier.post(`${F}/accounts/${cx.id}/sessions`, { counted: '0' }))
    // Sem regras: o movimento confirma-se na mesma e o evento fica falhado (não bloqueia).
    const dep = ok(
      await o.move(o.treasurer, {
        accountId: bk.id,
        direction: 'IN',
        amount: '100000',
        categoryId: o.income.id,
        valueDate: D1,
      })
    )
    const depC = res(await o.confirm(o.approver, dep))
    assert.deepEqual(
      [depC.status, depC.accounting.length, depC.accounting[0].status],
      ['CONFIRMED', 1, 'FAILED']
    )

    // Regras da empresa e câmbio USD.
    const c12 = await acc(o, '12', 'ASSET', o.c1.id, true)
    const c13 = await acc(o, '13', 'ASSET', o.c1.id, true)
    const c6 = await acc(o, '6', 'EXPENSE', null)
    const fxLoss = await acc(o, '69', 'EXPENSE', c6.id, true)
    const fxGain = await acc(o, '79', 'REVENUE', o.c7.id, true)
    const rule = (event: string, lines: any[]) =>
      o.api.post(`${A}/posting-rules`, {
        legalEntityId: o.le.id,
        code: `FIN_${event}`.slice(0, 20),
        name: `Tesouraria ${event}`,
        source: 'FINANCE',
        event,
        journalId: o.journal.id,
        autoPost: true,
        validFrom: '2026-01-01',
        lines,
      })
    ok(
      await rule('MANUAL_IN', [
        { side: 'DEBIT', accountId: c12.id, amountKey: 'bank' },
        { side: 'DEBIT', accountId: o.cash.id, amountKey: 'cash' },
        { side: 'CREDIT', accountId: o.sales.id, amountKey: 'amount' },
      ])
    )
    ok(
      await rule('TRANSFER', [
        { side: 'DEBIT', accountId: c13.id, amountKey: 'in_busd' },
        { side: 'DEBIT', accountId: o.cash.id, amountKey: 'in_cash' },
        { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        { side: 'CREDIT', accountId: c12.id, amountKey: 'out_bank' },
        { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
      ])
    )
    ok(
      await rule('TRANSFER_REVERSAL', [
        { side: 'CREDIT', accountId: c13.id, amountKey: 'in_busd' },
        { side: 'CREDIT', accountId: o.cash.id, amountKey: 'in_cash' },
        { side: 'CREDIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        { side: 'DEBIT', accountId: c12.id, amountKey: 'out_bank' },
        { side: 'DEBIT', accountId: fxGain.id, amountKey: 'fx_gain' },
      ])
    )
    ok(
      await o.api.post('/api/v1/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'AOA',
        rate: '900',
        validOn: '2026-01-01',
      })
    )
    // Repetir o evento falhado: lança uma vez; repetir de novo é recusado.
    const ev = depC.accounting[0]
    assert.equal(
      (await o.reader.post(`${F}/events/${ev.id}/retry`, { expectedVersion: ev.version })).status(),
      403
    )
    const posted = res(
      await o.treasurer.post(`${F}/events/${ev.id}/retry`, { expectedVersion: ev.version })
    )
    assert.deepInclude(posted, { status: 'POSTED', total: '100000.00' })
    // Todas as chaves da entidade (as que não se aplicam a 0, para as regras genéricas).
    assert.deepEqual(posted.amounts, {
      amount: '100000.00',
      bank: '100000.00',
      cash: '0.00',
      account_bco: '100000.00',
      account_busd: '0.00',
      account_cx: '0.00',
      category_juros: '100000.00',
      category_despesas: '0.00',
      category_diversos: '0.00',
    })
    assert.equal(
      code(
        await o.treasurer.post(`${F}/events/${ev.id}/retry`, { expectedVersion: posted.version })
      ),
      'INVALID_STATE'
    )

    // Transferência na mesma moeda: o montante recebido é o enviado.
    const tbody = {
      requestKey: 'transf-cx-0001',
      fromAccountId: bk.id,
      toAccountId: cx.id,
      amount: '5000',
      valueDate: D2,
    }
    assert.include(
      paths(await o.treasurer.post(`${F}/transfers`, { ...tbody, amountIn: '4000' })),
      'amountIn'
    )
    assert.include(
      paths(await o.treasurer.post(`${F}/transfers`, { ...tbody, toAccountId: bk.id })),
      'toAccountId'
    )
    const t1 = ok(await o.treasurer.post(`${F}/transfers`, tbody))
    assert.equal(ok(await o.treasurer.post(`${F}/transfers`, tbody)).id, t1.id)
    assert.deepInclude(t1, { kind: 'TRANSFER', direction: 'OUT', status: 'PENDING' })
    assert.deepInclude(t1.counterpart, { direction: 'IN', amount: '5000.00', status: 'PENDING' })
    const t1c = res(await o.confirm(o.approver, t1))
    assert.equal(t1c.counterpart.status, 'CONFIRMED')
    // Uma perna confirmada não volta a confirmar-se pela outra.
    assert.equal(code(await o.confirm(o.approver, t1c.counterpart)), 'INVALID_STATE')
    // Um só evento por transferência (na perna de saída), lançado pela regra da empresa.
    assert.lengthOf(t1c.accounting, 1)
    assert.equal(t1c.accounting[0].status, 'POSTED')

    // Moedas diferentes: 9 000 AOA → 10 USD (9 000 ao câmbio de 900): sem diferença; 9 500 → 10 USD: perda de 500.
    assert.include(
      paths(
        await o.treasurer.post(`${F}/transfers`, {
          requestKey: 'transf-usd-0001',
          fromAccountId: bk.id,
          toAccountId: us.id,
          amount: '9500',
          valueDate: D2,
        })
      ),
      'amountIn'
    )
    const t2 = ok(
      await o.treasurer.post(`${F}/transfers`, {
        requestKey: 'transf-usd-0002',
        fromAccountId: bk.id,
        toAccountId: us.id,
        amount: '9500',
        amountIn: '10',
        valueDate: D2,
      })
    )
    const t2c = res(await o.confirm(o.approver, t2))
    assert.deepInclude(t2c.accounting[0].amounts, {
      out_bank: '9500.00',
      out_bco: '9500.00',
      out_cash: '0.00',
      in_bank: '9000.00',
      in_busd: '9000.00',
      in_cx: '0.00',
      fx_loss: '500.00',
      fx_gain: '0.00',
    })
    assert.equal(t2c.accounting[0].status, 'POSTED')
    const balances = async () =>
      Object.fromEntries(
        res(await o.reader.get(`${F}/accounts`)).map((a: any) => [a.code, a.balance])
      )
    assert.deepEqual(await balances(), { BCO: '85500.00', BUSD: '10.00', CX: '5000.00' })

    // Estornar a transferência estorna as duas pernas, com um evento de estorno.
    const back = ok(
      await o.approver.post(`${F}/transactions/${t2.id}/reverse`, {
        expectedVersion: t2c.version,
        reason: 'Conta de destino errada',
      }),
      201
    )
    assert.equal(back.kind, 'REVERSAL')
    assert.deepEqual(await balances(), { BCO: '95000.00', BUSD: '0.00', CX: '5000.00' })
    const evs = (
      await owner().rawQuery(
        `select event, count(*)::int as n from finance_accounting_events where tenant_id = ? group by event order by event`,
        [o.tenantId]
      )
    ).rows.map((x: any) => [x.event, x.n])
    assert.deepEqual(evs, [
      ['MANUAL_IN', 1],
      ['TRANSFER', 2],
      ['TRANSFER_REVERSAL', 1],
    ])
    const dupEntries = (
      await owner().rawQuery(
        `select count(*)::int as n from posting_events where tenant_id = ? and source = 'FINANCE'`,
        [o.tenantId]
      )
    ).rows[0].n
    assert.isAtMost(dupEntries, 4)

    // Âmbito por entidade: quem só vê a entidade B não vê nem regista na A.
    const leB = ok(
      await o.api.post('/api/v1/organization/legal-entities', {
        code: 'LEB',
        legalName: 'Entidade B, Lda.',
        taxId: '5000000999',
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
    const onlyB = await member(
      client,
      o.s,
      'tes_b',
      ['finance.treasury.manage', 'finance.treasury.confirm'],
      {
        scopeType: 'LEGAL_ENTITY',
        scopeId: leB.id,
      }
    )
    assert.lengthOf(res(await onlyB.get(`${F}/accounts`)), 0)
    assert.lengthOf(res(await onlyB.get(`${F}/transactions`)), 0)
    assert.equal((await onlyB.get(`${F}/accounts/${bk.id}`)).status(), 404)
    assert.equal((await onlyB.get(`${F}/transactions/${t1.id}`)).status(), 404)
    assert.equal(
      (await o.move(onlyB, { accountId: bk.id, direction: 'IN', amount: '1' })).status(),
      404
    )
    assert.equal(
      (
        await onlyB.post(`${F}/transactions/${dep.id}/reverse`, {
          expectedVersion: 2,
          reason: 'xxxxxx',
        })
      ).status(),
      404
    )
    // Transferir entre entidades é recusado.
    const cxB = ok(
      await o.api.post(`${F}/accounts`, {
        legalEntityId: leB.id,
        kind: 'CASH',
        code: 'CXB',
        name: 'Caixa B',
        currency: 'AOA',
      })
    )
    assert.include(
      paths(
        await o.treasurer.post(`${F}/transfers`, {
          requestKey: 'transf-le-0001',
          fromAccountId: bk.id,
          toAccountId: cxB.id,
          amount: '1',
          valueDate: D2,
        })
      ),
      'toAccountId'
    )
    // Sem nenhuma permissão de finanças: 403 nas listas.
    const nobody = await member(client, o.s, 'nada', ['sales.customers.read'])
    assert.equal((await nobody.get(`${F}/accounts`)).status(), 403)
    // Outra empresa: 404.
    const other = await tenantWithAdmin()
    const B = as(client, await signIn(client, other.admin.email, other.tenant.id))
    for (const url of [`${F}/accounts/${bk.id}`, `${F}/transactions/${t1.id}`])
      assert.equal((await B.get(url)).status(), 404, url)
  })
})
