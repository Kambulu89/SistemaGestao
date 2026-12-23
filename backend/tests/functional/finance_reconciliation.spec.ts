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

const S = '/api/v1/sales'
const F = '/api/v1/finance'
const R = '/api/v1/finance/reconciliation'
const owner = () => db.connection('owner')
const ok = (r: any, status = 201) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const code = (r: any) => r.body().error?.code
const codes = (r: any) => (r.body().error?.details ?? []).map((d: any) => d.code)
const today = () => new Date().toISOString().slice(0, 10)
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
// Valores fiscais ilustrativos de teste, não taxas legais.
const SOURCE = 'Fonte de teste — não é diploma real'

let seq = 0
const key = () => `conc-${Date.now()}-${++seq}`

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

async function setup(client: any) {
  const { tenant, admin } = await tenantWithAdmin()
  const s = await signIn(client, admin.email, tenant.id)
  const api = as(client, s)
  const entity = async (c: string, tax: string) =>
    ok(
      await api.post('/api/v1/organization/legal-entities', {
        code: c,
        legalName: `Entidade ${c}, Lda.`,
        taxId: tax,
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    )
  const le = await entity('LEA', '5000000931')
  const leB = await entity('LEB', '5000000932')
  // Vendas: uma factura emitida dá o título a receber do recebimento pendente.
  const clerk = await member(client, s, 'faturacao', [
    'sales.invoices.manage',
    'sales.invoices.issue',
  ])
  const fiscal = await member(client, s, 'fiscal_conf', ['sales.fiscal.confirm'])
  const uom = ok(
    await api.post('/api/v1/inventory/settings/uoms', {
      code: 'UN',
      name: 'Unidade',
      category: 'UNIT',
    })
  )
  const sv = ok(
    await api.post('/api/v1/inventory/products', {
      sku: 'INST',
      name: 'Instalação',
      productType: 'SERVICE',
      baseUomId: uom.id,
      currency: 'AOA',
      salePrice: '500',
    })
  )
  const customer = ok(
    await api.post(`${S}/customers`, {
      currency: 'AOA',
      paymentTermsDays: 30,
      partner: {
        code: 'CLI-1',
        name: 'Cliente Um',
        partnerType: 'ORGANIZATION',
        taxId: '5417000071',
        countryCode: 'AO',
      },
    })
  )
  const year = Number(today().slice(0, 4))
  let t10 = ok(
    await api.post(`${S}/fiscal/tax-codes`, {
      countryCode: 'AO',
      code: 'T10',
      name: 'Imposto de teste',
      kind: 'TAX',
      taxType: 'VAT',
    })
  )
  t10 = ok(
    await api.post(`${S}/fiscal/tax-codes/${t10.id}/rates`, {
      rate: '10',
      validFrom: `${year - 1}-01-01`,
      legalSource: SOURCE,
    })
  )
  ok(
    await fiscal.post(`${S}/fiscal/tax-rates/${t10.rates[0].id}/confirm`, {
      expectedVersion: t10.rates[0].version,
    }),
    200
  )
  for (const [kind, c, prefix] of [
    ['INVOICE', 'FT', 'FT A/'],
    ['RECEIPT', 'RC', 'RC A/'],
  ]) {
    const x = ok(
      await api.post(`${S}/fiscal/series`, {
        legalEntityId: le.id,
        documentKind: kind,
        fiscalCode: c,
        code: c,
        fiscalYear: year,
        prefix,
      })
    )
    ok(await api.post(`${S}/fiscal/series/${x.id}/activate`, { expectedVersion: x.version }), 200)
  }
  const invoice = async (qty: string) => {
    const i = ok(
      await clerk.post(`${S}/invoices`, {
        legalEntityId: le.id,
        customerId: customer.id,
        invoiceDate: today(),
        documentKind: 'INVOICE',
        lines: [{ productId: sv.id, quantity: qty, taxCodeIds: [t10.id] }],
      })
    )
    return ok(await clerk.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }), 200)
  }
  const bankAccount = async (leId: string, iban: string) =>
    (
      await owner().rawQuery(
        `insert into bank_accounts (tenant_id, legal_entity_id, holder_name, bank_name, iban, currency, is_default, status)
         values (?, ?, 'Titular', 'Banco de teste', ?, 'AOA', true, 'ACTIVE') returning id`,
        [tenant.id, leId, iban]
      )
    ).rows[0]
  const executor = await member(client, s, 'confirma_tes', [
    'finance.treasury.confirm',
    'finance.payments.confirm',
  ])
  const preparer = await member(client, s, 'regista_rec', [
    'finance.payments.manage',
    'finance.titles.read',
  ])
  const reconciler = await member(client, s, 'concilia', [
    'finance.reconciliation.manage',
    'finance.payments.confirm',
    'finance.payments.manage',
    'finance.titles.read',
  ])
  const reader = await member(client, s, 'le_conc', ['finance.reconciliation.read'])
  const importer = await member(client, s, 'importa_ext', ['finance.statements.import'])
  const account = async (leId: string, c: string, iban: string, opening?: string) => {
    const a = ok(
      await api.post(`${F}/accounts`, {
        legalEntityId: leId,
        kind: 'BANK',
        code: c,
        name: c,
        bankAccountId: (await bankAccount(leId, iban)).id,
        ...(opening ? { openingBalance: opening, openingDate: ago(80) } : {}),
      })
    )
    if (opening) {
      const tx = ok(await api.get(`${F}/transactions?accountId=${a.id}`), 200)[0]
      ok(
        await executor.post(`${F}/transactions/${tx.id}/confirm`, { expectedVersion: tx.version }),
        200
      )
    }
    return a
  }
  const bk = await account(le.id, 'BCO', 'AO06000000000000000000000', '10000')
  const bkB = await account(leB.id, 'BCOB', 'AO06000000000000000009999')
  const cat = ok(
    await api.post(`${F}/categories`, { code: 'GERAL', name: 'Geral', direction: 'BOTH' })
  )
  /** Movimento manual registado pelo administrador e confirmado por outra pessoa (ou pendente). */
  const movement = async (
    direction: 'IN' | 'OUT',
    amount: string,
    valueDate: string,
    reference?: string,
    confirm = true,
    accountId = bk.id
  ) => {
    const m = ok(
      await api.post(`${F}/transactions`, {
        requestKey: key(),
        accountId,
        direction,
        amount,
        valueDate,
        categoryId: cat.id,
        description: `Movimento ${amount}`,
        ...(reference ? { reference } : {}),
      })
    )
    return confirm
      ? ok(
          await executor.post(`${F}/transactions/${m.id}/confirm`, { expectedVersion: m.version }),
          200
        )
      : m
  }
  const statement = async (accountId: string, lines: string[], opening: string, closing: string) =>
    ok(
      await importer.post(`${F}/statements`, {
        requestKey: key(),
        accountId,
        fileName: 'extracto.csv',
        content: [
          '#formato;SG-EXTRACTO-1',
          '#moeda;AOA',
          `#de;${ago(25)}`,
          `#ate;${ago(1)}`,
          `#saldo_inicial;${opening}`,
          `#saldo_final;${closing}`,
          'data;descricao;referencia;contraparte;montante',
          ...lines,
        ].join('\n'),
      })
    )
  const balance = async (id: string) => ok(await api.get(`${F}/accounts/${id}`), 200).balance
  return {
    tenant,
    s,
    api,
    le,
    leB,
    bk,
    bkB,
    invoice,
    movement,
    statement,
    balance,
    executor,
    preparer,
    reconciler,
    reader,
    importer,
  }
}

test.group('Finanças | conciliação bancária (11.6)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('automática explicável, ambiguidades, regras, 1:N sem diferença, recebimento pendente, desfazer, fixo na base', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const m1 = await o.movement('IN', '500.50', ago(20), 'TRF-1')
    const m2 = await o.movement('OUT', '50', ago(18))
    const m3 = await o.movement('IN', '300', ago(15), 'X-001')
    const m4 = await o.movement('IN', '300', ago(15), 'X-002')
    const m5 = await o.movement('OUT', '200', ago(10))
    const m7 = await o.movement('IN', '1000', ago(3), 'TRF-7')
    const pendingTx = await o.movement('IN', '42', ago(2), undefined, false)
    // Extracto: 10 000 + 500,50 + 300 + 300 + 1 100 + 997 − 50 − 200 = 12 947,50.
    const st = await o.statement(
      o.bk.id,
      [
        `${ago(20)};Transferência recebida Cliente X;BNK-1;Cliente X;500.50`,
        `${ago(18)};Comissão de manutenção;BNK-2;;-50`,
        `${ago(15)};Pagamento ref X-002;BNK-3;;300`,
        `${ago(15)};Depósito;BNK-4;;300`,
        `${ago(8)};Pagamento a fornecedor;BNK-5;;-200`,
        `${ago(5)};Recebimento de factura;BNK-6;Cliente Um;1100`,
        `${ago(3)};TRF cliente;BNK-7;;997`,
      ],
      '10000',
      '12947.50'
    )
    const lineIds = new Map<number, string>()
    const ws = async (who = o.reconciler) => ok(await who.get(`${R}/accounts/${o.bk.id}`), 200)

    // Sem permissão: 403. Contas: só bancárias, com o que está por conciliar.
    const nobody = await member(client, o.s, 'sem_conc', ['finance.accounts.read'])
    assert.equal((await nobody.get(`${R}/accounts`)).status(), 403)
    const accounts = ok(await o.reader.get(`${R}/accounts`), 200)
    assert.deepEqual(
      accounts.map((a: any) => [a.code, a.unreconciledLines]),
      [
        ['BCO', 7],
        ['BCOB', 0],
      ]
    )

    // Área de trabalho (regra estrita por omissão): propostas só para as escolhas únicas e explicáveis.
    let w = await ws(o.reader)
    assert.deepEqual(w.rules, {
      configured: false,
      version: null,
      dateWindowDays: 0,
      amountTolerance: '0.00',
    })
    assert.isFalse(w.can.manage)
    assert.equal(w.lines.total, 7)
    for (const l of w.lines.items) lineIds.set(l.lineNo, l.id)
    const byNo = (n: number) => w.lines.items.find((l: any) => l.lineNo === n)
    assert.deepEqual(byNo(1).proposal, {
      transactionId: m1.id,
      criteria: { amount: '500.50', dateDiffDays: 0, reference: null },
    })
    assert.equal(byNo(2).proposal.transactionId, m2.id)
    assert.deepEqual(byNo(3).proposal, {
      transactionId: m4.id,
      criteria: { amount: '300.00', dateDiffDays: 0, reference: 'X-002' },
    })
    assert.equal(byNo(4).ambiguity.reason, 'MULTIPLE_CANDIDATES')
    assert.sameMembers(byNo(4).ambiguity.candidateIds, [m3.id, m4.id])
    assert.isNull(byNo(5).proposal) // 2 dias de diferença: fora da regra estrita
    assert.isNull(byNo(7).proposal)
    // O movimento pendente não entra (só os confirmados).
    assert.notInclude(
      w.transactions.items.map((x: any) => x.id),
      pendingTx.id
    )
    assert.deepEqual(w.summary, {
      periodFrom: ago(25),
      periodTo: ago(1),
      bankOpening: '10000.00',
      bankClosing: '12947.50',
      bookOpening: '10000.00',
      bookClosing: '11850.50',
      openingDifference: '0.00',
      closingDifference: '1097.00',
      unreconciledLines: '2947.50',
      unreconciledTransactions: '1850.50',
      unexplained: '0.00',
    })

    // Leitor não concilia; quem concilia corre a automática: 3 ligações, 1 ambígua; a seguinte resolve a 4.ª.
    assert.equal((await o.reader.post(`${R}/accounts/${o.bk.id}/auto`, {})).status(), 403)
    let run = ok(await o.reconciler.post(`${R}/accounts/${o.bk.id}/auto`, {}), 200)
    assert.include(run, { matched: 3, ambiguous: 1 })
    run = ok(await o.reconciler.post(`${R}/accounts/${o.bk.id}/auto`, {}), 200)
    assert.include(run, { matched: 1, ambiguous: 0 })
    const recs = ok(await o.reader.get(`${R}/matches?accountId=${o.bk.id}`), 200)
    assert.lengthOf(recs, 4)
    assert.isTrue(recs.every((r: any) => r.method === 'AUTO' && r.status === 'ACTIVE'))
    const viaRef = ok(
      await o.reader.get(
        `${R}/matches/${recs.find((r: any) => r.criteria.reference === 'X-002').id}`
      ),
      200
    )
    assert.deepEqual(
      [viaRef.lines[0].lineNo, viaRef.transactions[0].id, viaRef.total],
      [3, m4.id, '300.00']
    )

    // Regras: validadas, só quem gere; com janela de 3 dias a linha 5 liga (2 dias de diferença explicados).
    assert.equal(
      (
        await o.reader.put(`${R}/accounts/${o.bk.id}/rules`, {
          dateWindowDays: 3,
          amountTolerance: '5',
        })
      ).status(),
      403
    )
    assert.include(
      codes(
        await o.reconciler.put(`${R}/accounts/${o.bk.id}/rules`, {
          dateWindowDays: 40,
          amountTolerance: '-1',
        })
      ),
      'INVALID'
    )
    let rules = ok(
      await o.reconciler.put(`${R}/accounts/${o.bk.id}/rules`, {
        dateWindowDays: 3,
        amountTolerance: '5',
      }),
      200
    )
    assert.deepEqual(rules, {
      configured: true,
      version: 1,
      dateWindowDays: 3,
      amountTolerance: '5.00',
    })
    assert.equal(
      (
        await o.reconciler.put(`${R}/accounts/${o.bk.id}/rules`, {
          dateWindowDays: 3,
          amountTolerance: '5',
          expectedVersion: 9,
        })
      ).status(),
      409
    )
    run = ok(await o.reconciler.post(`${R}/accounts/${o.bk.id}/auto`, {}), 200)
    assert.include(run, { matched: 1 })
    const r5 = ok(await o.reader.get(`${R}/matches/${run.reconciliationIds[0]}`), 200)
    assert.deepEqual(r5.criteria, {
      amount: '200.00',
      dateDiffDays: -2,
      reference: null,
      dateWindowDays: 3,
    })
    assert.equal(r5.transactions[0].id, m5.id)

    // Linha 7 (997) tem um candidato próximo (1 000, diferença 3) que não se concilia com diferença.
    w = await ws()
    assert.deepEqual(byNo(7) && w.lines.items.find((l: any) => l.lineNo === 7).near, [
      { transactionId: m7.id, difference: '3.00' },
    ])
    const match = (body: Record<string, unknown>, who = o.reconciler) =>
      who.post(`${R}/matches`, { accountId: o.bk.id, ...body })
    let r = await match({ lineIds: [lineIds.get(7)], transactionIds: [m7.id] })
    assert.equal(r.status(), 422)
    assert.include(codes(r), 'UNBALANCED')
    // A comissão registada e confirmada fecha a diferença: 1 linha = 2 movimentos (1:N).
    const fee = await o.movement('OUT', '3', ago(3), 'COM-7')
    const r7 = ok(
      await match({
        lineIds: [lineIds.get(7)],
        transactionIds: [m7.id, fee.id],
        note: 'Comissão do banco',
      })
    )
    assert.include(r7, { method: 'MANUAL', linesCount: 1, transactionsCount: 2, total: '997.00' })

    // Recusas: já conciliada, N:M, pendente, linha de outra conta, só leitura.
    assert.equal(
      code(await match({ lineIds: [lineIds.get(1)], transactionIds: [m1.id] })),
      'ALREADY_RECONCILED'
    )
    assert.include(
      codes(
        await match({
          lineIds: [lineIds.get(6), lineIds.get(7)],
          transactionIds: [m7.id, fee.id],
        })
      ),
      'MANY_TO_MANY'
    )
    assert.equal(
      code(await match({ lineIds: [lineIds.get(6)], transactionIds: [pendingTx.id] })),
      'TRANSACTION_NOT_CONFIRMED'
    )
    const stB = await o.statement(o.bkB.id, [`${ago(10)};Juros;JB-1;;5`], '0', '5')
    assert.equal(stB.linesCount, 1)
    const lineB = ok(await o.reconciler.get(`${R}/accounts/${o.bkB.id}`), 200).lines.items[0]
    assert.include(
      codes(await match({ lineIds: [lineB.id], transactionIds: [m3.id] })),
      'NOT_FOUND'
    )
    assert.equal((await match({ lineIds: [lineIds.get(6)] }, o.reader)).status(), 403)

    // Recebimento pendente (registado por outra pessoa): conciliar executa-o e liquida a factura.
    const inv = await o.invoice('2') // 1 100
    const title = ok(await o.preparer.get(`${F}/titles?kind=RECEIVABLE`), 200).find(
      (t: any) => t.originId === inv.id
    )
    const receipt = async (who: any, amount: string) =>
      ok(
        await who.post(`${F}/payments`, {
          requestKey: key(),
          accountId: o.bk.id,
          direction: 'IN',
          method: 'TRANSFER',
          reference: 'RC-6',
          valueDate: ago(5),
          amount,
          allocations: [{ titleId: title.id, amount }],
        })
      )
    const mine = await receipt(o.reconciler, '100')
    const theirs = await receipt(o.preparer, '1100')
    w = await ws()
    assert.sameDeepMembers(
      w.pendingReceipts.map((p: any) => [p.amount, p.canExecute]),
      [
        ['100.00', false],
        ['1100.00', true],
      ]
    )
    assert.equal(
      code(await match({ lineIds: [lineIds.get(6)], paymentIds: [mine.id] })),
      'SELF_CONFIRMATION'
    )
    // Somas erradas: nada é executado.
    assert.include(
      codes(
        await match({ lineIds: [lineIds.get(6)], paymentIds: [theirs.id], transactionIds: [m3.id] })
      ),
      'UNBALANCED'
    )
    assert.equal(ok(await o.preparer.get(`${F}/payments/${theirs.id}`), 200).status, 'PENDING')
    const before = await o.balance(o.bk.id)
    const r6 = ok(await match({ lineIds: [lineIds.get(6)], paymentIds: [theirs.id] }))
    assert.include(r6, { linesCount: 1, transactionsCount: 1, total: '1100.00' })
    assert.deepEqual(r6.criteria, { manual: true, lines: 1, transactions: 1, executedReceipts: 1 })
    assert.equal(r6.transactions[0].kind, 'SETTLEMENT')
    assert.equal(ok(await o.preparer.get(`${F}/payments/${theirs.id}`), 200).status, 'CONFIRMED')
    assert.equal(Number(await o.balance(o.bk.id)) - Number(before), 1100)
    assert.equal(ok(await o.api.get(`${S}/invoices/${inv.id}`), 200).collectionStatus, 'PAID')

    // Tudo conciliado no período: o resumo fecha.
    w = await ws()
    assert.equal(w.lines.total, 0)
    assert.include(w.summary, {
      bankClosing: '12947.50',
      bookClosing: '12947.50',
      closingDifference: '0.00',
      unreconciledLines: '0.00',
      unreconciledTransactions: '0.00',
      unexplained: '0.00',
    })

    // O extracto com linhas conciliadas não se anula (serviço e base).
    const stNow = ok(await o.importer.get(`${F}/statements/${st.id}`), 200)
    assert.equal(
      code(
        await o.importer.post(`${F}/statements/${st.id}/cancel`, {
          expectedVersion: stNow.version,
          reason: 'Importado por engano',
        })
      ),
      'STATEMENT_RECONCILED'
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_bank_statement_lines set active = false where id = ?`, [
          lineIds.get(1)!,
        ]),
      /LINE_RECONCILED/
    )
    // Conciliação e itens fixos na base.
    await assert.rejects(
      () => owner().rawQuery(`update finance_reconciliations set note = 'x' where id = ?`, [r7.id]),
      /RECONCILIATION_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`delete from finance_reconciliation_items where reconciliation_id = ?`, [
          r7.id,
        ]),
      /RECONCILIATION_ITEM_FIXED/
    )
    await assert.rejects(
      () =>
        owner().rawQuery(`update finance_reconciliations set status = 'UNDONE' where id = ?`, [
          r7.id,
        ]),
      /finance_reconciliations_values_check/
    )

    // Desfazer: com motivo, só quem gere; as linhas voltam; desfeita é fixa; o recebimento fica executado.
    const r1 = recs.find((x: any) => x.criteria.amount === '500.50')
    assert.equal(
      (
        await o.reader.post(`${R}/matches/${r1.id}/undo`, {
          expectedVersion: r1.version,
          reason: 'Erro de ligação',
        })
      ).status(),
      403
    )
    assert.include(
      codes(
        await o.reconciler.post(`${R}/matches/${r1.id}/undo`, {
          expectedVersion: r1.version,
          reason: 'x',
        })
      ),
      'REQUIRED'
    )
    const undone = ok(
      await o.reconciler.post(`${R}/matches/${r1.id}/undo`, {
        expectedVersion: r1.version,
        reason: 'Ligação a rever',
      }),
      200
    )
    assert.include(undone, { status: 'UNDONE', undoReason: 'Ligação a rever' })
    assert.equal(
      code(
        await o.reconciler.post(`${R}/matches/${r1.id}/undo`, {
          expectedVersion: undone.version,
          reason: 'Outra vez',
        })
      ),
      'INVALID_STATE'
    )
    const ru6 = ok(
      await o.reconciler.post(`${R}/matches/${r6.id}/undo`, {
        expectedVersion: r6.version,
        reason: 'Teste de desfazer',
      }),
      200
    )
    assert.equal(ru6.status, 'UNDONE')
    assert.equal(ok(await o.preparer.get(`${F}/payments/${theirs.id}`), 200).status, 'CONFIRMED')
    w = await ws()
    assert.equal(w.lines.total, 2)
    assert.equal(
      ok(await o.reader.get(`${R}/matches?accountId=${o.bk.id}&status=UNDONE`), 200).length,
      2
    )

    // Concorrência: a mesma linha e o mesmo movimento conciliados ao mesmo tempo — uma passa.
    const race = await Promise.all([
      match({ lineIds: [lineIds.get(1)], transactionIds: [m1.id] }),
      match({ lineIds: [lineIds.get(1)], transactionIds: [m1.id] }),
    ])
    assert.sameMembers(
      race.map((x) => x.status()),
      [201, 409]
    )
    // Automática em paralelo com a manual da mesma conta: sem duplicados (bloqueio da conta).
    const settlement = r6.transactions[0].id
    const race2 = await Promise.all([
      o.reconciler.post(`${R}/accounts/${o.bk.id}/auto`, {}),
      match({ lineIds: [lineIds.get(6)], transactionIds: [settlement] }),
    ])
    assert.equal(race2[0].status(), 200)
    const active = (
      await owner().rawQuery(
        `select count(*)::int as n from finance_reconciliation_items where statement_line_id = ? and active`,
        [lineIds.get(6)!]
      )
    ).rows[0].n
    assert.equal(active, 1)

    // Auditoria.
    const actions = (
      await owner().rawQuery(
        `select action, count(*)::int as n from audit_events where tenant_id = ? and action like 'finance_reconciliation.%'
          group by action order by action`,
        [o.tenant.id]
      )
    ).rows.map((x: any) => x.action)
    assert.includeMembers(actions, [
      'finance_reconciliation.auto',
      'finance_reconciliation.matched',
      'finance_reconciliation.rules_updated',
      'finance_reconciliation.undone',
    ])
  })

  test('âmbito por entidade, contas de caixa e outra empresa', async ({ client, assert }) => {
    const o = await setup(client)
    const onlyB = await member(client, o.s, 'conc_b', ['finance.reconciliation.manage'], {
      scopeType: 'LEGAL_ENTITY',
      scopeId: o.leB.id,
    })
    assert.deepEqual(
      ok(await onlyB.get(`${R}/accounts`), 200).map((a: any) => a.code),
      ['BCOB']
    )
    assert.equal((await onlyB.get(`${R}/accounts/${o.bk.id}`)).status(), 404)
    assert.equal((await onlyB.post(`${R}/accounts/${o.bk.id}/auto`, {})).status(), 404)
    assert.equal(
      (
        await onlyB.post(`${R}/matches`, { accountId: o.bk.id, lineIds: [], transactionIds: [] })
      ).status(),
      404
    )
    ok(await onlyB.get(`${R}/accounts/${o.bkB.id}`), 200)
    // Caixa: não se concilia com extractos.
    const cx = ok(
      await o.api.post(`${F}/accounts`, {
        legalEntityId: o.le.id,
        kind: 'CASH',
        code: 'CX',
        name: 'Caixa',
        currency: 'AOA',
      })
    )
    assert.equal(code(await o.reconciler.get(`${R}/accounts/${cx.id}`)), 'ACCOUNT_KIND')
    // Outra empresa: 404 e listas vazias.
    const other = await tenantWithAdmin()
    const so = await signIn(client, other.admin.email, other.tenant.id)
    const B = as(client, so)
    assert.equal((await B.get(`${R}/accounts/${o.bk.id}`)).status(), 404)
    assert.lengthOf(ok(await B.get(`${R}/accounts`), 200), 0)
    assert.lengthOf(ok(await B.get(`${R}/matches`), 200), 0)
  })
})
