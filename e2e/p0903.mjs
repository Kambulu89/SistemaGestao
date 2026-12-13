import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const viewer = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: séries, requisição aprovada, dois fornecedores homologados e perfis (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  L.dept = (await api('GET', 'organization/departments'))[0];
  await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'PURCHASE_REQUISITION', code: `RC${S}`, prefix: `RC${S}/` });
  await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'RFQ', code: `PC${S}`, prefix: `PC${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `U${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BQ-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const members = await api('GET', 'members?limit=50');
  const grant = async (email, code, perms) => {
    const role = await api('POST', 'roles', { code: `${code}_${S}`, name: `${code} ${S}`, permissionCodes: perms });
    const m = members.find((x) => x.email === email);
    await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  };
  await grant('aprovacao@demo.invalid', 'homolog', ['procurement.requisitions.approve', 'procurement.suppliers.approve']);
  await grant('colaborador@demo.invalid', 'leitor_pc', ['procurement.rfqs.read']);
  await login(appr, 'aprovacao@demo.invalid');
  await login(viewer, 'colaborador@demo.invalid');
  const api2 = apiOn(appr);
  L.sup = [];
  for (const n of [1, 2]) {
    let s = await api('POST', 'procurement/suppliers', {
      supplierType: 'GOODS', currency: 'AOA',
      partner: { code: `FQ${S}-${n}`, name: `Fornecedor ${n} ${S}`, partnerType: 'ORGANIZATION', taxId: `5${S}000${n}`, countryCode: 'AO' },
    });
    s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
    L.sup.push(await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version }));
  }
  let r = await api('POST', 'procurement/requisitions', {
    departmentId: L.dept.id, neededBy: day(20), purpose: `Bombagem ${S}`,
    lines: [{ productId: L.prod.id, quantity: '10', estimatedUnitPrice: '1000' }],
  });
  r = await api('POST', `procurement/requisitions/${r.id}/submit`, { expectedVersion: r.version });
  await api2('POST', `procurement/requisitions/${r.id}/approve`, { expectedVersion: r.version });
});

await step('das necessidades consolidadas para um novo pedido de cotação, com dois convidados', async () => {
  await admin.getByRole('link', { name: 'Necessidades consolidadas' }).first().click();
  await admin.waitForURL(/necessidades/);
  await admin.getByTestId('dm-q').fill(`BQ-${S}`);
  await admin.getByRole('button', { name: 'Filtrar' }).click();
  await admin.getByTestId('dm-table').getByRole('row').filter({ hasText: `BQ-${S}` }).getByTestId('dm-quote').click();
  await admin.waitForURL(/\/compras\/cotacoes\/nova/);
  const l0 = admin.getByTestId('ql-0');
  await l0.getByText(/[A-Z]{2}\d+\/\d+/).waitFor();
  if ((await l0.getByTestId('ql-qty').inputValue()) !== '10') throw new Error('quantidade em aberto não veio');
  await admin.getByTestId('qf-title').fill(`Bombas ${S}`);
  await admin.getByTestId('qf-specs').fill('Bomba centrífuga 2 cv, garantia de 12 meses.');
  const sup = admin.getByTestId('qf-suppliers');
  await sup.getByLabel(`FQ${S}-1 — Fornecedor 1 ${S}`).check();
  await sup.getByLabel(`FQ${S}-2 — Fornecedor 2 ${S}`).check();
  if (!(await admin.getByTestId('qf-sealed').isChecked())) throw new Error('envelope fechado não é o padrão');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toastOn(admin)(/Rascunho criado/);
  await admin.waitForURL(/\/compras\/cotacoes\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('qd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('qd-invitations').getByText(`Fornecedor 2 ${S}`).waitFor();
});

await step('emitir: recebe número e fica aberto a propostas', async () => {
  await admin.getByTestId('qd-issue').click();
  await confirmOn(admin)('Emitir');
  await toastOn(admin)(/Pedido emitido/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Aberto a propostas' }).waitFor();
  await admin.getByRole('heading', { name: /Pedido de cotação [A-Z]{2}\d+\/\d+/ }).waitFor();
});

await step('registar proposta com alternativa: total calculado, valores ocultos (envelope fechado)', async () => {
  await admin.getByTestId('qd-quote').click();
  const d = admin.getByRole('dialog');
  await d.getByTestId('qq-supplier').selectOption(L.sup[0].id);
  await d.getByTestId('qq-ref').fill(`PROP-${S}`);
  await d.getByTestId('qq-valid').fill(day(30));
  await d.getByTestId('qq-delivery').fill('10');
  const l0 = d.getByTestId('qq-line-0');
  await l0.getByTestId('qq-price').fill('1500');
  await l0.getByTestId('qq-tax').fill('14');
  await l0.getByTestId('qq-alt').click();
  const l1 = d.getByTestId('qq-line-1');
  await l1.getByLabel('Descrição da alternativa').fill('Bomba 3 cv');
  await l1.getByTestId('qq-price').fill('1800');
  await d.getByTestId('qq-total').filter({ hasText: '17 100,00' }).waitFor();
  await d.getByTestId('qq-save').click();
  await toastOn(admin)(/Proposta registada \(envelope fechado\)/);
  await admin.getByTestId('qd-sealed').filter({ hasText: '1 proposta(s)' }).waitFor();
  if (await admin.getByTestId('qd-quote-total').count()) throw new Error('valor visível com envelope fechado');
  await admin.screenshot({ path: `${OUT}/01-envelope.png`, fullPage: true });
  // O leitor também não vê valores, nem botões de gestão.
  await viewer.goto(L.url);
  await viewer.getByTestId('qd-sealed').waitFor();
  if (await viewer.getByTestId('qd-quote-total').count()) throw new Error('leitor vê valores');
  if (await viewer.getByTestId('qd-quote').count()) throw new Error('leitor vê Registar proposta');
});

await step('rever o pedido com motivo: revisão 1, proposta assinalada como de revisão anterior', async () => {
  await admin.getByTestId('qd-amend').click();
  const d = admin.getByRole('dialog');
  await d.getByTestId('qa-save').click();
  await d.getByText(/Indique o motivo/).first().waitFor();
  await d.getByTestId('qa-reason').fill('Mais duas bombas de reserva');
  await d.getByTestId('qa-qty').first().fill('12');
  await d.getByTestId('qa-save').click();
  await toastOn(admin)(/revisão 1/);
  await admin.getByTestId('qd-qty').filter({ hasText: '12' }).waitFor();
  await admin.getByTestId('qd-outdated').waitFor();
});

await step('recusa do segundo fornecedor e abertura antes do prazo: valores visíveis', async () => {
  await admin.getByTestId('qd-decline').click();
  await admin.getByTestId('qd-reason').fill('Sem stock');
  await admin.getByTestId('qd-reason-ok').click();
  await toastOn(admin)(/Recusa registada/);
  await admin.getByTestId('qd-open').click();
  await confirmOn(admin)('Abrir');
  await toastOn(admin)(/Propostas abertas/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Propostas abertas' }).waitFor();
  await admin.getByTestId('qd-quote-total').filter({ hasText: '17 100,00 AOA' }).waitFor();
  await admin.getByRole('cell', { name: /Alternativa 1 Bomba 3 cv/ }).waitFor();
  await admin.screenshot({ path: `${OUT}/02-abertas.png`, fullPage: true });
  await viewer.reload();
  await viewer.getByTestId('qd-quote-total').filter({ hasText: '17 100,00' }).waitFor();
});

await step('lista com estado e propostas; cronologia completa', async () => {
  await admin.getByRole('link', { name: 'Pedidos de cotação' }).first().click();
  await admin.waitForURL(/\/compras\/cotacoes$/);
  const row = admin.getByRole('row').filter({ hasText: `Bombas ${S}` });
  await row.getByTestId('rfq-status').filter({ hasText: 'Propostas abertas' }).waitFor();
  await row.getByRole('link').first().click();
  for (const t of ['Criado', 'Emitido', 'Proposta registada', 'Revisto', 'Convite declinado', 'Propostas abertas'])
    await admin.getByTestId('qd-history').locator('li', { hasText: ` · ${t}` }).first().waitFor();
});

await step('telemóvel (390 px): pedido sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.url);
  await mp.getByTestId('qd-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
