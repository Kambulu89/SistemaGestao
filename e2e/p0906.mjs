import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};
const fmt = (iso) => iso.split('-').reverse().join('/');

await step('preparar: fornecedor homologado, produto, armazém, séries, etapa e perfis (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  for (const [t, c] of [['PURCHASE_CONTRACT', 'CT'], ['PURCHASE_ORDER', 'OC']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CK${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `K${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BK-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  L.wh = await api('POST', 'inventory/warehouses', { code: `X${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const grant = async (email, code, perms) => {
    const role = await api('POST', 'roles', { code: `${code}_${S}`, name: `${code} ${S}`, permissionCodes: perms });
    const m = members.find((x) => x.email === email);
    await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  };
  await grant('aprovacao@demo.invalid', 'contrata', ['procurement.suppliers.approve', 'procurement.contracts.approve', 'procurement.orders.approve']);
  await login(appr, 'aprovacao@demo.invalid');
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FK${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `8${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  L.sup = await apiOn(appr)('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
});

await step('novo contrato pela navegação: vigência, máximo, renovação, preço e SLA; pedir aprovação', async () => {
  await admin.getByRole('link', { name: 'Contratos de fornecedor' }).first().click();
  await admin.waitForURL(/\/compras\/contratos$/);
  await admin.getByTestId('ct-new').click();
  await admin.getByTestId('cf-le').selectOption(L.le.id);
  await admin.getByTestId('cf-supplier').selectOption(L.sup.id);
  await admin.getByTestId('cf-title').fill(`Bombas ${S}`);
  await admin.getByTestId('cf-object').fill('Fornecimento de bombas de água para as estações.');
  await admin.getByTestId('cf-end').fill(day(20));
  await admin.getByTestId('cf-max').fill('10000');
  await admin.getByTestId('cf-auto').check();
  await admin.getByTestId('cf-renewal').fill('12');
  await admin.getByTestId('cf-add-price').click();
  await admin.getByTestId('cp-0').getByTestId('cp-product').selectOption(L.prod.id);
  await admin.getByTestId('cp-0').getByTestId('cp-price').fill('1000');
  await admin.getByTestId('cf-add-sla').click();
  await admin.getByTestId('cs-0').getByTestId('cs-target').fill('7');
  await admin.getByTestId('cs-0').getByTestId('cs-penalty').fill('1% por dia de atraso');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toastOn(admin)(/Rascunho criado/);
  await admin.waitForURL(/\/compras\/contratos\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('cd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('cd-slas').getByText('1% por dia de atraso').waitFor();
  await admin.getByTestId('cd-submit').click();
  await confirmOn(admin)('Pedir aprovação');
  await toastOn(admin)(/Aprovação pedida/);
  await admin.getByTestId('cd-blocked').waitFor();
});

await step('outra pessoa aprova: número, activo e "a renovar"', async () => {
  await appr.goto(L.url);
  await appr.getByTestId('cd-approve').click();
  await confirmOn(appr)('Aprovar');
  await toastOn(appr)(/Contrato aprovado/);
  await appr.getByTestId('cd-status').filter({ hasText: 'Activo' }).waitFor();
  await appr.getByRole('heading', { name: /Contrato CT\d+\/\d+/ }).waitFor();
  await appr.getByTestId('cd-renewal-due').waitFor();
  L.contractId = L.url.split('/').pop();
});

await step('ordem com o contrato: preço sugerido, preço acima recusado, emissão consome o máximo', async () => {
  await admin.goto(`${BASE}/compras/ordens/nova`);
  await admin.getByTestId('of-le').selectOption(L.le.id);
  await admin.getByTestId('of-supplier').selectOption(L.sup.id);
  await admin.getByTestId('of-contract').selectOption(L.contractId);
  await admin.getByTestId('of-warehouse').selectOption(L.wh.id);
  const l0 = admin.getByTestId('ol-0');
  await l0.getByTestId('ol-product').selectOption(L.prod.id);
  if ((await l0.getByTestId('ol-price').inputValue()) !== '1000') throw new Error('preço do contrato não veio');
  await l0.getByTestId('ol-qty').fill('6');
  await l0.getByTestId('ol-tax').fill('14');
  await l0.getByTestId('ol-price').fill('1100');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await admin.getByText(/O contrato fixa 1000/).first().waitFor();
  await l0.getByTestId('ol-price').fill('1000');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toastOn(admin)(/Rascunho criado/);
  await admin.getByTestId('od-contract').getByText(/CT\d+\/\d+/).waitFor();
  await admin.getByTestId('od-submit').click();
  await confirmOn(admin)('Pedir aprovação');
  await toastOn(admin)(/Aprovação pedida/);
  L.order = admin.url();
  await appr.goto(L.order);
  await appr.getByTestId('od-approve').click();
  await confirmOn(appr)('Aprovar');
  await appr.getByTestId('od-approval').filter({ hasText: 'Aprovada' }).waitFor();
  await admin.reload();
  await admin.getByTestId('od-issue-btn').click();
  await confirmOn(admin)('Emitir');
  await toastOn(admin)(/Ordem emitida/);
  await admin.goto(L.url);
  await admin.getByTestId('cd-consumed').filter({ hasText: '6 000,00' }).waitFor();
  await admin.getByTestId('cd-remaining').filter({ hasText: '4 000,00' }).waitFor();
  await admin.getByTestId('cd-orders').getByText(/[A-Z]{2}\d+\/\d+/).waitFor();
  await admin.screenshot({ path: `${OUT}/01-consumo.png`, fullPage: true });
});

await step('renovação proposta com motivo e aprovada por outra pessoa: novo fim, sem alerta', async () => {
  await admin.getByTestId('cd-renew').click();
  await admin.waitForURL(/\/adenda\?kind=RENEWAL/);
  const end = await admin.getByTestId('cf-end').inputValue();
  if (!(end > day(300))) throw new Error(`fim proposto ${end}`);
  L.newEnd = end;
  await admin.getByRole('button', { name: 'Propor adenda' }).click();
  await admin.getByText('Indique o motivo.').first().waitFor();
  await admin.getByTestId('cf-reason').fill('Renovação anual');
  await admin.getByRole('button', { name: 'Propor adenda' }).click();
  await toastOn(admin)(/Adenda proposta/);
  await admin.getByTestId('cd-amendments').getByText('Pendente').waitFor();
  if (await admin.getByTestId('cd-am-approve').count()) throw new Error('quem propõe vê Aprovar');
  await appr.goto(L.url);
  await appr.getByTestId('cd-am-approve').click();
  await confirmOn(appr)('Aprovar e aplicar');
  await toastOn(appr)(/Adenda aplicada/);
  await appr.getByTestId('cd-end').filter({ hasText: fmt(L.newEnd) }).waitFor();
  if (await appr.getByTestId('cd-renewal-due').count()) throw new Error('ainda "a renovar"');
  await appr.getByTestId('cd-am-summary').first().filter({ hasText: fmt(L.newEnd) }).waitFor();
  await appr.screenshot({ path: `${OUT}/02-renovado.png`, fullPage: true });
});

await step('telemóvel (390 px): contrato sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.url);
  await mp.getByTestId('cd-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
