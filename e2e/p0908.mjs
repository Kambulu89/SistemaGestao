import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: ordem emitida com 6 bombas e a instalação recebidas (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  for (const [t, c] of [['PURCHASE_ORDER', 'OF'], ['PURCHASE_RECEIPT', 'RF'], ['PURCHASE_INVOICE', 'FF']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CF${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `F${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const prod = await api('POST', 'inventory/products', { sku: `BF-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const wh = await api('POST', 'inventory/warehouses', { code: `Z${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `factura_${S}`, name: `factura ${S}`,
    permissionCodes: ['procurement.suppliers.approve', 'procurement.orders.approve', 'procurement.invoices.approve', 'procurement.invoices.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  const api2 = apiOn(appr);
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FF${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `3${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  s = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: s.id, warehouseId: wh.id,
    lines: [
      { productId: prod.id, quantity: '10', unitPrice: '1000', discountRate: '10', taxRate: '14' },
      { description: `Instalação ${S}`, quantity: '1', unitPrice: '5000' },
    ],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  let r = await api('POST', 'procurement/receipts', {
    orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '6' }, { orderLineId: o.lines[1].id, quantity: '1' }],
  });
  await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  L.po = o;
});

await step('tolerâncias da conferência pela navegação', async () => {
  await admin.getByRole('link', { name: 'Tolerâncias da conferência' }).first().click();
  await admin.waitForURL(/tolerancias/);
  await admin.getByTestId('tl-price-pct').fill('2');
  await admin.getByTestId('tl-total').fill('1');
  await admin.getByRole('button', { name: 'Guardar' }).click();
  await toastOn(admin)(/Tolerâncias guardadas/);
});

await step('registar a factura a partir da ordem: o recebido por facturar, total e diferença; validar conforme', async () => {
  await admin.goto(`${BASE}/compras/ordens/${L.po.id}`);
  await admin.getByTestId('od-invoice-new').click();
  await admin.waitForURL(/\/compras\/facturas\/nova\?orderId=/);
  await admin.getByTestId('if-total').filter({ hasText: '11 156,00' }).waitFor();
  await admin.getByTestId('if-number').fill(`FT ${S}/1`);
  await admin.getByTestId('if-declared').fill('11156');
  await admin.getByTestId('if-total').filter({ hasText: /diferença para o declarado:\s*0,00/ }).waitFor();
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await toastOn(admin)(/Factura registada/);
  await admin.waitForURL(/\/compras\/facturas\/[0-9a-f-]{36}$/);
  await admin.getByTestId('id-validate').click();
  await confirmOn(admin)('Validar');
  await toastOn(admin)(/Factura validada/);
  await admin.getByTestId('id-status').filter({ hasText: 'Validada' }).waitFor();
  await admin.getByTestId('id-match').first().getByText('Conforme').waitFor();
  await admin.screenshot({ path: `${OUT}/01-validada.png`, fullPage: true });
  await admin.goto(`${BASE}/compras/ordens/${L.po.id}`);
  await admin.getByTestId('od-invoice').filter({ hasText: 'Facturada em parte' }).waitFor();
  await admin.getByTestId('od-invoices').getByText(`FT ${S}/1`).waitFor();
});

await step('a mesma factura outra vez é recusada como duplicada', async () => {
  await admin.getByTestId('od-invoice-new').click();
  await admin.getByTestId('if-number').fill(`ft ${S}/1`);
  await admin.getByTestId('if-declared').fill('1');
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await admin.getByText('Esta factura do fornecedor já está registada.').first().waitFor();
});

await step('divergências (acima do recebido, encargo, total) pedem excepção; outra pessoa autoriza com motivo', async () => {
  await admin.getByTestId('if-number').fill(`FT ${S}/2`);
  const pump = admin.locator('[data-testid^="il-1"]').first();
  await pump.getByTestId('il-qty').fill('1');
  await admin.getByTestId('if-add-charge').click();
  const ch = admin.getByTestId('il-charge');
  await ch.getByTestId('il-desc').fill('Transporte');
  await ch.getByTestId('il-price').fill('2000');
  await admin.getByTestId('if-declared').fill('3100');
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await toastOn(admin)(/Factura registada/);
  await admin.getByTestId('id-validate').click();
  await confirmOn(admin)('Validar');
  await toastOn(admin)(/excepção pedida/);
  await admin.getByTestId('id-status').filter({ hasText: 'Excepção pendente' }).waitFor();
  for (const t of ['Acima do recebido', 'Encargo fora da ordem', 'Total diferente'])
    await admin.getByTestId('id-divergences').getByText(t).first().waitFor();
  await admin.getByTestId('id-blocked').waitFor();
  if (await admin.getByTestId('id-approve').count()) throw new Error('quem pediu vê Autorizar');
  L.url = admin.url();
  await appr.goto(`${BASE}/compras/facturas?status=PENDING_EXCEPTION`);
  await appr.getByRole('row').filter({ hasText: `FT ${S}/2` }).getByRole('link').first().click();
  await appr.getByTestId('id-approve').click();
  await appr.getByTestId('id-reason-ok').click();
  await appr.getByRole('dialog').getByText(/Indique o motivo/).first().waitFor();
  await appr.getByTestId('id-reason').fill('Transporte acordado; a bomba chega amanhã');
  await appr.getByTestId('id-reason-ok').click();
  await toastOn(appr)(/Excepção autorizada/);
  await appr.getByTestId('id-status').filter({ hasText: 'Validada' }).waitFor();
  await appr.getByTestId('id-exceptions').getByText('Autorizada').waitFor();
  await appr.screenshot({ path: `${OUT}/02-excepcao.png`, fullPage: true });
});

await step('telemóvel (390 px): factura sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.url);
  await mp.getByTestId('id-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
