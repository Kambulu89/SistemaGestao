import { BASE, apiOn, confirmOn, demoEntity, login, start, toastOn } from './lib.mjs';

// Retenções na fonte: sugestão nas vendas (cliente e artigo) e retenção na factura do fornecedor.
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
const rated = async (code, name, kind, taxType, rate) => {
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code, name, kind, taxType });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, {
    rate, validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}`,
  });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  return t;
};

await step('preparar: imposto e retenção confirmados, cliente, serviço e fornecedor (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E das retenções' });
  L.le = await demoEntity(api);
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `ret_${S}`, name: `retenções ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'procurement.suppliers.approve', 'procurement.orders.approve', 'procurement.invoices.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.tax = await rated(`V${S}`, `Imposto ${S}`, 'TAX', 'VAT', '14');
  L.wht = await rated(`R${S}`, `Retenção ${S}`, 'WITHHOLDING', 'INCOME', '6.5');
  const un = await api('POST', 'inventory/settings/uoms', { code: `R${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.srv = await api('POST', 'inventory/products', {
    sku: `AST-${S}`, name: `Assistência ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000',
  });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CR${S}`, name: `Cliente retém ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0007`, countryCode: 'AO', addressLine: 'Rua 1', city: 'Luanda' },
  });
});

await step('ficha do cliente: marcar que retém na fonte', async () => {
  await admin.goto(`${BASE}/vendas/clientes/${L.c.id}/editar`);
  await admin.getByTestId('cf-withholds').check();
  await admin.getByRole('button', { name: 'Guardar' }).click();
  await admin.waitForURL(new RegExp(`/vendas/clientes/${L.c.id}$`));
  await admin.getByTestId('cd-withholds').waitFor();
});

await step('ficha do artigo: impostos e retenção por omissão', async () => {
  await admin.goto(`${BASE}/inventario/produtos/${L.srv.id}`);
  await admin.getByTestId(`pt-V${S}`).check();
  await admin.getByTestId(`pt-R${S}`).check();
  await admin.getByTestId('pt-save').click();
  await toast(/Impostos do artigo guardados/);
  await admin.reload();
  await admin.getByTestId(`pt-R${S}`).waitFor();
  if (!(await admin.getByTestId(`pt-R${S}`).isChecked())) throw new Error('retenção do artigo não ficou gravada');
  await admin.screenshot({ path: `${OUT}/01-artigo.png`, fullPage: true });
});

await step('nova factura de venda: imposto e retenção sugeridos e editáveis', async () => {
  await admin.goto(`${BASE}/vendas/facturas/nova`);
  if (await admin.getByTestId('if-le').isEnabled()) await admin.getByTestId('if-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('if-customer'), `CR${S}`);
  await pick(admin, admin.getByTestId('if-product').first(), `AST-${S}`);
  await admin.getByText('Sugerido pela ficha do artigo e do cliente.').waitFor();
  for (const c of [`V${S}`, `R${S}`])
    if (!(await admin.getByTestId(`if-tax-${c}`).isChecked())) throw new Error(`${c} não sugerido`);
  await admin.getByTestId(`if-tax-R${S}`).uncheck();
  await admin.getByTestId(`if-tax-R${S}`).check();
  await admin.screenshot({ path: `${OUT}/02-venda.png`, fullPage: true });
});

await step('preparar a compra: ordem de serviço emitida e recebida (API)', async () => {
  await admin.goto(`${BASE}/painel`);
  for (const [t, c] of [['PURCHASE_ORDER', 'OW'], ['PURCHASE_RECEIPT', 'RW'], ['PURCHASE_INVOICE', 'FW']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CW${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const wh = await api('POST', 'inventory/warehouses', { code: `W${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'SERVICES', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FW${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `4${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  s = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: s.id, warehouseId: wh.id,
    lines: [{ description: `Consultoria ${S}`, quantity: '1', unitPrice: '1000', taxRate: '14' }],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  const r = await api('POST', 'procurement/receipts', { orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '1' }] });
  await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  L.po = o;
});

await step('factura do fornecedor: retenção na linha, líquido a pagar e obrigação líquida', async () => {
  await admin.goto(`${BASE}/compras/ordens/${L.po.id}`);
  await admin.getByTestId('od-invoice-new').click();
  await admin.getByTestId('if-total').filter({ hasText: /1\s?140,00/ }).waitFor();
  await admin.getByTestId('if-number').fill(`FT R${S}/1`);
  await admin.getByTestId('if-declared').fill('1140');
  await admin.getByTestId(`il-wh-R${S}`).check();
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await toast(/Factura registada/);
  await admin.waitForURL(/\/compras\/facturas\/[0-9a-f-]{36}$/);
  L.invoiceId = admin.url().split('/').pop();
  await admin.getByTestId('id-withholding').filter({ hasText: /65,00/ }).filter({ hasText: /1\s?075,00/ }).waitFor();
  await admin.getByTestId('id-validate').click();
  await confirmOn(admin)('Validar');
  await toast(/Factura validada/);
  await admin.screenshot({ path: `${OUT}/03-compra.png`, fullPage: true });
  const inv = await api('GET', `procurement/invoices/${L.invoiceId}`);
  if (inv.payableTotal !== '1075.00') throw new Error(`a pagar ${inv.payableTotal}`);
  const payables = await api('GET', `procurement/payables?legalEntityId=${L.le.id}&limit=200`);
  const p = payables.find((x) => x.invoice?.id === L.invoiceId || x.invoiceId === L.invoiceId);
  if (p && p.amount !== '1075.00') throw new Error(`obrigação ${p.amount}`);
});

await step('o detalhe com retenção cabe num telemóvel', async () => {
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.goto(`${BASE}/compras/facturas/${L.invoiceId}`);
  await admin.getByTestId('id-withholding').waitFor();
  const wide = await admin.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  if (wide) throw new Error('a página tem deslocamento horizontal');
  await admin.screenshot({ path: `${OUT}/04-telemovel.png`, fullPage: true });
});

await finish();
