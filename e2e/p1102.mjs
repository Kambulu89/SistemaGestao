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

await step('preparar: entidade, imposto, séries, cliente e factura de 2 200 emitida (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `cart12_${S}`, name: `carteira ${S}`,
    permissionCodes: ['sales.fiscal.confirm', 'sales.receipts.confirm', 'finance.titles.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `T${S}`, legalName: `Entidade carteira ${S}, Lda.`, taxId: `53${S}012`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `T${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} T${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `T${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVT-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CT${S}`, name: `Cliente carteira ${S}`, partnerType: 'ORGANIZATION', taxId: `4${S}0012`, countryCode: 'AO' },
  });
  const i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: sv.id, quantity: '2', taxCodeIds: [t.id] }],
  });
  L.inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
});

await step('carteira: a factura emitida aparece uma vez como título a receber, em aberto 2 200', async () => {
  await admin.goto(`${BASE}/financas/titulos?q=${encodeURIComponent(L.inv.number)}`);
  const row = admin.getByRole('table', { name: 'Carteira de títulos', exact: true }).locator('tr', { hasText: L.inv.number });
  await row.getByTestId('tt-open').filter({ hasText: '2 200,00' }).waitFor();
  await row.getByTestId('tt-status').filter({ hasText: 'Em aberto' }).waitFor();
  if ((await admin.getByRole('table', { name: 'Carteira de títulos', exact: true }).locator('tr', { hasText: L.inv.number }).count()) !== 1) throw new Error('título duplicado');
  await row.getByTestId('tt-link').click();
  await admin.waitForURL(/\/financas\/titulos\/[0-9a-f-]{36}$/);
  L.titleId = admin.url().split('/').pop();
  await admin.getByTestId('ttd-origin').waitFor();
});

await step('replanear em 3 prestações iguais com motivo; o plano 1 fica no histórico', async () => {
  await admin.getByTestId('ttd-replan').click();
  await admin.getByRole('dialog').locator('input[name="n"]').fill('3');
  await admin.getByTestId('ttd-split').click();
  await admin.getByTestId('ttd-sum').filter({ hasText: '2 200,00' }).waitFor();
  await admin.getByTestId('ttd-ok').click();
  await admin.getByRole('dialog').getByText('pelo menos 5 caracteres').waitFor();
  await admin.getByTestId('ttd-reason').fill('Acordo com o cliente em três vezes');
  await admin.getByTestId('ttd-ok').click();
  await toast(/Plano de prestações guardado/);
  await admin.getByText('Prestações (plano 2)').waitFor();
  await admin.getByTestId('ttd-plans').getByText('Acordo com o cliente em três vezes').waitFor();
  const rows = await admin.getByRole('table', { name: 'Prestações', exact: true }).locator('tbody tr').count();
  if (rows !== 3) throw new Error(`prestações: ${rows}`);
});

await step('recebimento parcial confirmado nas vendas: a carteira copia o liquidado e abate a 1.ª prestação', async () => {
  const r = await api('POST', 'sales/receipts', {
    requestKey: `e2e-cart-${S}`, legalEntityId: L.le.id, customerId: L.c.id, purpose: 'RECEIPT', amount: '1000',
    receivedDate: today, method: 'CASH', allocations: [{ invoiceId: L.inv.id, amount: '1000' }],
  });
  await api2('POST', `sales/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  await admin.reload();
  await admin.getByTestId('ttd-settled').filter({ hasText: '1 000,00' }).waitFor();
  await admin.getByTestId('ttd-open').filter({ hasText: '1 200,00' }).waitFor();
  await admin.getByRole('table', { name: 'Prestações', exact: true }).getByText('Liquidada').waitFor();
});

await step('quem só consulta vê o título mas não replaneia; antiguidade com a posição do cliente', async () => {
  await appr.goto(`${BASE}/financas/titulos/${L.titleId}`);
  await appr.getByTestId('ttd-open').filter({ hasText: '1 200,00' }).waitFor();
  if (await appr.getByTestId('ttd-replan').count()) throw new Error('leitor pode replanear');
  await admin.goto(`${BASE}/financas/antiguidade`);
  await admin.getByTestId('ag-kind').selectOption('RECEIVABLE');
  await admin.getByRole('button', { name: 'Gerar' }).click();
  await admin.getByRole('table', { name: 'Antiguidade por entidade, tipo e moeda', exact: true }).locator('tr', { hasText: `T${S}` }).getByText('1 200,00').first().waitFor();
  await admin.getByRole('table', { name: 'Posição por contraparte', exact: true }).locator('tr', { hasText: `CT${S}` }).getByText('1 200,00').first().waitFor();
});

await step('telemóvel: carteira e título sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/titulos`, `${BASE}/financas/titulos/${L.titleId}`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
