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
const pick = async (p, loc, text) => {
  await loc.locator('input').fill(text);
  await p.getByRole('option', { name: new RegExp(text) }).first().click();
};
const issueModal = async () => {
  await admin.getByTestId('id-issue').click();
  await admin.getByRole('dialog').getByText('Preços e impostos são recalculados').waitFor();
  if (await admin.getByTestId('id-series').count()) await admin.getByTestId('id-series').selectOption({ value: L.fs.id });
  await admin.getByTestId('id-ok').click();
};

await step('preparar: imposto confirmado, série fiscal em simulação, encomenda expedida (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', { code: `fisc6_${S}`, name: `fiscal ${S}`, permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm'] });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `T${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.tax = t;
  let fs = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: 'INVOICE', fiscalCode: 'FT', code: `F${S}`, fiscalYear: year, prefix: `FT F${S}/` });
  L.fs = await api('POST', `sales/fiscal/series/${fs.id}/activate`, { expectedVersion: fs.version });
  const os = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'SALES_ORDER', code: `EI${S}`, prefix: `EI${S}-` });
  const un = await api('POST', 'inventory/settings/uoms', { code: `I${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.p = await api('POST', 'inventory/products', { sku: `TUB-${S}`, name: `Tubo ${S}`, productType: 'STOCKABLE', baseUomId: un.id, currency: 'AOA', salePrice: '100' });
  L.s = await api('POST', 'inventory/products', { sku: `SRV-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '500' });
  const wh = await api('POST', 'inventory/warehouses', { code: `V${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  await api('POST', 'inventory/integrations/purchase-receipts', {
    idempotencyKey: `e2e-stock6-${S}`, warehouseId: wh.id, orderRef: `PO6-${S}`, documentRef: `GR6-${S}`,
    lines: [{ productId: L.p.id, quantity: '10', unitCost: '60' }],
  });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CF${S}`, name: `Cliente factura ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0006`, countryCode: 'AO', addressLine: 'Rua da Factura 1', city: 'Luanda' },
  });
  let so = await api('POST', 'sales/orders', {
    legalEntityId: L.le.id, customerId: L.c.id, warehouseId: wh.id, orderDate: today,
    lines: [{ productId: L.p.id, quantity: '4', taxRate: '10' }, { productId: L.s.id, quantity: '1', taxRate: '10' }],
  });
  so = await api('POST', `sales/orders/${so.id}/submit`, { expectedVersion: so.version, seriesId: os.id });
  so = await api('POST', `sales/orders/${so.id}/deliver`, {
    expectedVersion: so.version, requestKey: `e2e-deliv-${S}`, deliveryDate: today,
    lines: [{ lineId: so.lines[0].id, quantity: '3' }, { lineId: so.lines[1].id, quantity: '1' }],
  });
  L.order = so;
});

await step('facturar o entregue a partir da encomenda: rascunho com 3 + serviço e aviso de simulação', async () => {
  await admin.goto(`${BASE}/vendas/encomendas/${L.order.id}`);
  await admin.getByTestId('od-invoice').click();
  await admin.getByTestId(`od-i-tax-T${S}`).first().waitFor();
  for (const box of await admin.getByTestId(`od-i-tax-T${S}`).all()) await box.check();
  await admin.getByTestId('od-ok').click();
  await toast(/Rascunho de factura criado/);
  await admin.waitForURL(/\/vendas\/facturas\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('id-simulation').waitFor();
  // 3 × 100 + 500 = 800 + 10 % = 880,00.
  await admin.getByTestId('id-payable').filter({ hasText: '880,00' }).waitFor();
  await admin.getByTestId('id-status').filter({ hasText: 'Rascunho' }).waitFor();
});

await step('emitir: número da série em simulação, estados fiscal e de cobrança, cliente fotografado; imutável', async () => {
  await issueModal();
  await toast(/emitida \(simulação\)/);
  await admin.getByTestId('id-status').filter({ hasText: 'Emitida' }).waitFor();
  await admin.getByTestId('id-fiscal').filter({ hasText: 'pendente' }).waitFor();
  await admin.getByTestId('id-collection').filter({ hasText: 'Por pagar' }).waitFor();
  await admin.getByRole('heading', { name: new RegExp(`FT F${S}/\\d+`) }).waitFor();
  await admin.getByTestId('id-customer').getByText('Dados fiscais como na emissão').waitFor();
  await admin.getByTestId('id-customer').getByText(`9${S}0006`).waitFor();
  for (const t of ['id-edit', 'id-issue', 'id-discard'])
    if (await admin.getByTestId(t).count()) throw new Error(`${t} visível numa factura emitida`);
  await admin.getByTestId('id-taxes').getByText(`T${S} 10 %`).waitFor();
});

await step('a encomenda regista o facturado: facturação parcial (falta entregar 1)', async () => {
  await admin.getByRole('link', { name: L.order.number, exact: true }).click();
  await admin.waitForURL(/\/vendas\/encomendas\//);
  await admin.getByTestId('od-state').getByText('Facturação parcial').waitFor();
  await admin.getByTestId('od-history').getByText('Facturada').waitFor();
  if (await admin.getByTestId('od-invoice').count()) throw new Error('ainda há entregue por facturar');
});

await step('factura de serviços pela navegação; rascunho descartado com motivo', async () => {
  await admin.getByRole('link', { name: 'Facturas de venda', exact: true }).first().click();
  await admin.waitForURL(/\/vendas\/facturas$/);
  await admin.getByTestId('iv-new').click();
  if (await admin.getByTestId('if-le').isEnabled()) await admin.getByTestId('if-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('if-customer'), `CF${S}`);
  await pick(admin, admin.getByTestId('if-product').first(), `SRV-${S}`);
  await admin.getByTestId('if-qty').fill('2');
  await admin.getByTestId(`if-tax-T${S}`).check();
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await admin.waitForURL(/\/vendas\/facturas\/[0-9a-f-]{36}$/);
  await admin.getByTestId('id-payable').filter({ hasText: '1 100,00' }).waitFor();
  await admin.getByTestId('id-discard').click();
  await admin.getByTestId('id-reason').fill('Criada por engano');
  await admin.getByTestId('id-ok').click();
  await toast(/descartado/);
  await admin.getByTestId('id-status').filter({ hasText: 'Descartada' }).waitFor();
});

await step('telemóvel: factura emitida sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.url);
  await m.getByTestId('id-totals').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
