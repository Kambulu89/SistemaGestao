import { test } from '@japa/runner'
import { ApiRequest } from '@japa/api-client'
import db from '@adonisjs/lucid/services/db'
import { crc32, deflateSync, inflateRawSync } from 'node:zlib'
import { runInTenant } from '#modules/tenancy/index'
import { receivePurchase } from '#modules/inventory/index'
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
const N = `${S}/notes`
const R = `${S}/reports`
const owner = () => db.connection('owner')
const ok = (r: any, status = 201) => {
  if (r.status() !== status) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
  return r.body().data
}
const code = (r: any) => r.body().error?.code
const today = () => new Date().toISOString().slice(0, 10)
// Valores fiscais ilustrativos de teste, não taxas legais.
const SOURCE = 'Fonte de teste — não é diploma real'
/** PNG 1x1 RGB válido (logótipo de teste). */
function png() {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, 200, 30, 30]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const raw = (r: any): Buffer => {
  const b = r.response?.body ?? r.body()
  return Buffer.isBuffer(b) ? b : Buffer.from(r.text(), 'latin1')
}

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
  const le = ok(
    await api.post('/api/v1/organization/legal-entities', {
      code: 'LEA',
      legalName: 'Entidade A, Lda.',
      taxId: '5000000931',
      countryCode: 'AO',
      functionalCurrency: 'AOA',
    })
  )
  const leB = ok(
    await api.post('/api/v1/organization/legal-entities', {
      code: 'LEB',
      legalName: 'Entidade B, Lda.',
      taxId: '5000000932',
      countryCode: 'AO',
      functionalCurrency: 'AOA',
    })
  )
  const preparer = await member(client, s, 'notas', ['sales.notes.manage', 'sales.notes.issue'])
  const issuer = await member(client, s, 'emissor_notas', ['sales.notes.issue'])
  const clerk = await member(client, s, 'cobranca', ['sales.receipts.manage', 'sales.notes.read'])
  const treasurer = await member(client, s, 'tesouraria', ['sales.receipts.confirm'])
  const confirmer = await member(client, s, 'fiscal_conf', ['sales.fiscal.confirm'])
  const wh = ok(
    await api.post('/api/v1/inventory/warehouses', {
      code: 'ARM',
      name: 'Armazém',
      legalEntityId: le.id,
      warehouseType: 'MAIN',
    })
  )
  const uom = ok(
    await api.post('/api/v1/inventory/settings/uoms', {
      code: 'UN',
      name: 'Unidade',
      category: 'UNIT',
    })
  )
  const p = ok(
    await api.post('/api/v1/inventory/products', {
      sku: 'BOMBA',
      name: 'Bomba',
      productType: 'STOCKABLE',
      baseUomId: uom.id,
      currency: 'AOA',
      salePrice: '100',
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
    await confirmer.post(`${S}/fiscal/tax-rates/${t10.rates[0].id}/confirm`, {
      expectedVersion: t10.rates[0].version,
    }),
    200
  )
  for (const [kind, c, prefix] of [
    ['INVOICE', 'FT', 'FT A/'],
    ['RECEIPT', 'RC', 'RC A/'],
    ['CREDIT_NOTE', 'NC', 'NC A/'],
    ['DEBIT_NOTE', 'ND', 'ND A/'],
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
  ok(
    await api.post('/api/v1/document-series', {
      legalEntityId: le.id,
      documentType: 'SALES_ORDER',
      code: 'EV',
      prefix: 'EV-',
    })
  )
  const me = (
    await owner().rawQuery(
      `select m.id, m.user_id from tenant_memberships m join users u on u.id = m.user_id where m.tenant_id = ? and u.email = ?`,
      [tenant.id, admin.email]
    )
  ).rows[0]
  await runInTenant(
    { tenantId: tenant.id, userId: me.user_id, membershipId: me.id, requestId: 'teste' },
    (scope) =>
      receivePurchase(scope, {
        idempotencyKey: 'stock-inicial-1',
        warehouseId: wh.id,
        orderRef: 'PO-1',
        documentRef: 'GR-1',
        lines: [{ productId: p.id, quantity: '10', unitCost: '50' }],
      })
  )
  // Factura de serviços emitida: qty × 500 + 10 %.
  const invoice = async (qty: string) => {
    let i = ok(
      await api.post(`${S}/invoices`, {
        legalEntityId: le.id,
        customerId: c1.id,
        invoiceDate: today(),
        lines: [{ productId: sv.id, quantity: qty, taxCodeIds: [t10.id] }],
      })
    )
    i = ok(await api.post(`${S}/invoices/${i.id}/issue`, { expectedVersion: i.version }), 200)
    return i
  }
  return {
    tenant,
    s,
    api,
    le,
    leB,
    wh,
    p,
    sv,
    c1,
    t10,
    preparer,
    issuer,
    clerk,
    treasurer,
    invoice,
  }
}

test.group('Vendas | PDF dos documentos e relatórios (10.13)', (group) => {
  group.each.setup(() => cleanDatabase())
  // O Excel é binário: sem este parser o cliente de teste descodificava-o como texto.
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  group.setup(() => {
    ApiRequest.addParser(XLSX, (res: any, done: any) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => done(null, Buffer.concat(chunks)))
    })
    return () => ApiRequest.removeParser(XLSX)
  })

  test('PDF só de documentos finalizados, com a permissão de leitura do documento', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const a = await o.invoice('2') // 1 100,00
    let r = await o.api.get(`${S}/invoices/${a.id}/pdf`)
    assert.equal(r.status(), 200)
    assert.equal(r.header('content-type'), 'application/pdf')
    assert.equal(r.header('x-content-type-options'), 'nosniff')
    assert.include(
      r.header('content-disposition'),
      `filename="FT_A_1.pdf"; filename*=UTF-8''FT_A_1.pdf`
    )
    const pdf = raw(r).toString('latin1')
    assert.isTrue(pdf.startsWith('%PDF-1.4'))
    assert.include(pdf, 'FT A/1')
    assert.include(pdf, 'NIF 5000000931')
    assert.include(pdf, 'NIF 5417000071')
    assert.include(pdf, 'SIMULA')
    assert.notInclude(pdf, '/Subtype /Image')
    // Com o logótipo da empresa (PNG), o PDF embebe-o.
    const up = await client
      .post('/api/v1/attachments')
      .header('cookie', o.s.cookie)
      .header('x-xsrf-token', o.s.xsrf)
      .header('x-tenant-id', o.s.tenantId)
      .field('subjectType', 'tenant_profile')
      .field('subjectId', o.tenant.id)
      .file('file', png(), { filename: 'logo.png' })
    up.assertStatus(201)
    const profile = ok(await o.api.get('/api/v1/company/profile'), 200)
    ok(
      await o.api.put('/api/v1/company/profile', {
        expectedVersion: profile.version,
        logoAttachmentId: up.body().data.id,
      }),
      200
    )
    const withLogo = raw(await o.api.get(`${S}/invoices/${a.id}/pdf`)).toString('latin1')
    assert.include(withLogo, '/Subtype /Image /Width 1 /Height 1')
    // Rascunho não é documento.
    const draft = ok(
      await o.api.post(`${S}/invoices`, {
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        invoiceDate: today(),
        lines: [{ productId: o.sv.id, quantity: '1', taxCodeIds: [o.t10.id] }],
      })
    )
    r = await o.api.get(`${S}/invoices/${draft.id}/pdf`)
    assert.deepEqual([r.status(), code(r)], [409, 'NOT_ISSUED'])
    // Sem leitura de facturas: não existe; identificador inválido também não.
    assert.equal((await o.treasurer.get(`${S}/invoices/${a.id}/pdf`)).status(), 404)
    assert.equal((await o.api.get(`${S}/invoices/nao-e-uuid/pdf`)).status(), 404)

    // Nota de crédito emitida: referência à factura e motivo.
    let nc = ok(
      await o.preparer.post(N, {
        kind: 'CREDIT',
        invoiceId: a.id,
        reasonCode: 'DAMAGE',
        reason: 'Instalação incompleta',
        noteDate: today(),
        lines: [{ invoiceLineId: a.lines[0].id, mode: 'QUANTITY', quantity: '1' }],
      })
    )
    assert.equal((await o.clerk.get(`${N}/${nc.id}/pdf`)).status(), 409)
    nc = ok(await o.issuer.post(`${N}/${nc.id}/issue`, { expectedVersion: nc.version }), 200)
    r = await o.clerk.get(`${N}/${nc.id}/pdf`)
    assert.equal(r.status(), 200)
    const npdf = raw(r).toString('latin1')
    assert.include(npdf, 'NC A/1')
    assert.include(npdf, 'factura FT A/1')
    assert.include(npdf, 'DAMAGE')

    // Recibo: pendente não se imprime; confirmado sim.
    const b = await o.invoice('1') // 550,00
    let rc = ok(
      await o.clerk.post(`${S}/receipts`, {
        requestKey: 'rec-pdf-0001',
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        amount: '600',
        method: 'CASH',
        receivedDate: today(),
        allocations: [{ invoiceId: b.id, amount: '550' }],
      })
    )
    assert.equal(code(await o.clerk.get(`${S}/receipts/${rc.id}/pdf`)), 'NOT_ISSUED')
    rc = ok(
      await o.treasurer.post(`${S}/receipts/${rc.id}/confirm`, { expectedVersion: rc.version }),
      200
    )
    r = await o.clerk.get(`${S}/receipts/${rc.id}/pdf`)
    assert.equal(r.status(), 200)
    const rpdf = raw(r).toString('latin1')
    assert.include(rpdf, rc.number)
    assert.include(rpdf, 'FT A/2')
    assert.include(rpdf, 'Adiantamento')
  })

  test('relatórios: vendas, dívidas, impostos, notas, recebimentos e comunicação fiscal; exportação auditada', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    const a = await o.invoice('2') // 1 000 + 100
    const b = await o.invoice('1') // 500 + 50
    let nc = ok(
      await o.preparer.post(N, {
        kind: 'CREDIT',
        invoiceId: a.id,
        reasonCode: 'DAMAGE',
        reason: 'Instalação incompleta',
        noteDate: today(),
        lines: [{ invoiceLineId: a.lines[0].id, mode: 'QUANTITY', quantity: '1' }],
      })
    )
    nc = ok(await o.issuer.post(`${N}/${nc.id}/issue`, { expectedVersion: nc.version }), 200)
    let rc = ok(
      await o.clerk.post(`${S}/receipts`, {
        requestKey: 'rec-rep-0001',
        legalEntityId: o.le.id,
        customerId: o.c1.id,
        amount: '550',
        method: 'CASH',
        receivedDate: today(),
        allocations: [{ invoiceId: b.id, amount: '550' }],
      })
    )
    rc = ok(
      await o.treasurer.post(`${S}/receipts/${rc.id}/confirm`, { expectedVersion: rc.version }),
      200
    )
    const reader = await member(client, o.s, 'relatorios', ['sales.reports.read'])
    const q = `from=${today().slice(0, 8)}01&to=${today()}`

    const opts = ok(await reader.get(`${R}/options`), 200)
    assert.sameMembers(
      opts.legalEntities.map((l: any) => l.code),
      ['LEA', 'LEB']
    )
    assert.lengthOf(opts.kinds, 6)

    const sales = ok(await reader.get(`${R}/sales?${q}`), 200)
    assert.deepEqual(
      sales.rows.map((x: any) => [x.number, x.gross, x.customerTaxId, x.mode]),
      [
        ['FT A/1', '1100.00', '5417000071', 'Simulação'],
        ['FT A/2', '550.00', '5417000071', 'Simulação'],
      ]
    )
    assert.deepEqual(sales.totals, { funcional: { functionalGross: '1650.00' } })

    // Dívidas: só a primeira factura, 1 100 − 550 creditados.
    const debts = ok(await reader.get(`${R}/debts?${q}`), 200)
    assert.deepEqual(
      debts.rows.map((x: any) => [x.number, x.open, x.bucket]),
      [['FT A/1', '550.00', 'Não vencido']]
    )

    // Impostos: (1 000 + 500 − 500) de base e (100 + 50 − 50) de imposto; três documentos.
    const vat = ok(await reader.get(`${R}/vat?${q}`), 200)
    assert.deepEqual(
      vat.rows.map((x: any) => [x.legalEntity, x.code, x.rate, x.documents, x.base, x.amount]),
      [['LEA', 'T10', '10.0000', '3', '1000.00', '100.00']]
    )
    assert.deepEqual(vat.totals, { AOA: { base: '1000.00', amount: '100.00' } })

    const notes = ok(await reader.get(`${R}/notes?${q}`), 200)
    assert.deepEqual(
      notes.rows.map((x: any) => [x.number, x.invoice, x.payable, x.applied]),
      [['NC A/1', 'FT A/1', '550.00', '550.00']]
    )
    const receipts = ok(await reader.get(`${R}/receipts?${q}`), 200)
    assert.deepEqual(
      receipts.rows.map((x: any) => [x.number, x.kind, x.amount, x.allocated]),
      [[rc.number, 'Recibo', '550.00', '550.00']]
    )
    const fiscal = ok(await reader.get(`${R}/fiscal?${q}`), 200)
    assert.isArray(fiscal.rows)

    // Período sem documentos e filtro da outra entidade: vazio.
    assert.lengthOf(ok(await reader.get(`${R}/sales?from=2020-01-01&to=2020-01-31`), 200).rows, 0)
    assert.lengthOf(ok(await reader.get(`${R}/sales?${q}&legalEntityId=${o.leB.id}`), 200).rows, 0)

    // CSV e Excel: ficheiros descarregáveis; a exportação fica na auditoria.
    let r = await reader.get(`${R}/vat?${q}&format=csv`)
    assert.equal(r.status(), 200)
    assert.include(r.header('content-type'), 'text/csv')
    assert.include(r.header('content-disposition'), `vendas-vat-`)
    const csv: string = r.text()
    assert.include(csv, 'Entidade;Código;Natureza')
    assert.include(csv, 'LEA;T10;Imposto;10,0000;;3;1000,00;100,00;AOA')
    r = await reader.get(`${R}/sales?${q}&format=xlsx`)
    assert.equal(r.status(), 200)
    assert.include(r.header('content-type'), 'spreadsheetml')
    const zip = raw(r)
    assert.equal(zip.subarray(0, 2).toString('latin1'), 'PK')
    // Primeiro ficheiro do ZIP: tipos de conteúdo.
    const nameLen = zip.readUInt16LE(26)
    assert.equal(zip.subarray(30, 30 + nameLen).toString(), '[Content_Types].xml')
    const size = zip.readUInt32LE(18)
    assert.include(
      inflateRawSync(zip.subarray(30 + nameLen, 30 + nameLen + size)).toString(),
      'spreadsheetml'
    )
    const audits = (
      await owner().rawQuery(
        `select metadata from audit_events where tenant_id = ? and action = 'sales.report.exported' order by occurred_at`,
        [o.tenant.id]
      )
    ).rows
    assert.deepEqual(
      audits.map((x: any) => [x.metadata.kind, x.metadata.format, x.metadata.rows]),
      [
        ['vat', 'csv', 1],
        ['sales', 'xlsx', 2],
      ]
    )

    // Validações: tipo desconhecido, período invertido ou longo demais.
    assert.equal((await reader.get(`${R}/outro`)).status(), 422)
    assert.equal((await reader.get(`${R}/sales?from=2026-02-01&to=2026-01-01`)).status(), 422)
    assert.equal((await reader.get(`${R}/sales?from=2020-01-01&to=2026-01-01`)).status(), 422)
    assert.equal((await reader.get(`${R}/sales?format=pdf`)).status(), 422)
  })

  test('relatórios no âmbito da entidade legal; sem permissão não há relatórios', async ({
    client,
    assert,
  }) => {
    const o = await setup(client)
    await o.invoice('1')
    const m = await memberWithRoles(client, o.s, [])
    const role = await createRole(client, o.s, 'rel_leb', ['sales.reports.read'])
    ok(
      await o.api.post(`/api/v1/members/${m.memberId}/roles`, {
        roleId: role.id,
        scopeType: 'LEGAL_ENTITY',
        scopeId: o.leB.id,
      }),
      200
    )
    const onlyB = as(client, m.session)
    const opts = ok(await onlyB.get(`${R}/options`), 200)
    assert.deepEqual(
      opts.legalEntities.map((l: any) => l.code),
      ['LEB']
    )
    assert.lengthOf(ok(await onlyB.get(`${R}/sales`), 200).rows, 0)
    assert.lengthOf(ok(await onlyB.get(`${R}/vat`), 200).rows, 0)
    assert.equal((await onlyB.get(`${R}/sales?legalEntityId=${o.le.id}`)).status(), 404)
    assert.equal((await onlyB.get(`${R}/sales?legalEntityId=${o.le.id}&format=csv`)).status(), 404)
    // Quem só vê notas não tem relatórios.
    const r = await o.clerk.get(`${R}/sales`)
    assert.deepEqual([r.status(), code(r)], [403, 'OUT_OF_SCOPE'])
    assert.equal((await o.clerk.get(`${R}/options`)).status(), 403)
  })
})
