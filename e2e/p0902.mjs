import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const req = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: compras e inventário activos, série, etapas, produto e perfis (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  L.dept = (await api('GET', 'organization/departments'))[0];
  await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'PURCHASE_REQUISITION', code: `RC${S}`, prefix: `RC${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CH${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `U${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BB-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const members = await api('GET', 'members?limit=50');
  const id = (e) => members.find((m) => m.email === e);
  const grant = async (email, code, perms) => {
    const role = await api('POST', 'roles', { code: `${code}_${S}`, name: `${code} ${S}`, permissionCodes: perms });
    const m = id(email);
    await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  };
  await grant('colaborador@demo.invalid', 'pede', ['procurement.requisitions.request']);
  await grant('aprovacao@demo.invalid', 'aprova', ['procurement.requisitions.approve']);
  await login(req, 'colaborador@demo.invalid');
  await login(appr, 'aprovacao@demo.invalid');
});

await step('nova requisição pela navegação: duas linhas, total recalculado, rascunho', async () => {
  await req.getByRole('link', { name: 'Requisições de compra' }).first().click();
  await req.waitForURL(/\/compras\/requisicoes$/);
  await req.getByTestId('pr-new').click();
  await req.getByTestId('rf-dept').selectOption(L.dept.id);
  await req.getByTestId('rf-priority').selectOption('HIGH');
  await req.getByTestId('rf-needed').fill(day(10));
  await req.getByTestId('rf-purpose').fill(`Reparação da bombagem ${S}`);
  const l0 = req.getByTestId('rl-0');
  await l0.getByTestId('rl-product').selectOption(L.prod.id);
  await l0.getByTestId('rl-qty').fill('10');
  await l0.getByTestId('rl-price').fill('1000');
  await l0.getByTestId('rl-tax').fill('14');
  await req.getByTestId('rf-add-line').click();
  const l1 = req.getByTestId('rl-1');
  await l1.getByTestId('rl-desc').fill('Serviço de reparação');
  await l1.getByTestId('rl-price').fill('2500,5');
  await req.getByTestId('rf-total').filter({ hasText: '13 900,50' }).waitFor();
  await req.getByRole('button', { name: 'Criar rascunho' }).click();
  await toastOn(req)(/Rascunho criado/);
  await req.waitForURL(/\/compras\/requisicoes\/[0-9a-f-]{36}$/);
  L.url = req.url();
  await req.getByTestId('rd-status').filter({ hasText: 'Rascunho' }).waitFor();
});

await step('pedir aprovação: recebe número; quem pede não pode aprovar', async () => {
  await req.getByTestId('rd-submit').click();
  await confirmOn(req)('Pedir aprovação');
  await toastOn(req)(/Aprovação pedida/);
  await req.getByTestId('rd-status').filter({ hasText: 'Em aprovação' }).waitFor();
  await req.getByRole('heading', { name: /Requisição RC\d+\/\d+/ }).waitFor();
  if (await req.getByTestId('rd-approve').count()) throw new Error('quem pede vê Aprovar');
  await req.screenshot({ path: `${OUT}/01-pedida.png`, fullPage: true });
});

await step('o aprovador encontra-a em "à espera da minha decisão" e aprova', async () => {
  await appr.goto(`${BASE}/compras/requisicoes?awaitingMe=true`);
  await appr.getByRole('row').filter({ hasText: `Reparação da bombagem ${S}` }).getByRole('link').first().click();
  await appr.getByTestId('rd-approve').click();
  await confirmOn(appr)('Aprovar');
  await toastOn(appr)(/Requisição aprovada/);
  await appr.getByTestId('rd-status').filter({ hasText: 'Aprovada' }).waitFor();
  await appr.getByTestId('rd-approval').getByText('Aprovada').waitFor();
});

await step('necessidades consolidadas e fecho do resto pelo comprador', async () => {
  await admin.goto(`${BASE}/compras/requisicoes/necessidades`);
  await admin.getByTestId('dm-q').fill(`BB-${S}`);
  await admin.getByRole('button', { name: 'Filtrar' }).click();
  const row = admin.getByTestId('dm-table').getByRole('row').filter({ hasText: `BB-${S}` });
  await row.getByText('10').first().waitFor();
  await row.getByText('10 000,00').waitFor();
  await admin.screenshot({ path: `${OUT}/02-necessidades.png`, fullPage: true });
  await row.getByRole('link').first().click();
  await admin.getByTestId('rd-close').click();
  await admin.getByTestId('rd-reason').fill('Comprado por contrato-quadro');
  await admin.getByTestId('rd-reason-ok').click();
  await toastOn(admin)(/Resto fechado/);
  await admin.getByTestId('rd-status').filter({ hasText: 'Fechada' }).waitFor();
  await admin.goto(`${BASE}/compras/requisicoes/necessidades`);
  await admin.getByTestId('dm-q').fill(`BB-${S}`);
  await admin.getByRole('button', { name: 'Filtrar' }).click();
  await admin.getByTestId('dm-table').getByText('Nada em aberto.').waitFor();
});

await step('recusa com motivo e cópia em rascunho', async () => {
  const api2 = apiOn(req);
  let r = await api2('POST', 'procurement/requisitions', {
    departmentId: L.dept.id, neededBy: day(5), purpose: `Toner ${S}`,
    lines: [{ description: 'Toner preto', quantity: '4', estimatedUnitPrice: '15000' }],
  });
  r = await api2('POST', `procurement/requisitions/${r.id}/submit`, { expectedVersion: r.version });
  await appr.goto(`${BASE}/compras/requisicoes/${r.id}`);
  await appr.getByTestId('rd-reject').click();
  await appr.getByTestId('rd-reason-ok').click();
  await appr.getByRole('dialog').getByText(/Indique o motivo/).first().waitFor();
  await appr.getByTestId('rd-reason').fill('Há toner no armazém');
  await appr.getByTestId('rd-reason-ok').click();
  await toastOn(appr)(/Requisição recusada/);
  await appr.getByTestId('rd-status').filter({ hasText: 'Recusada' }).waitFor();
  await req.goto(`${BASE}/compras/requisicoes/${r.id}`);
  await req.getByText('Recusada: Há toner no armazém').waitFor();
  await req.getByTestId('rd-copy').click();
  await toastOn(req)(/Cópia criada/);
  await req.getByTestId('rd-status').filter({ hasText: 'Rascunho' }).waitFor();
});

await step('telemóvel (390 px): requisição sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await req.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.url);
  await mp.getByTestId('rd-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
