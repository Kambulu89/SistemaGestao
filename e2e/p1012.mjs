import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const A = 'accounting';

await step('preparar: entidade com plano, exercício, diário e séries; imposto, serviço e cliente (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'accounting'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `int12_${S}`, name: `integração ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'sales.receipts.read', 'sales.receipts.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `E${S}`, legalName: `Entidade integração ${S}, Lda.`, taxId: `50${S}012`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const js = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'JOURNAL', code: `DG${S}`, prefix: `DG${S}/`, padding: 4 });
  const chart = await api('POST', `${A}/charts`, { legalEntityId: L.le.id, code: `PC${S}`, name: `Plano ${S}`, jurisdiction: 'ao', baseModel: 'Estrutura de teste E2E' });
  const acc = (code, nature, parentId, postable = false) =>
    api('POST', `${A}/accounts`, { chartId: chart.id, code, name: `Conta ${code}`, level: parentId ? 'ACCOUNT' : 'CLASS', nature, parentId, ...(postable ? { postable: true } : {}) });
  const c1 = await acc('1', 'ASSET', null);
  L.cash = await acc('11', 'ASSET', c1.id, true);
  const c3 = await acc('3', 'ASSET', null);
  L.receivable = await acc('31', 'ASSET', c3.id, true);
  const c2 = await acc('2', 'LIABILITY', null);
  L.vat = await acc('24', 'LIABILITY', c2.id, true);
  L.advance = await acc('25', 'LIABILITY', c2.id, true);
  const c7 = await acc('7', 'REVENUE', null);
  L.revenue = await acc('72', 'REVENUE', c7.id, true);
  await api('POST', `${A}/fiscal-years`, { legalEntityId: L.le.id, code: String(year), startDate: `${year}-01-01`, endDate: `${year}-12-31` });
  L.journal = await api('POST', `${A}/journals`, { legalEntityId: L.le.id, code: `DG`, name: 'Diário geral', type: 'GENERAL', documentSeriesId: js.id });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `I${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.tax = t;
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} E${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `I${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.sv = await api('POST', 'inventory/products', { sku: `SVI-${S}`, name: `Consultoria ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CI${S}`, name: `Cliente integração ${S}`, partnerType: 'ORGANIZATION', taxId: `2${S}0012`, countryCode: 'AO', addressLine: 'Rua 1', city: 'Luanda' },
  });
});

await step('factura emitida sem regra de contabilização: emitida na mesma, evento "Falhou — repetir"', async () => {
  let i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: L.sv.id, quantity: '1', taxCodeIds: [L.tax.id] }],
  });
  L.inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
  await admin.goto(`${BASE}/vendas/facturas/${L.inv.id}`);
  await admin.getByTestId('id-status').filter({ hasText: 'Emitida' }).waitFor();
  await admin.getByTestId('sales-accounting').getByTestId('sa-status').filter({ hasText: 'Falhou' }).waitFor();
});

await step('com as regras da empresa, repetir na integração: lançado com o número do lançamento, sem duplicar', async () => {
  const rule = (event, lines) =>
    api('POST', `${A}/posting-rules`, {
      legalEntityId: L.le.id, code: `SALES_${event}`.slice(0, 20), name: `Vendas ${event}`, source: 'SALES', event,
      journalId: L.journal.id, autoPost: true, validFrom: `${year}-01-01`, lines,
    });
  await rule('INVOICE', [
    { side: 'DEBIT', accountId: L.receivable.id, amountKey: 'receivable' },
    { side: 'CREDIT', accountId: L.revenue.id, amountKey: 'revenue' },
    { side: 'CREDIT', accountId: L.vat.id, amountKey: 'tax' },
  ]);
  await rule('RECEIPT', [
    { side: 'DEBIT', accountId: L.cash.id, amountKey: 'received' },
    { side: 'CREDIT', accountId: L.receivable.id, amountKey: 'receivable' },
    { side: 'CREDIT', accountId: L.advance.id, amountKey: 'advance' },
    { side: 'CREDIT', accountId: L.revenue.id, amountKey: 'fx_gain' },
    { side: 'DEBIT', accountId: L.revenue.id, amountKey: 'fx_loss' },
  ]);
  await admin.goto(`${BASE}/vendas/integracao`);
  await admin.locator('table').getByText(L.inv.number).first().waitFor();
  const row = admin.locator('tr', { hasText: L.inv.number });
  await row.getByTestId('si-retry').click();
  await toast(/Evento lançado/);
  await admin.locator('tr', { hasText: L.inv.number }).getByTestId('si-status').filter({ hasText: 'Lançado' }).waitFor();
  if (await admin.locator('tr', { hasText: L.inv.number }).getByTestId('si-retry').count()) throw new Error('ainda se pode repetir');
  const ev = await api('GET', `sales/integration/document/${L.inv.id}`);
  if (ev.length !== 1 || ev[0].status !== 'POSTED' || ev[0].amounts.receivable !== '1100.00') throw new Error(JSON.stringify(ev));
});

await step('recebimento confirmado: lançado à primeira; abre o lançamento na contabilidade', async () => {
  const r = await api('POST', 'sales/receipts', {
    requestKey: `e2e-int-${S}`, legalEntityId: L.le.id, customerId: L.c.id, purpose: 'RECEIPT', amount: '1200',
    receivedDate: today, method: 'CASH', allocations: [{ invoiceId: L.inv.id, amount: '1100' }],
  });
  await api2('POST', `sales/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  await admin.goto(`${BASE}/vendas/recebimentos/${r.id}`);
  await admin.getByTestId('sales-accounting').getByTestId('sa-status').filter({ hasText: 'Lançado' }).waitFor();
  await admin.getByTestId('sales-accounting').getByText('1 200,00').waitFor();
  await admin.getByTestId('sa-entry').click();
  await admin.waitForURL(/\/contabilidade\/lancamentos\/[0-9a-f-]{36}$/);
  await admin.getByText(/Vendas RECEIPT RC E/).first().waitFor();
  await admin.getByText('Equilibrado').waitFor();
});

await step('telemóvel: integração sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/vendas/integracao`);
  await mp.getByTestId('si-status').first().waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
