import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const toast = toastOn(admin);
const toast2 = toastOn(appr);
const confirm2 = confirmOn(appr);
const L = {};
const pick = async (p, testid, text) => {
  await p.getByTestId(testid).locator('input').fill(text);
  await p.getByRole('option', { name: new RegExp(text) }).first().click();
};

await step('preparar: produto, segmento, clientes e quem aprova preços (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `P${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.product = await api('POST', 'inventory/products', {
    sku: `SUMO-${S}`, name: `Sumo ${S}`, productType: 'STOCKABLE', baseUomId: un.id, currency: 'AOA', salePrice: '120',
  });
  L.segment = await api('POST', 'sales/segments', { code: `R${S}`, name: `Revenda ${S}` });
  L.c1 = await api('POST', 'sales/customers', {
    currency: 'AOA', segmentId: L.segment.id,
    partner: { code: `CP${S}`, name: `Cliente preço ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0002`, countryCode: 'AO' },
  });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `precos_${S}`, name: `aprovar preços ${S}`, permissionCodes: ['sales.prices.read', 'sales.prices.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  await admin.goto(`${BASE}/painel`);
});

await step('tabela do segmento criada pela navegação, com dois escalões', async () => {
  await admin.getByRole('link', { name: 'Tabelas de preços', exact: true }).first().click();
  await admin.waitForURL(/\/vendas\/precos$/);
  await admin.getByTestId('pl-new').click();
  await admin.getByTestId('plf-code').fill(`RV${S}`);
  await admin.getByTestId('plf-name').fill(`Revenda ${S}`);
  await admin.getByTestId('plf-target').selectOption('SEGMENT');
  await admin.getByTestId('plf-segment').selectOption({ label: `R${S} — Revenda ${S}` });
  await admin.getByTestId('plf-from').fill('2026-01-01');
  await admin.getByRole('button', { name: 'Criar tabela' }).click();
  await admin.waitForURL(/\/vendas\/precos\/[0-9a-f-]{36}$/);
  L.listUrl = admin.url();
  for (const [min, price] of [['1', '100'], ['10', '90']]) {
    await admin.getByTestId('pd-line-new').click();
    await pick(admin, 'pd-l-product', `SUMO-${S}`);
    await admin.getByTestId('pd-l-min').fill(min);
    await admin.getByTestId('pd-l-price').fill(price);
    await admin.getByTestId('pd-ok').click();
    await toast(/Preço guardado/);
  }
  await admin.getByRole('row').filter({ hasText: '90,00' }).waitFor();
});

await step('submeter; quem submeteu não vê "Aprovar"; outra pessoa aprova', async () => {
  await admin.getByTestId('pd-submit').click();
  await toast(/submetida/);
  await admin.getByTestId('pd-status').filter({ hasText: 'Para aprovação' }).waitFor();
  await admin.getByText('outra pessoa tem de a aprovar').waitFor();
  if (await admin.getByTestId('pd-approve').count()) throw new Error('quem submeteu pode aprovar');
  await appr.goto(L.listUrl);
  await appr.getByTestId('pd-approve').click();
  await confirm2('Aprovar');
  await toast2(/aprovada/);
  await appr.getByTestId('pd-status').filter({ hasText: 'Activa' }).waitFor();
  await admin.reload();
  await admin.getByTestId('pd-status').filter({ hasText: 'Activa' }).waitFor();
  if (await admin.getByTestId('pd-line-new').count()) throw new Error('tabela activa editável');
});

await step('regra de desconto de 10 % para o produto, aprovada por outra pessoa', async () => {
  await admin.goto(`${BASE}/vendas/descontos/novo`);
  await admin.getByTestId('drf-code').fill(`D${S}`);
  await admin.getByTestId('drf-name').fill(`Campanha ${S}`);
  await admin.getByTestId('drf-pct').fill('10');
  await admin.getByTestId('drf-scope').selectOption('PRODUCT');
  await pick(admin, 'drf-product', `SUMO-${S}`);
  await admin.getByTestId('drf-from').fill('2026-01-01');
  await admin.getByRole('button', { name: 'Criar regra' }).click();
  await admin.waitForURL(/\/vendas\/descontos\/[0-9a-f-]{36}$/);
  await admin.getByTestId('rd-submit').click();
  await toast(/submetida/);
  await appr.goto(admin.url());
  await appr.getByTestId('rd-approve').click();
  await confirm2('Aprovar');
  await toast2(/aprovada/);
  await appr.getByTestId('rd-status').filter({ hasText: 'Activa' }).waitFor();
});

await step('limite do segmento (5 %) definido por quem aprova', async () => {
  await appr.goto(`${BASE}/vendas/limites-desconto`);
  await appr.getByTestId('lm-new').click();
  await appr.getByTestId('lm-target').selectOption('SEGMENT');
  await appr.getByTestId('lm-segment').selectOption({ label: `R${S} — Revenda ${S}` });
  await appr.getByTestId('lm-max').fill('5');
  await appr.getByTestId('lm-save').click();
  await toast2(/Limite guardado/);
  await appr.getByRole('row').filter({ hasText: `Segmento R${S}` }).filter({ hasText: '5 %' }).waitFor();
});

await step('consulta: escalão 10, regra 10 %, desconto manual acima do limite exige aprovação', async () => {
  await admin.goto(`${BASE}/vendas/consulta-precos`);
  await pick(admin, 'pc-customer', `CP${S}`);
  await admin.getByTestId('pc-date').fill('2026-06-01');
  await pick(admin, 'pc-product', `SUMO-${S}`);
  await admin.getByTestId('pc-qty').fill('12');
  await admin.getByTestId('pc-disc').fill('6');
  await admin.getByTestId('pc-run').click();
  const res = admin.getByTestId('pc-result');
  // 90 −10 % −6 % = 76,14; valor 12 × 76,14 = 913,68.
  const row = res.getByRole('row').filter({ hasText: `SUMO-${S}` });
  await row.filter({ hasText: `Tabela RV${S}` }).filter({ hasText: '76,14' }).filter({ hasText: '913,68' }).waitFor();
  await row.filter({ hasText: `D${S}` }).filter({ hasText: 'Desconto acima do limite' }).waitFor();
  await res.getByTestId('pc-approval').waitFor();
  await admin.getByTestId('pc-disc').fill('5');
  await admin.getByTestId('pc-run').click();
  await res.getByRole('row').filter({ hasText: '76,95' }).waitFor();
  if (await res.getByTestId('pc-approval').count()) throw new Error('5 % não devia precisar de aprovação');
});

await step('mudar preços: copiar para rascunho novo; inactivar a antiga com motivo', async () => {
  await admin.goto(L.listUrl);
  await admin.getByTestId('pd-copy').click();
  await admin.getByTestId('pd-c-code').fill(`RV${S}B`);
  await admin.getByTestId('pd-c-from').fill('2027-01-01');
  await admin.getByTestId('pd-ok').click();
  await toast(/rascunho/);
  await admin.getByTestId('pd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByRole('link', { name: `RV${S}`, exact: true }).waitFor();
  await admin.getByRole('row').filter({ hasText: '90,00' }).waitFor();
  await admin.goto(L.listUrl);
  await admin.getByTestId('pd-deactivate').click();
  await admin.getByTestId('pd-ok').click();
  await admin.getByRole('dialog').getByText(/motivo/i).first().waitFor();
  await admin.getByTestId('pd-reason').fill('Substituída pela de 2027');
  await admin.getByTestId('pd-ok').click();
  await toast(/inactivada/);
  await admin.getByTestId('pd-history').getByText('Substituída pela de 2027').waitFor();
});

await step('telemóvel: consulta de preços sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(`${BASE}/vendas/consulta-precos`);
  await m.getByTestId('pc-run').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
