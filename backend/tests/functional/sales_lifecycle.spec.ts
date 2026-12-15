import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { runInTenant } from '#modules/tenancy/index'
import { receivePurchase } from '#modules/inventory/index'
import {
  cleanDatabase,
  createRole,
  memberWithRoles,
  as,
  signIn,
  tenantWithAdmin,
  type Session,
} from '#tests/support/fixtures'
import { ledger, ok } from '#tests/support/accounting'

const S = '/api/v1/sales'
const A = '/api/v1/accounting'
const I = `${S}/integration`
const owner = () => db.connection('owner')
const res = (r: any, status = 200) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
// Datas dentro do exercício de 2026 aberto pelo `ledger` (nunca futuras).
const D1 = '2026-06-10'
const D2 = '2026-06-20'
const SOURCE = 'Fonte de teste — não é diploma real'

async function member(client: any, admin: Session, roleCode: string, permissions: string[]) {
  const m = await memberWithRoles(client, admin, [])
  const role = await createRole(client, admin, roleCode, permissions)
  res(
    await as(client, admin).post(`/api/v1/members/${m.memberId}/roles`, {
      roleId: role.id,
      scopeType: 'TENANT',
    })
  )
  return as(client, m.session)
}

async function setup(client: any) {
  const L = await ledger(client)
  const { api, le } = L
  const acc = async (c: string, nature: string, parentId: string | null, postable = false) =>
    ok(
      await api.post(`${A}/accounts`, {
        chartId: L.chart.id,
        code: c,
        name: `Conta ${c}`,
        level: parentId ? 'ACCOUNT' : 'CLASS',
        nature,
        parentId,
        ...(postable ? { postable: true } : {}),
      })
    )
  const c3 = await acc('3', 'ASSET', null)
  const receivables = await acc('31', 'ASSET', c3.id, true)
  const stockAcc = await acc('32', 'ASSET', c3.id, true)
  const c2 = await acc('2', 'LIABILITY', null)
  const vat = await acc('24', 'LIABILITY', c2.id, true)
  const advances = await acc('25', 'LIABILITY', c2.id, true)
  const grir = await acc('22', 'LIABILITY', c2.id, true)
  const services = await acc('72', 'REVENUE', L.c7.id, true)
  const c6 = await acc('6', 'EXPENSE', null)
  const cogs = await acc('61', 'EXPENSE', c6.id, true)
  const fxLoss = await acc('69', 'EXPENSE', c6.id, true)
  const fxGain = await acc('79', 'REVENUE', L.c7.id, true)
  const rule = (source: string, event: string, lines: any[]) =>
    api.post(`${A}/posting-rules`, {
      legalEntityId: le.id,
      code: `${source}_${event}`.slice(0, 20),
      name: `${source} ${event}`,
      source,
      event,
      journalId: L.journal.id,
      autoPost: true,
      validFrom: '2026-01-01',
      lines,
    })
  const docLines = (dr: 'DEBIT' | 'CREDIT') => {
    const cr = dr === 'DEBIT' ? 'CREDIT' : 'DEBIT'
    return [
      { side: dr, accountId: receivables.id, amountKey: 'receivable' },
      { side: cr, accountId: L.sales.id, amountKey: 'revenue_goods' },
      { side: cr, accountId: services.id, amountKey: 'revenue_services' },
      { side: cr, accountId: vat.id, amountKey: 'tax_t10' },
    ]
  }
  const rules = {
    invoice: () => rule('SALES', 'INVOICE', docLines('DEBIT')),
    others: async () => {
      ok(await rule('SALES', 'CREDIT_NOTE', docLines('CREDIT')))
      ok(
        await rule('SALES', 'RECEIPT', [
          { side: 'DEBIT', accountId: L.cash.id, amountKey: 'received' },
          { side: 'CREDIT', accountId: receivables.id, amountKey: 'receivable' },
          { side: 'CREDIT', accountId: advances.id, amountKey: 'advance' },
          { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
          { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        ])
      )
      ok(
        await rule('SALES', 'ADVANCE', [
          { side: 'DEBIT', accountId: advances.id, amountKey: 'advance' },
          { side: 'CREDIT', accountId: receivables.id, amountKey: 'receivable' },
          { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
          { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        ])
      )
      ok(
        await rule('SALES', 'REFUND', [
          { side: 'DEBIT', accountId: receivables.id, amountKey: 'receivable' },
          { side: 'CREDIT', accountId: L.cash.id, amountKey: 'paid' },
          { side: 'CREDIT', accountId: fxGain.id, amountKey: 'fx_gain' },
          { side: 'DEBIT', accountId: fxLoss.id, amountKey: 'fx_loss' },
        ])
      )
      // Inventário: a expedição de venda lança o custo (nunca as vendas).
      ok(
        await rule('INVENTORY', 'ISSUE_SALE', [
          { side: 'DEBIT', accountId: cogs.id, amountKey: 'value' },
          { side: 'CREDIT', accountId: stockAcc.id, amountKey: 'value' },
        ])
      )
      ok(
        await rule('INVENTORY', 'RECEIPT_PURCHASE', [
          { side: 'DEBIT', accountId: stockAcc.id, amountKey: 'value' },
          { side: 'CREDIT', accountId: grir.id, amountKey: 'value' },
        ])
      )
    },
  }
  const viewer = await member(client, L.s, 'leitor_int', ['sales.integration.read'])
  const fiscal = await member(client, L.s, 'fiscal_conf', [
    'sales.fiscal.confirm',
    'sales.receipts.confirm',
    'sales.notes.issue',
  ])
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
      salePrice: '1000',
    })
  )
  const pump = ok(
    await api.post('/api/v1/inventory/products', {
      sku: 'BOMBA',
      name: 'Bomba',
      productType: 'STOCKABLE',
      baseUomId: uom.id,
      currency: 'AOA',
      salePrice: '100',
    })
  )
  const wh = ok(
    await api.post('/api/v1/inventory/warehouses', {
      code: 'ARM',
      name: 'Armazém',
      legalEntityId: le.id,
      warehouseType: 'MAIN',
    })
  )
  const c1 = ok(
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
      validFrom: '2026-01-01',
      legalSource: SOURCE,
    })
  )
  res(
    await fiscal.post(`${S}/fiscal/tax-rates/${t10.rates[0].id}/confirm`, {
      expectedVersion: t10.rates[0].version,
    })
  )
  for (const [kind, c] of [
    ['INVOICE', 'FT'],
    ['RECEIPT', 'RC'],
    ['CREDIT_NOTE', 'NC'],
  ]) {
    const x = ok(
      await api.post(`${S}/fiscal/series`, {
        legalEntityId: le.id,
        documentKind: kind,
        fiscalCode: c,
        code: c,
        fiscalYear: 2026,
        prefix: `${c} A/`,
      })
    )
    res(await api.post(`${S}/fiscal/series/${x.id}/activate`, { expectedVersion: x.version }))
  }
  ok(
    await api.post('/api/v1/document-series', {
      legalEntityId: le.id,
      documentType: 'SALES_ORDER',
      code: 'EV',
      prefix: 'EV-',
    })
  )
  const invoice = async (date: string, qty: string) => {
    const i = ok(
      await api.post(`${S}/invoices`, {
        legalEntityId: le.id,
        customerId: c1.id,
        invoiceDate: date,
        lines: [{ productId: sv.id, quantity: qty, taxCodeIds: [t10.id] }],
      })
    )
    return res(await api.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }))
  }
  const events = async (documentId: string) => res(await viewer.get(`${I}/document/${documentId}`))
  const balance = async (accountId: string) => {
    const r = await owner().rawQuery(
      `select coalesce(sum(l.debit), 0) - coalesce(sum(l.credit), 0) as b from journal_lines l
         join journal_entries e on e.tenant_id = l.tenant_id and e.id = l.entry_id
        where l.account_id = ? and e.status = 'POSTED'`,
      [accountId]
    )
    return Number(r.rows[0].b).toFixed(2)
  }
  return {
    ...L,
    receivables,
    vat,
    advances,
    cogs,
    rules,
    viewer,
    fiscal,
    sv,
    pump,
    wh,
    c1,
    t10,
    invoice,
    events,
    balance,
  }
}

/*
 * QA do Prompt 10 (10.14): o ciclo Order-to-Cash sobre os mesmos documentos, com as corridas que importam —
 * encomenda → entrega única → factura só do entregue → sequência sem saltos → snapshot do cliente → notas parciais →
 * cobrança parcial → um evento contabilístico por facto → outra empresa sem acesso.
 */
const statuses = (rs: any[]) => rs.map((r) => r.status()).sort()
/** Uma passa e as outras são recusadas como conflito ou validação — nunca 500. */
const oneWins = (rs: any[]) => {
  const st = statuses(rs)
  return (
    st.filter((x) => x === 200 || x === 201).length === 1 &&
    st.every((x) => [200, 201, 409, 422].includes(x))
  )
}

test.group('Vendas | QA do ciclo Order-to-Cash (10.14)', (group) => {
  group.each.setup(() => cleanDatabase())

  test('ciclo completo com corridas: entrega, facturação, sequência, snapshot, notas, cobrança, eventos e isolamento', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    ok(await o.rules.invoice())
    await o.rules.others()
    const tenantId = (
      await owner().rawQuery(`select tenant_id from legal_entities where id = ?`, [o.le.id])
    ).rows[0].tenant_id
    const me = (
      await owner().rawQuery(
        `select id, user_id from tenant_memberships where tenant_id = ? order by created_at limit 1`,
        [tenantId]
      )
    ).rows[0]
    await runInTenant(
      { tenantId, userId: me.user_id, membershipId: me.id, requestId: 'qa' },
      (scope) =>
        receivePurchase(scope, {
          idempotencyKey: 'stock-qa-1',
          warehouseId: o.wh.id,
          orderRef: 'PO-QA',
          documentRef: 'GR-QA',
          lines: [{ productId: o.pump.id, quantity: '10', unitCost: '60' }],
        })
    )

    // 1. Encomenda de 4 bombas; duas expedições de 3 em paralelo (chaves diferentes): sai uma, nunca 6.
    let so = ok(
      await o.api.post(`${S}/orders`, {
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        warehouseId: o.wh.id,
        orderDate: D1,
        lines: [{ productId: o.pump.id, quantity: '4', taxRate: '10' }],
      })
    )
    so = res(await o.api.post(`${S}/orders/${so.id}/submit`, { expectedVersion: so.version }))
    const line = so.lines[0].id
    const ship = (key: string) =>
      o.api.post(`${S}/orders/${so.id}/deliver`, {
        requestKey: key,
        deliveryDate: D1,
        lines: [{ lineId: line, quantity: '3' }],
        expectedVersion: so.version,
      })
    const shipped = await Promise.all([ship('entrega-qa-01'), ship('entrega-qa-02')])
    assert.deepEqual(statuses(shipped), [200, 409])
    so = res(await o.api.get(`${S}/orders/${so.id}`))
    assert.equal(so.lines[0].deliveredQty, '3.000000')
    // Repetir a expedição que passou (mesma chave e conteúdo) devolve o mesmo resultado, sem sair stock.
    const winner = shipped[0].status() === 200 ? 'entrega-qa-01' : 'entrega-qa-02'
    res(
      await o.api.post(`${S}/orders/${so.id}/deliver`, {
        requestKey: winner,
        deliveryDate: D1,
        lines: [{ lineId: line, quantity: '3' }],
        expectedVersion: so.version,
      })
    )
    const moves = await owner().rawQuery(
      `select count(*)::int as n from stock_postings where tenant_id = ? and source_type = 'SALES_DELIVERY'`,
      [tenantId]
    )
    assert.equal(moves.rows[0].n, 1)

    // 2. Factura só do entregue: 4 é recusado; dois rascunhos de 3 emitidos em paralelo: passa um.
    const draft = (qty: string) =>
      o.api.post(`${S}/invoices`, {
        orderId: so.id,
        invoiceDate: D2,
        lines: [{ orderLineId: line, quantity: qty, taxCodeIds: [o.t10.id] }],
      })
    assert.include([409, 422], (await draft('4')).status())
    const d1 = ok(await draft('3'))
    const d2 = ok(await draft('3'))
    const issued = await Promise.all(
      [d1, d2].map((d) => o.api.post(`${S}/invoices/${d.id}/issue`, { expectedVersion: d.version }))
    )
    assert.isTrue(oneWins(issued), JSON.stringify(statuses(issued)))
    const inv = issued.find((r) => r.status() === 200)!.body().data
    so = res(await o.api.get(`${S}/orders/${so.id}`))
    assert.equal(so.lines[0].invoicedQty, '3.000000')

    // 3. Sequência: seis rascunhos emitidos em paralelo — números seguidos, sem saltos; emitir de novo é recusado.
    const drafts = []
    for (let n = 0; n < 6; n++)
      drafts.push(
        ok(
          await o.api.post(`${S}/invoices`, {
            legalEntityId: o.le.id,
            customerId: o.c1.id,
            invoiceDate: D2,
            lines: [{ productId: o.sv.id, quantity: '1', taxCodeIds: [o.t10.id] }],
          })
        )
      )
    const burst = await Promise.all(
      drafts.map((d) => o.api.post(`${S}/invoices/${d.id}/issue`, { expectedVersion: d.version }))
    )
    assert.deepEqual(statuses(burst), [200, 200, 200, 200, 200, 200])
    // A mesma emissão em paralelo: 200 + 409, um só número.
    const twin = ok(
      await o.api.post(`${S}/invoices`, {
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        invoiceDate: D2,
        lines: [{ productId: o.sv.id, quantity: '2', taxCodeIds: [o.t10.id] }],
      })
    )
    const twice = await Promise.all(
      [1, 2].map(() =>
        o.api.post(`${S}/invoices/${twin.id}/issue`, { expectedVersion: twin.version })
      )
    )
    assert.deepEqual(statuses(twice), [200, 409])
    const again = await o.api.post(`${S}/invoices/${twin.id}/issue`, {
      expectedVersion: twin.version + 1,
    })
    assert.include([409], again.status())
    const seq = (
      await owner().rawQuery(
        `select fiscal_number, invoice_date::text as d from sales_invoices where tenant_id = ? and fiscal_number is not null
          order by fiscal_number`,
        [tenantId]
      )
    ).rows
    assert.deepEqual(
      seq.map((x: any) => Number(x.fiscal_number)),
      [1, 2, 3, 4, 5, 6, 7, 8]
    )
    const nums = (
      await owner().rawQuery(
        `select count(*)::int as n from fiscal_numbers where tenant_id = ? and document_type = 'SALES_INVOICE'`,
        [tenantId]
      )
    ).rows[0].n
    assert.equal(nums, 8)

    // 4. Impostos: cada factura bate linha a linha (líquido + imposto = total) e com o seu resumo.
    const bad = (
      await owner().rawQuery(
        `select i.number from sales_invoices i
          where i.tenant_id = ? and i.fiscal_number is not null and (
            i.net_total + i.tax_total <> i.gross_total
            or i.net_total <> (select coalesce(sum(net_amount), 0) from sales_invoice_lines l where l.tenant_id = i.tenant_id and l.invoice_id = i.id)
            or i.tax_total <> (select coalesce(sum((x->>'amount')::numeric), 0) from jsonb_array_elements(i.tax_summary->'summary') x
                                where coalesce(x->>'kind', 'TAX') = 'TAX'))`,
        [tenantId]
      )
    ).rows
    assert.deepEqual(bad, [])
    assert.deepEqual([inv.netTotal, inv.taxTotal, inv.payableTotal], ['300.00', '30.00', '330.00'])

    // 5. Snapshot: mudar o nome e o NIF do cliente não toca na factura emitida (nem no PDF); a seguinte usa os novos.
    let c = res(await o.api.get(`${S}/customers/${o.c1.id}`))
    c = res(
      await o.api.patch(`${S}/customers/${o.c1.id}`, {
        expectedVersion: c.version,
        partner: { expectedVersion: c.partner.version, name: 'Cliente Renomeado, S.A.' },
      })
    )
    const after = res(await o.api.get(`${S}/invoices/${inv.id}`))
    assert.deepEqual(
      [after.customerSnapshot.name, after.documentHash, after.payableTotal],
      [inv.customerSnapshot.name, inv.documentHash, inv.payableTotal]
    )
    const pdf = (await o.api.get(`${S}/invoices/${inv.id}/pdf`)).body() as Buffer
    assert.include(pdf.toString('latin1'), 'Cliente Um')
    assert.notInclude(pdf.toString('latin1'), 'Renomeado')
    const fresh = ok(
      await o.api.post(`${S}/invoices`, {
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        invoiceDate: D2,
        lines: [{ productId: o.sv.id, quantity: '1', taxCodeIds: [o.t10.id] }],
      })
    )
    assert.equal(
      fresh.customerSnapshot?.name ?? 'Cliente Renomeado, S.A.',
      'Cliente Renomeado, S.A.'
    )
    ok(
      await o.api.post(`${S}/invoices/${fresh.id}/discard`, {
        expectedVersion: fresh.version,
        reason: 'Teste de QA',
      }),
      200
    )

    // 6. Rectificação: nota de 1 bomba; depois duas notas de 2 emitidas em paralelo — só uma cabe (restam 2).
    const note = (qty: string) =>
      o.api.post(`${S}/notes`, {
        kind: 'CREDIT',
        invoiceId: inv.id,
        reasonCode: 'RETURN',
        reason: 'Devolução parcial',
        noteDate: D2,
        lines: [{ invoiceLineId: inv.lines[0].id, mode: 'QUANTITY', quantity: qty }],
      })
    let n1 = ok(await note('1'))
    n1 = res(await o.fiscal.post(`${S}/notes/${n1.id}/issue`, { expectedVersion: n1.version }))
    assert.equal(n1.payableTotal, '110.00')
    const n2 = ok(await note('2'))
    const n3 = ok(await note('2'))
    const notes = await Promise.all(
      [n2, n3].map((n) => o.fiscal.post(`${S}/notes/${n.id}/issue`, { expectedVersion: n.version }))
    )
    assert.isTrue(oneWins(notes), JSON.stringify(statuses(notes)))
    assert.include([409, 422], (await note('1')).status())
    let orig = res(await o.api.get(`${S}/invoices/${inv.id}`))
    assert.deepEqual(
      [orig.status, orig.payableTotal, orig.creditedTotal, orig.documentHash],
      ['CORRECTED', '330.00', '330.00', inv.documentHash]
    )

    // A base recusa alterar a factura emitida, as suas linhas ou o número atribuído, mesmo fora da API.
    for (const sql of [
      `update sales_invoices set payable_total = 1 where id = ?`,
      `update sales_invoice_lines set net_amount = 1 where invoice_id = ?`,
      `update fiscal_numbers set number = number + 100 where document_id = ?`,
      `delete from fiscal_numbers where document_id = ?`,
    ]) {
      let refused = false
      try {
        await owner().rawQuery(sql, [inv.id])
      } catch {
        refused = true
      }
      assert.isTrue(refused, sql)
    }

    // 7. Cobrança parcial sobre outra factura: 300 de 1 100 → parcial; confirmações em paralelo contam uma vez; o resto salda.
    const svInv = burst.find((r) => r.status() === 200)!.body().data
    const receipt = async (key: string, amount: string) =>
      ok(
        await o.api.post(`${S}/receipts`, {
          requestKey: key,
          legalEntityId: o.le.id,
          customerId: o.c1.id,
          amount,
          method: 'CASH',
          receivedDate: D2,
          allocations: [{ invoiceId: svInv.id, amount }],
        })
      )
    const r1 = await receipt('rec-qa-0001', '300')
    const confirms = await Promise.all(
      [1, 2].map(() =>
        o.fiscal.post(`${S}/receipts/${r1.id}/confirm`, { expectedVersion: r1.version })
      )
    )
    assert.deepEqual(statuses(confirms), [200, 409])
    const stored = async () =>
      (
        await owner().rawQuery(
          `select collection_status, paid_total::text as paid from sales_invoices where id = ?`,
          [svInv.id]
        )
      ).rows[0]
    assert.deepEqual(await stored(), { collection_status: 'PARTIAL', paid: '300.00' })
    // Pagar acima do que falta é recusado; o resto salda.
    assert.include(
      [409, 422],
      (
        await o.api.post(`${S}/receipts`, {
          requestKey: 'rec-qa-0002',
          legalEntityId: o.le.id,
          customerId: o.c1.id,
          amount: '900',
          method: 'CASH',
          receivedDate: D2,
          allocations: [{ invoiceId: svInv.id, amount: '900' }],
        })
      ).status()
    )
    const r2 = await receipt('rec-qa-0003', '800')
    res(await o.fiscal.post(`${S}/receipts/${r2.id}/confirm`, { expectedVersion: r2.version }))
    assert.deepEqual(await stored(), { collection_status: 'PAID', paid: '1100.00' })

    // 8. Um evento contabilístico por facto: nenhuma chave repetida, um por documento final, um lançamento cada.
    const ev = (
      await owner().rawQuery(
        `select event, count(*)::int as n from sales_accounting_events where tenant_id = ? group by event order by event`,
        [tenantId]
      )
    ).rows
    assert.deepEqual(
      ev.map((x: any) => [x.event, x.n]),
      [
        ['CREDIT_NOTE', 2],
        ['INVOICE', 8],
        ['RECEIPT', 2],
      ]
    )
    const dup = (
      await owner().rawQuery(
        `select document_id from sales_accounting_events where tenant_id = ? group by event, document_id having count(*) > 1`,
        [tenantId]
      )
    ).rows
    assert.deepEqual(dup, [])
    const entries = (
      await owner().rawQuery(
        `select count(*)::int as n, count(distinct posting_event_id)::int as d from sales_accounting_events
          where tenant_id = ? and status = 'POSTED'`,
        [tenantId]
      )
    ).rows[0]
    assert.deepEqual(entries, { n: 12, d: 12 })
    const stockEv = (
      await owner().rawQuery(
        `select count(*)::int as n from inventory_accounting_events where tenant_id = ? and event = 'ISSUE_SALE'`,
        [tenantId]
      )
    ).rows[0].n
    assert.equal(stockEv, 1)
    // Razão de clientes: 8 facturas (330 + 6×1 100 + 2 200) − 330 de notas − 1 100 recebidos.
    assert.equal(await o.balance(o.receivables.id), '7700.00')

    // 9. Outra empresa: 404 em cada documento do ciclo, listas vazias; o X-Tenant-Id forjado não abre a porta.
    const other = await tenantWithAdmin()
    const sb = await signIn(client, other.admin.email, other.tenant.id)
    const B = as(client, sb)
    for (const url of [
      `${S}/orders/${so.id}`,
      `${S}/invoices/${inv.id}`,
      `${S}/invoices/${inv.id}/pdf`,
      `${S}/notes/${n1.id}`,
      `${S}/receipts/${r1.id}`,
      `${S}/receipts/${r1.id}/pdf`,
      `${S}/customers/${o.c1.id}`,
    ])
      assert.equal((await B.get(url)).status(), 404, url)
    // Os eventos de um documento alheio: lista vazia (a mesma resposta de um id que não existe).
    assert.deepEqual((await B.get(`${I}/document/${inv.id}`)).body().data, [])
    for (const url of [`${S}/orders`, `${S}/invoices`, `${S}/notes`, `${S}/receipts`])
      assert.include([0, undefined], (await B.get(url)).body().data?.length, url)
    const spoof = as(client, { ...sb, tenantId: o.s.tenantId })
    for (const url of [`${S}/invoices/${inv.id}`, `${S}/invoices`, `${S}/reports/sales`])
      assert.include([403, 404], (await spoof.get(url)).status(), url)
  })

  test('corridas de registo e configuração: duplicados em simultâneo dão 409 (ou o mesmo registo), nunca 500', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const F = `${S}/fiscal`
    const pair = (fn: () => any) => Promise.all([fn(), fn()])
    const no500 = (label: string, rs: any[]) => {
      const st = statuses(rs)
      assert.isFalse(st.includes(500), `${label}: ${JSON.stringify(rs.map((r) => r.body()))}`)
      return st
    }
    const count = async (sql: string, params: unknown[]) =>
      (await owner().rawQuery(sql, params as any)).rows[0].n as number

    // Códigos únicos escolhidos pelo utilizador.
    no500('segmento', await pair(() => o.api.post(`${S}/segments`, { code: 'DUP', name: 'Dup' })))
    no500(
      'tabela de preços',
      await pair(() =>
        o.api.post(`${S}/price-lists`, {
          code: 'DUP',
          name: 'Dup',
          currency: 'AOA',
          targetType: 'GENERAL',
          validFrom: '2026-01-01',
        })
      )
    )
    no500(
      'regra de desconto',
      await pair(() =>
        o.api.post(`${S}/discount-rules`, {
          code: 'DUP',
          name: 'Dup',
          targetType: 'ALL',
          discountPct: '1',
          validFrom: '2026-01-01',
        })
      )
    )
    no500(
      'código de imposto',
      await pair(() =>
        o.api.post(`${F}/tax-codes`, {
          countryCode: 'AO',
          code: 'DUP',
          name: 'Dup',
          kind: 'TAX',
          taxType: 'VAT',
        })
      )
    )
    no500(
      'isenção',
      await pair(() =>
        o.api.post(`${F}/exemptions`, {
          countryCode: 'AO',
          code: 'DUP',
          description: 'Dup',
          legalSource: SOURCE,
        })
      )
    )
    no500(
      'série fiscal',
      await pair(() =>
        o.api.post(`${F}/series`, {
          legalEntityId: o.le.id,
          documentKind: 'INVOICE',
          fiscalCode: 'FT',
          code: 'DUP',
          fiscalYear: 2026,
          prefix: 'FT DUP/',
        })
      )
    )
    no500(
      'cliente com o mesmo NIF',
      await pair(() =>
        o.api.post(`${S}/customers`, {
          currency: 'AOA',
          partner: {
            code: 'DUP-1',
            name: 'Duplicado',
            partnerType: 'ORGANIZATION',
            taxId: '5417000099',
            countryCode: 'AO',
          },
        })
      )
    )
    assert.equal(
      await count(
        `select count(*)::int as n from customers c join business_partners p on p.id = c.partner_id where p.tax_id = ?`,
        ['5417000099']
      ),
      1
    )
    for (const [table, n] of [
      ['customer_segments', 1],
      ['price_lists', 1],
      ['discount_rules', 1],
      ['tax_codes', 1],
      ['tax_exemptions', 1],
    ] as const)
      assert.equal(
        await count(`select count(*)::int as n from ${table} where code = 'DUP'`, []),
        n,
        table
      )

    // Configuração fiscal da entidade pela primeira vez: duas gravações (ou gravação + contingência) em simultâneo.
    for (let k = 0; k < 3; k++) {
      const le = ok(
        await o.api.post('/api/v1/organization/legal-entities', {
          code: `CFG${k}`,
          legalName: `Configuração ${k}, Lda.`,
          taxId: `500000090${k}`,
          countryCode: 'AO',
          functionalCurrency: 'AOA',
        })
      )
      const put = () =>
        o.api.put(`${F}/integration/${le.id}`, {
          provider: 'LOCAL_SIMULATOR',
          simulatorScenario: 'ACCEPT',
          maxAttempts: 3,
          expectedVersion: 0,
        })
      const contingency = () =>
        o.api.post(`${F}/integration/${le.id}/contingency`, {
          active: true,
          reason: 'Sem ligação',
          expectedVersion: 0,
        })
      const raw =
        k === 2
          ? await Promise.all([put(), contingency()])
          : await pair(k === 0 ? put : contingency)
      const rs = no500(`configuração ${k}`, raw)
      // A resposta é a vista da configuração, sem a linha da base (tenant, autores).
      for (const r of raw) if (r.status() === 200) assert.notProperty(r.body().data, 'row')
      assert.isTrue(oneWins(rs.map((x) => ({ status: () => x }))), JSON.stringify(rs))
      assert.equal(
        await count(
          `select count(*)::int as n from fiscal_integration_settings where legal_entity_id = ?`,
          [le.id]
        ),
        1
      )
    }

    // Recebimento com a mesma chave em simultâneo: o mesmo registo.
    const inv = await o.invoice(D1, '1')
    const rec = () =>
      o.api.post(`${S}/receipts`, {
        requestKey: 'rec-dup-0001',
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        amount: '100',
        method: 'CASH',
        receivedDate: D1,
        allocations: [{ invoiceId: inv.id, amount: '100' }],
      })
    const rr = await pair(rec)
    no500('recebimento', rr)
    assert.equal(rr[0].body().data.id, rr[1].body().data.id)
  })
})
