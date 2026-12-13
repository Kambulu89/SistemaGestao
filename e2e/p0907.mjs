import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const store = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: ordem emitida (bomba com lote + instalação), fornecedor, armazém, séries e perfis (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  for (const [t, c] of [['PURCHASE_ORDER', 'OR'], ['PURCHASE_RECEIPT', 'RE']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CR${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `R${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BR-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id, trackLots: true, trackExpiry: true });
  L.wh = await api('POST', 'inventory/warehouses', { code: `Y${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const grant = async (email, code, perms) => {
    const role = await api('POST', 'roles', { code: `${code}_${S}`, name: `${code} ${S}`, permissionCodes: perms });
    const m = members.find((x) => x.email === email);
    await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  };
  await grant('aprovacao@demo.invalid', 'aprova_oc', ['procurement.suppliers.approve', 'procurement.orders.approve']);
  await grant('colaborador@demo.invalid', 'armazem', ['procurement.receipts.manage']);
  const appr = await newPage();
  await login(appr, 'aprovacao@demo.invalid');
  const api2 = apiOn(appr);
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA',
    partner: { code: `FR${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  s = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: s.id, warehouseId: L.wh.id, expectedDate: day(0),
    lines: [
      { productId: L.prod.id, quantity: '10', unitPrice: '1000', discountRate: '10', taxRate: '14' },
      { description: `Instalação ${S}`, quantity: '1', unitPrice: '5000' },
    ],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  L.po = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  await login(store, 'colaborador@demo.invalid');
});

await step('o armazém vê a entrega prevista para hoje e regista a conferência: recusa, lote, validade, serviço', async () => {
  await store.getByRole('link', { name: 'Entregas previstas' }).first().click();
  await store.waitForURL(/entregas-previstas/);
  const row = store.getByTestId('ex-table').getByRole('row').filter({ hasText: `Bomba ${S}` }).first();
  await row.getByText('Hoje').waitFor();
  await row.getByTestId('ex-receive').click();
  await store.waitForURL(/\/compras\/recepcoes\/nova/);
  const l1 = store.getByTestId('rl-1');
  if ((await l1.getByTestId('rl-qty').inputValue()) !== '10') throw new Error('em falta não veio');
  await l1.getByTestId('rl-qty').fill('6');
  await l1.getByTestId('rl-rejected').fill('1');
  await store.getByTestId('rf-note').fill(`GR-${S}`);
  await store.getByRole('button', { name: 'Registar rascunho' }).click();
  await l1.getByText('Indique o motivo da recusa.').waitFor();
  await l1.getByTestId('rl-reason').fill('Caixa danificada');
  await l1.getByTestId('rl-lot').fill(`L-${S}`);
  await l1.getByTestId('rl-expiry').fill(day(200));
  await store.getByRole('button', { name: 'Registar rascunho' }).click();
  await toastOn(store)(/Recepção registada/);
  await store.waitForURL(/\/compras\/recepcoes\/[0-9a-f-]{36}$/);
  await store.getByTestId('rd-status').filter({ hasText: 'Rascunho' }).waitFor();
});

await step('confirmar: número, entrada única no inventário com custo líquido, ordem recebida em parte', async () => {
  await store.getByTestId('rd-confirm').click();
  await confirmOn(store)('Confirmar');
  await toastOn(store)(/Recepção confirmada/);
  await store.getByTestId('rd-status').filter({ hasText: 'Confirmada' }).waitFor();
  await store.getByRole('heading', { name: /Recepção [A-Z]{2}\d+\/\d+/ }).waitFor();
  await store.getByTestId('rd-posting').waitFor();
  await store.getByTestId('rd-cost').first().filter({ hasText: '900,00' }).waitFor();
  if (await store.getByTestId('rd-confirm').count()) throw new Error('ainda confirmável');
  await store.screenshot({ path: `${OUT}/01-confirmada.png`, fullPage: true });
  await admin.goto(`${BASE}/compras/ordens/${L.po.id}`);
  await admin.getByTestId('od-receipt').filter({ hasText: 'Recebida em parte' }).waitFor();
  await admin.getByTestId('od-receipts').getByText(/[A-Z]{2}\d+\/\d+/).waitFor();
  await admin.getByTestId('od-receive').waitFor();
  const bal = await api('GET', `inventory/stock/balances?warehouseId=${L.wh.id}`);
  const q = bal.filter((b) => b.product?.id === L.prod.id || b.productId === L.prod.id);
  if (!JSON.stringify(q).includes('6.000000')) throw new Error(`saldo inesperado ${JSON.stringify(q).slice(0, 300)}`);
});

await step('segunda recepção completa a ordem; estorno com motivo devolve a ordem a "em parte"', async () => {
  await store.goto(`${BASE}/compras/recepcoes/nova?orderId=${L.po.id}`);
  const l1 = store.getByTestId('rl-1');
  if ((await l1.getByTestId('rl-qty').inputValue()) !== '4') throw new Error('a recusada contou como recebida');
  await l1.getByTestId('rl-lot').fill(`L-${S}`);
  await l1.getByTestId('rl-expiry').fill(day(200));
  await store.getByRole('button', { name: 'Registar rascunho' }).click();
  await toastOn(store)(/Recepção registada/);
  await store.getByTestId('rd-confirm').click();
  await confirmOn(store)('Confirmar');
  await toastOn(store)(/Recepção confirmada/);
  await admin.reload();
  await admin.getByTestId('od-receipt').filter({ hasText: /^Recebida$/ }).waitFor();
  if (await admin.getByTestId('od-receive').count()) throw new Error('ainda "Receber" numa ordem recebida');
  await store.getByTestId('rd-reverse').click();
  await store.getByTestId('rd-reason-ok').click();
  await store.getByRole('dialog').getByText(/Indique o motivo/).first().waitFor();
  await store.getByTestId('rd-reason').fill('Guia trocada');
  await store.getByTestId('rd-reason-ok').click();
  await toastOn(store)(/Recepção estornada/);
  await store.getByTestId('rd-status').filter({ hasText: 'Estornada' }).waitFor();
  await admin.reload();
  await admin.getByTestId('od-receipt').filter({ hasText: 'Recebida em parte' }).waitFor();
});

await step('telemóvel (390 px): recepção sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await store.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(store.url());
  await mp.getByTestId('rd-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/02-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
