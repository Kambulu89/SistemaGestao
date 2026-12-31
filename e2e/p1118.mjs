import { BASE, apiOn, demoEntity, login, start } from './lib.mjs';

// Conta corrente de um cliente e de um fornecedor: saldo corrido, filtros, exportação e telemóvel.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const group = () => admin.getByTestId('as-group-AOA');

await step('preparar: factura de venda emitida e factura de fornecedor validada (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E da conta corrente' });
  L.le = await demoEntity(api);
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `cc_${S}`, name: `conta corrente ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'procurement.suppliers.approve', 'procurement.orders.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `C${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  let fs = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: 'INVOICE', fiscalCode: 'FT', code: `C${S}`, fiscalYear: year, prefix: `FT C${S}/` });
  fs = await api('POST', `sales/fiscal/series/${fs.id}/activate`, { expectedVersion: fs.version });
  const un = await api('POST', 'inventory/settings/uoms', { code: `C${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const srv = await api('POST', 'inventory/products', { sku: `CC-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CC${S}`, name: `Cliente conta ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0008`, countryCode: 'AO', addressLine: 'Rua 1', city: 'Luanda' },
  });
  let inv = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today, lines: [{ productId: srv.id, quantity: '1', taxCodeIds: [t.id] }],
  });
  L.sale = await api('POST', `sales/invoices/${inv.id}/issue`, { expectedVersion: inv.version, seriesId: fs.id });

  for (const [type, c] of [['PURCHASE_ORDER', 'OX'], ['PURCHASE_RECEIPT', 'RX'], ['PURCHASE_INVOICE', 'FX']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: type, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CX${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const wh = await api('POST', 'inventory/warehouses', { code: `X${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'SERVICES', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FX${S}`, name: `Fornecedor conta ${S}`, partnerType: 'ORGANIZATION', taxId: `4${S}0002`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  s = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  L.s = s;
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: s.id, warehouseId: wh.id,
    lines: [{ description: `Assistência ${S}`, quantity: '1', unitPrice: '2000' }],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  const r = await api('POST', 'procurement/receipts', { orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '1' }] });
  await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  const pinv = await api('POST', 'procurement/invoices', {
    orderId: o.id, invoiceNumber: `FN ${S}`, invoiceDate: today, declaredTotal: '2000',
    lines: [{ orderLineId: o.lines[0].id, quantity: '1', unitPrice: '2000' }],
  });
  await api('POST', `procurement/invoices/${pinv.id}/validate`, { expectedVersion: pinv.version });
});

await step('cliente: a ficha leva à conta corrente; factura a débito e saldo em dívida', async () => {
  await admin.goto(`${BASE}/vendas/clientes/${L.c.id}`);
  await admin.getByTestId('cd-statement').click();
  await admin.waitForURL(/\/vendas\/clientes\/[0-9a-f-]{36}\/conta$/);
  await group().getByTestId('as-closing').filter({ hasText: 'O cliente deve' }).filter({ hasText: /1\s?100,00 AOA/ }).waitFor();
  await group().getByRole('link', { name: L.sale.number }).waitFor();
  await admin.screenshot({ path: `${OUT}/01-cliente.png`, fullPage: true });
});

await step('filtrar a partir de amanhã mostra só o saldo anterior', async () => {
  await admin.getByTestId('as-from').fill(tomorrow);
  await admin.getByRole('button', { name: 'Gerar' }).click();
  await admin.getByTestId('report-meta').filter({ hasText: 'De ' }).waitFor();
  await group().getByTestId('as-line').first().waitFor({ state: 'detached' });
  await group().getByTestId('as-closing').filter({ hasText: /1\s?100,00 AOA/ }).waitFor();
});

await step('exportar CSV e Excel', async () => {
  for (const f of ['csv', 'xlsx']) {
    const download = admin.waitForEvent('download');
    await admin.getByTestId(`as-${f}`).click();
    const name = (await download).suggestedFilename();
    if (name !== `conta-corrente-CC${S}.${f}`) throw new Error(`nome inesperado: ${name}`);
  }
});

await step('fornecedor: factura a crédito e o que devemos; telemóvel sem deslocamento horizontal', async () => {
  await admin.goto(`${BASE}/compras/fornecedores/${L.s.id}`);
  await admin.getByTestId('sd-statement').click();
  await admin.waitForURL(/\/conta$/);
  await group().getByTestId('as-closing').filter({ hasText: 'Devemos ao fornecedor' }).filter({ hasText: /2\s?000,00 AOA/ }).waitFor();
  await group().getByRole('link', { name: `FN ${S}` }).waitFor();
  await admin.setViewportSize({ width: 390, height: 844 });
  const wide = await admin.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  if (wide) throw new Error('a página tem deslocamento horizontal');
  await admin.screenshot({ path: `${OUT}/02-telemovel.png`, fullPage: true });
});

await finish();
