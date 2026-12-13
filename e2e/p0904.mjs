import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: pedido fechado com três propostas (AOA, EUR com alternativa, AOA) e perfis (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'RFQ', code: `PA${S}`, prefix: `PA${S}/` });
  await api('POST', 'exchange-rates', { fromCurrency: 'EUR', toCurrency: 'AOA', rate: '1000', validOn: day(-1) }).catch(() => {});
  const un = await api('POST', 'inventory/settings/uoms', { code: `V${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const prod = await api('POST', 'inventory/products', { sku: `BA-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const members = await api('GET', 'members?limit=50');
  const grant = async (email, code, perms) => {
    const role = await api('POST', 'roles', { code: `${code}_${S}`, name: `${code} ${S}`, permissionCodes: perms });
    const m = members.find((x) => x.email === email);
    await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  };
  await grant('aprovacao@demo.invalid', 'adjudica', ['procurement.suppliers.approve', 'procurement.rfqs.approve']);
  await login(appr, 'aprovacao@demo.invalid');
  const api2 = apiOn(appr);
  L.sup = [];
  for (const n of [1, 2, 3]) {
    let s = await api('POST', 'procurement/suppliers', {
      supplierType: 'GOODS', currency: 'AOA',
      partner: { code: `FA${S}-${n}`, name: `Fornecedor ${n} ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}000${n}`, countryCode: 'AO' },
    });
    s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
    L.sup.push(await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version }));
  }
  let r = await api('POST', 'procurement/rfqs', {
    legalEntityId: L.le.id, title: `Bombagem ${S}`, closesAt: new Date(Date.now() + 86_400_000).toISOString(),
    supplierIds: L.sup.map((x) => x.id),
    lines: [{ productId: prod.id, quantity: '10' }, { description: `Instalação ${S}`, quantity: '1' }],
  });
  r = await api('POST', `procurement/rfqs/${r.id}/issue`, { expectedVersion: r.version });
  const [L1, L2] = r.lines.map((l) => l.id);
  const quote = (i, extra) => api('POST', `procurement/rfqs/${r.id}/quotes`, { supplierId: L.sup[i].id, validUntil: day(30), ...extra });
  await quote(0, { deliveryDays: 10, paymentTermsDays: 30, lines: [
    { rfqLineId: L1, quantity: '10', unitPrice: '1000', taxRate: '14' }, { rfqLineId: L2, quantity: '1', unitPrice: '50000' }] });
  await quote(1, { currency: 'EUR', deliveryDays: 20, paymentTermsDays: 30, lines: [
    { rfqLineId: L1, quantity: '10', unitPrice: '1', taxRate: '14' },
    { rfqLineId: L1, alternativeNo: 1, description: 'Modelo económico', quantity: '10', unitPrice: '0.9', taxRate: '14' },
    { rfqLineId: L2, quantity: '1', unitPrice: '60' }] });
  r = await quote(2, { deliveryDays: 5, paymentTermsDays: 60, lines: [{ rfqLineId: L1, quantity: '10', unitPrice: '950', taxRate: '14' }] });
  r = await api('POST', `procurement/rfqs/${r.id}/open`, { expectedVersion: r.version });
  L.rfq = r;
});

await step('mapa comparativo: pesos que somam 100%, notas de qualidade, a melhor por linha', async () => {
  await admin.goto(`${BASE}/compras/cotacoes/${L.rfq.id}`);
  await admin.getByTestId('qd-compare').filter({ hasText: 'Comparar e adjudicar' }).click();
  await admin.waitForURL(/\/adjudicacao$/);
  await admin.getByTestId('aw-sum').filter({ hasText: '100%' }).waitFor();
  await admin.getByTestId('aw-w-price').fill('50');
  await admin.getByTestId('aw-sum').filter({ hasText: '90%' }).waitFor();
  await admin.getByTestId('aw-recalc').click();
  await admin.getByText('Os pesos têm de somar 100%.').first().waitFor();
  await admin.getByTestId('aw-w-price').fill('60');
  for (const [n, v] of [[1, '80'], [2, '70'], [3, '90']])
    await admin.getByLabel(`Qualidade de FA${S}-${n}`).fill(v);
  await admin.getByTestId('aw-recalc').click();
  const l1 = admin.getByTestId('aw-line').nth(0);
  const best = l1.getByTestId('aw-offer').filter({ has: admin.getByTestId('aw-best') });
  await best.filter({ hasText: `FA${S}-3` }).waitFor();
  await best.getByText('94,84').waitFor();
  await l1.getByTestId('aw-offer').filter({ hasText: 'Modelo económico' }).getByText('900').first().waitFor();
  await admin.getByTestId('aw-suppliers').getByRole('row').filter({ hasText: `FA${S}-2` }).getByText('71 400,00').waitFor();
  await admin.screenshot({ path: `${OUT}/01-mapa.png`, fullPage: true });
});

await step('adjudicar por linha e fornecedor: escolha que não é a melhor exige motivo; justificação', async () => {
  await admin.getByTestId('aw-suggest').click();
  const l2 = admin.getByTestId('aw-line').nth(1);
  const s1qty = l2.getByTestId('aw-offer').filter({ hasText: `FA${S}-1` }).getByTestId('aw-qty');
  await admin.waitForFunction((el) => el.value === '1', await s1qty.elementHandle());
  await l2.getByTestId('aw-offer').filter({ hasText: `FA${S}-1` }).getByTestId('aw-qty').fill('');
  await l2.getByTestId('aw-offer').filter({ hasText: `FA${S}-2` }).getByTestId('aw-qty').fill('1');
  await admin.getByRole('button', { name: 'Preparar adjudicação' }).click();
  await admin.getByTestId('aw-line-error').filter({ hasText: `Linha 2 · FA${S}-2` }).waitFor();
  await admin.getByText('Justifique a adjudicação').first().waitFor();
  await l2.getByTestId('aw-reason').fill('Instalador certificado pelo fabricante');
  await admin.getByTestId('aw-justification').fill('Melhor pontuação na bomba; instalação certificada.');
  await admin.getByRole('button', { name: 'Preparar adjudicação' }).click();
  await toastOn(admin)(/Adjudicação preparada/);
  await admin.waitForURL(/\/compras\/adjudicacoes\/[0-9a-f-]{36}$/);
  L.awardUrl = admin.url();
  await admin.getByTestId('ad-status').filter({ hasText: 'Em preparação' }).waitFor();
  await admin.getByTestId('ad-total').filter({ hasText: '70 830,00 AOA' }).waitFor();
  await admin.getByTestId('ad-reason').filter({ hasText: 'Instalador certificado' }).waitFor();
  if ((await admin.getByTestId('ad-lines').getByRole('row').count()) !== 3) throw new Error('esperava 2 linhas adjudicadas');
});

await step('submeter: fica fixa; quem submeteu não pode aprovar', async () => {
  await admin.getByTestId('ad-submit').click();
  await confirmOn(admin)('Submeter');
  await toastOn(admin)(/Adjudicação submetida/);
  await admin.getByTestId('ad-status').filter({ hasText: 'Em aprovação' }).waitFor();
  await admin.getByTestId('ad-blocked').waitFor();
  if (await admin.getByTestId('ad-approve').count()) throw new Error('quem submeteu vê Aprovar');
  await admin.screenshot({ path: `${OUT}/02-submetida.png`, fullPage: true });
});

await step('o aprovador encontra-a em "por aprovar", aprova e o pedido fica adjudicado', async () => {
  await appr.goto(`${BASE}/compras/cotacoes?pendingAward=true`);
  await appr.getByRole('row').filter({ hasText: `Bombagem ${S}` }).getByRole('link').first().click();
  await appr.getByTestId('qd-awards').getByRole('link').first().click();
  await appr.getByTestId('ad-approve').click();
  await confirmOn(appr)('Aprovar');
  await toastOn(appr)(/Adjudicação aprovada/);
  await appr.getByTestId('ad-status').filter({ hasText: 'Aprovada' }).waitFor();
  await appr.goto(`${BASE}/compras/cotacoes/${L.rfq.id}`);
  await appr.getByTestId('qd-status').filter({ hasText: 'Adjudicado' }).waitFor();
  await appr.getByTestId('qd-history').locator('li', { hasText: ' · Adjudicado' }).first().waitFor();
});

await step('telemóvel (390 px): mapa comparativo sem deslocamento horizontal da página', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(`${BASE}/compras/cotacoes/${L.rfq.id}/adjudicacao`);
  await mp.getByTestId('aw-line').first().waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
