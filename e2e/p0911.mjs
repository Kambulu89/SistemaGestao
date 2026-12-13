import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};
const row = (p, code) => p.getByRole('row').filter({ hasText: code });

await step('preparar: dois fornecedores com recepções (uma atrasada e com recusa) e facturas (uma com excepção) (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  for (const [t, c] of [['PURCHASE_ORDER', 'OV'], ['PURCHASE_RECEIPT', 'RV'], ['PURCHASE_INVOICE', 'FV']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('PUT', 'procurement/evaluations/weights', { quality: 30, delivery: 30, compliance: 20, cost: 20 });
  const un = await api('POST', 'inventory/settings/uoms', { code: `V${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const prod = await api('POST', 'inventory/products', { sku: `BV-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const wh = await api('POST', 'inventory/warehouses', { code: `V${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `avaliacao_${S}`, name: `avaliação ${S}`,
    permissionCodes: ['procurement.suppliers.approve', 'procurement.orders.approve', 'procurement.invoices.approve', 'procurement.evaluations.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  const api2 = apiOn(appr);
  const supplier = async (n) => {
    let s = await api('POST', 'procurement/suppliers', {
      supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
      partner: { code: `FV${S}${n}`, name: `Fornecedor ${S}-${n}`, partnerType: 'ORGANIZATION', taxId: `6${S}000${n}`, countryCode: 'AO' },
    });
    s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
    return api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  };
  L.s1 = await supplier(1);
  L.s2 = await supplier(2);
  const received = async (sup, orderDate, expectedDate, accepted, rejected) => {
    let o = await api('POST', 'procurement/orders', {
      legalEntityId: L.le.id, supplierId: sup.id, warehouseId: wh.id, orderDate, expectedDate,
      lines: [{ productId: prod.id, quantity: '10', unitPrice: '100' }],
    });
    o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
    o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
    o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
    const r = await api('POST', 'procurement/receipts', {
      orderId: o.id,
      lines: [{ orderLineId: o.lines[0].id, quantity: accepted, ...(rejected ? { rejectedQuantity: rejected, rejectReason: 'Partida' } : {}) }],
    });
    await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
    return o;
  };
  const invoice = async (o, n, qty, price) => {
    const i = await api('POST', 'procurement/invoices', {
      orderId: o.id, invoiceNumber: n, invoiceDate: day(0), declaredTotal: String(Number(qty) * Number(price)),
      lines: [{ orderLineId: o.lines[0].id, quantity: qty, unitPrice: price }],
    });
    return api('POST', `procurement/invoices/${i.id}/validate`, { expectedVersion: i.version });
  };
  const a = await received(L.s1, day(-10), day(-5), '8', '2');
  const b = await received(L.s1, day(0), day(5), '5');
  await invoice(b, `FV ${S}/1`, '5', '100');
  const x = await invoice(a, `FV ${S}/2`, '8', '110');
  if (x.status !== 'PENDING_EXCEPTION') throw new Error(x.status);
  await api2('POST', `procurement/invoices/${x.id}/approve`, { expectedVersion: x.version, reason: 'Preço actualizado' });
  const c = await received(L.s2, day(0), day(3), '4');
  await invoice(c, `FV ${S}/3`, '4', '100');
});

await step('mapa pela navegação: fornecedor 2 com A (100), fornecedor 1 com C (65,00)', async () => {
  await admin.getByRole('link', { name: 'Avaliação de fornecedores' }).first().click();
  await admin.waitForURL(/\/compras\/avaliacao$/);
  await admin.getByTestId('ev-from').fill(day(-30));
  await admin.getByTestId('ev-apply').click();
  await row(admin, `FV${S}2`).getByText('100,00').first().waitFor();
  await admin.getByTestId(`ev-rating-FV${S}2`).filter({ hasText: 'A' }).waitFor();
  await row(admin, `FV${S}1`).getByText('65,00').first().waitFor();
  await admin.getByTestId(`ev-rating-FV${S}1`).filter({ hasText: 'C' }).waitFor();
  await admin.getByTestId('ev-summary').waitFor();
  await admin.screenshot({ path: `${OUT}/01-mapa.png`, fullPage: true });
});

await step('pesos: a soma tem de dar 100; com qualidade e prazo a 50 o fornecedor 1 sobe a B; repor', async () => {
  await admin.getByTestId('ev-weights').click();
  await admin.getByTestId('ev-w-quality').fill('50');
  await admin.getByTestId('ev-w-sum').filter({ hasText: 'Soma 120' }).waitFor();
  await admin.getByTestId('ev-w-delivery').fill('50');
  await admin.getByTestId('ev-w-compliance').fill('0');
  await admin.getByTestId('ev-w-cost').fill('0');
  await admin.getByTestId('ev-w-save').click();
  await toastOn(admin)(/Pesos guardados/);
  await row(admin, `FV${S}1`).getByText('70,00').first().waitFor();
  await admin.getByTestId(`ev-rating-FV${S}1`).filter({ hasText: 'B' }).waitFor();
  await admin.getByTestId('ev-weights').click();
  for (const [k, v] of [['quality', '30'], ['delivery', '30'], ['compliance', '20'], ['cost', '20']])
    await admin.getByTestId(`ev-w-${k}`).fill(v);
  await admin.getByTestId('ev-w-save').click();
  await toastOn(admin)(/Pesos guardados/);
  await row(admin, `FV${S}1`).getByText('65,00').first().waitFor();
});

await step('provas do fornecedor 1 e publicação com comentário; a ficha do fornecedor mostra a classe', async () => {
  await row(admin, `FV${S}1`).getByRole('link').first().click();
  await admin.waitForURL(/\/compras\/avaliacao\/[0-9a-f-]{36}/);
  await admin.getByTestId('se-ind-quality').getByText('90,00').waitFor();
  await admin.getByTestId('se-ind-delivery').getByText('50,00').waitFor();
  await admin.getByTestId('se-ind-compliance').getByText('50,00').waitFor();
  await admin.getByTestId('se-receipts').getByText('Atrasada').waitFor();
  await admin.getByTestId('se-receipts').getByText('Com recusa').waitFor();
  await admin.getByTestId('se-invoices').getByText('Com excepção').waitFor();
  L.url = admin.url();
  await admin.getByTestId('se-publish').click();
  await admin.getByTestId('se-comment').fill('Um atraso e uma factura acima do preço da ordem.');
  await admin.getByTestId('se-publish-ok').click();
  await toastOn(admin)(/Avaliação publicada: classe C/);
  await admin.getByTestId('se-history').getByText(/Um atraso/).waitFor();
  await admin.screenshot({ path: `${OUT}/02-avaliacao.png`, fullPage: true });
  await admin.goto(`${BASE}/compras/fornecedores/${L.s1.id}`);
  await admin.getByTestId('sd-evaluation').filter({ hasText: /Avaliação C · 65,00/ }).waitFor();
});

await step('leitor vê o mapa e as provas sem publicar', async () => {
  await appr.goto(L.url);
  await appr.getByTestId('se-score').filter({ hasText: '65,00' }).waitFor();
  if (await appr.getByTestId('se-publish').count()) throw new Error('leitor vê Publicar');
  await appr.goto(`${BASE}/compras/avaliacao`);
  if (await appr.getByTestId('ev-weights').count()) throw new Error('leitor vê Pesos');
});

await step('telemóvel (390 px): avaliação sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.url);
  await mp.getByTestId('se-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
