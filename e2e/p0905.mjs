import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: requisição aprovada, fornecedor homologado, armazém, séries, etapa e perfis (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  L.dept = (await api('GET', 'organization/departments'))[0];
  for (const [t, c] of [['PURCHASE_REQUISITION', 'RO'], ['PURCHASE_ORDER', 'OC']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CO${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `O${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BO-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  L.wh = await api('POST', 'inventory/warehouses', { code: `W${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const grant = async (email, code, perms) => {
    const role = await api('POST', 'roles', { code: `${code}_${S}`, name: `${code} ${S}`, permissionCodes: perms });
    const m = members.find((x) => x.email === email);
    await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  };
  await grant('aprovacao@demo.invalid', 'encomenda', ['procurement.suppliers.approve', 'procurement.requisitions.approve', 'procurement.orders.approve']);
  await login(appr, 'aprovacao@demo.invalid');
  const api2 = apiOn(appr);
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FO${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `7${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  L.sup = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let r = await api('POST', 'procurement/requisitions', {
    departmentId: L.dept.id, neededBy: day(20), purpose: `Bombagem ${S}`,
    lines: [{ productId: L.prod.id, quantity: '10', estimatedUnitPrice: '1000' }],
  });
  r = await api('POST', `procurement/requisitions/${r.id}/submit`, { expectedVersion: r.version });
  L.req = await api2('POST', `procurement/requisitions/${r.id}/approve`, { expectedVersion: r.version });
});

await step('das necessidades para uma nova ordem: linha da requisição, desconto, imposto e total no ecrã', async () => {
  await admin.goto(`${BASE}/compras/requisicoes/necessidades`);
  await admin.getByTestId('dm-q').fill(`BO-${S}`);
  await admin.getByRole('button', { name: 'Filtrar' }).click();
  await admin.getByTestId('dm-table').getByRole('row').filter({ hasText: `BO-${S}` }).getByTestId('dm-order').click();
  await admin.waitForURL(/\/compras\/ordens\/nova/);
  const l0 = admin.getByTestId('ol-0');
  await l0.getByText(/[A-Z]{2}\d+\/\d+|[A-Z]{2}\d+\/\d+/).waitFor();
  await admin.getByTestId('of-supplier').selectOption(L.sup.id);
  if ((await admin.getByTestId('of-terms').inputValue()) !== '30') throw new Error('prazo do fornecedor não veio');
  await l0.getByTestId('ol-price').fill('1000');
  await l0.getByTestId('ol-discount').fill('10');
  await l0.getByTestId('ol-tax').fill('14');
  await admin.getByTestId('of-add-line').click();
  const l1 = admin.getByTestId('ol-1');
  await l1.getByTestId('ol-desc').fill('Transporte');
  await l1.getByTestId('ol-price').fill('5000');
  await admin.getByTestId('of-total').filter({ hasText: '15 260,00' }).waitFor();
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toastOn(admin)(/Rascunho criado/);
  await admin.waitForURL(/\/compras\/ordens\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('od-approval').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('od-receipt').filter({ hasText: 'Por receber' }).waitFor();
  await admin.getByTestId('od-invoice').filter({ hasText: 'Por facturar' }).waitFor();
});

await step('pedir aprovação sem armazém é recusado; com armazém fica em aprovação e quem pede não aprova', async () => {
  await admin.getByTestId('od-submit').click();
  await confirmOn(admin)('Pedir aprovação');
  await admin.getByTestId('od-error').getByText(/Há produtos armazenáveis/).waitFor();
  await admin.getByTestId('od-edit').click();
  await admin.getByTestId('of-warehouse').selectOption(L.wh.id);
  await admin.getByRole('button', { name: 'Guardar' }).click();
  await toastOn(admin)(/Ordem guardada/);
  await admin.getByTestId('od-submit').click();
  await confirmOn(admin)('Pedir aprovação');
  await toastOn(admin)(/Aprovação pedida/);
  await admin.getByTestId('od-approval').filter({ hasText: 'Em aprovação' }).waitFor();
  if (await admin.getByTestId('od-approve').count()) throw new Error('quem pede vê Aprovar');
});

await step('o aprovador encontra-a "à espera" e aprova; emissão com número; requisição encomendada', async () => {
  await appr.goto(`${BASE}/compras/ordens?awaitingMe=true`);
  await appr.getByRole('row').filter({ hasText: `FO${S}` }).getByRole('link').first().click();
  await appr.getByTestId('od-approve').click();
  await confirmOn(appr)('Aprovar');
  await appr.getByTestId('od-approval').filter({ hasText: 'Aprovada' }).waitFor();
  await admin.reload();
  await admin.getByTestId('od-issue-btn').click();
  await confirmOn(admin)('Emitir');
  await toastOn(admin)(/Ordem emitida/);
  await admin.getByRole('heading', { name: /Ordem de compra [A-Z]{2}\d+\/\d+/ }).waitFor();
  L.number = (await admin.getByRole('heading', { level: 1 }).textContent()).match(/[A-Z]{2}\d+\/\d+/)[0];
  await admin.getByTestId('od-issue').filter({ hasText: 'Emitida a revisão 0' }).waitFor();
  const req = await api('GET', `procurement/requisitions/${L.req.id}`);
  if (req.status !== 'ORDERED') throw new Error(`requisição em ${req.status}`);
  await admin.screenshot({ path: `${OUT}/01-emitida.png`, fullPage: true });
});

await step('rever a ordem emitida: motivo, edição, nova aprovação e emissão da revisão com o mesmo número', async () => {
  await admin.getByTestId('od-revise').click();
  await admin.getByTestId('od-reason-ok').click();
  await admin.getByRole('dialog').getByText(/Indique o motivo/).first().waitFor();
  await admin.getByTestId('od-reason').fill('Transporte renegociado');
  await admin.getByTestId('od-reason-ok').click();
  await admin.waitForURL(/\/editar$/);
  await admin.getByTestId('ol-1').getByTestId('ol-price').fill('4000');
  await admin.getByTestId('of-total').filter({ hasText: '14 260,00' }).waitFor();
  await admin.getByRole('button', { name: 'Guardar' }).click();
  await toastOn(admin)(/Ordem guardada/);
  await admin.getByTestId('od-submit').click();
  await confirmOn(admin)('Pedir aprovação');
  await toastOn(admin)(/Aprovação pedida/);
  await appr.reload();
  await appr.getByTestId('od-approve').click();
  await confirmOn(appr)('Aprovar');
  await appr.getByTestId('od-approval').filter({ hasText: 'Aprovada' }).waitFor();
  await admin.reload();
  await admin.getByTestId('od-issue-btn').filter({ hasText: 'Emitir revisão' }).click();
  await confirmOn(admin)('Emitir');
  await toastOn(admin)(/Ordem emitida/);
  await admin.getByRole('heading', { name: `Ordem de compra ${L.number} · rev. 1` }).waitFor();
  await admin.getByTestId('od-revisions').getByText('Transporte renegociado').waitFor();
  await admin.getByTestId('od-total').filter({ hasText: '14 260,00' }).waitFor();
  await admin.screenshot({ path: `${OUT}/02-revisao.png`, fullPage: true });
});

await step('telemóvel (390 px): ordem sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.url);
  await mp.getByTestId('od-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
