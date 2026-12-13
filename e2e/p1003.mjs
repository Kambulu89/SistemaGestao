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
const pick = async (p, loc, text) => {
  await loc.locator('input').fill(text);
  await p.getByRole('option', { name: new RegExp(text) }).first().click();
};
const dlg = () => admin.getByRole('dialog');
const send = async (channel, sentTo) => {
  await admin.getByTestId('qd-send').click();
  await admin.getByTestId('qd-channel').waitFor();
  if (await admin.getByTestId('qd-series').count())
    await admin.getByTestId('qd-series').selectOption({ label: `OR${S} (OR${S}-)` });
  await admin.getByTestId('qd-channel').selectOption(channel);
  if (sentTo) await admin.getByTestId('qd-sent-to').fill(sentTo);
  await admin.getByTestId('qd-ok').click();
  await toast(/Envio registado/);
};

await step('preparar: produto com preço de catálogo, cliente, série, limite e quem aprova (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'SALES_QUOTE', code: `OR${S}`, prefix: `OR${S}-` });
  const un = await api('POST', 'inventory/settings/uoms', { code: `Q${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  await api('POST', 'inventory/products', {
    sku: `GER-${S}`, name: `Gerador ${S}`, productType: 'STOCKABLE', baseUomId: un.id, currency: 'AOA', salePrice: '1000',
  });
  await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 15,
    partner: { code: `CO${S}`, name: `Cliente orçamento ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0003`, countryCode: 'AO' },
  });
  await api('PUT', 'sales/discount-limits', { targetType: 'GENERAL', maxPct: '5' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `orc_${S}`, name: `aprovar orçamentos ${S}`, permissionCodes: ['sales.quotes.read', 'sales.quotes.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  await admin.goto(`${BASE}/painel`);
});

await step('orçamento novo pela navegação: preço do catálogo, desconto 10 % e imposto 14 %', async () => {
  await admin.getByRole('link', { name: 'Orçamentos', exact: true }).first().click();
  await admin.waitForURL(/\/vendas\/orcamentos$/);
  await admin.getByTestId('qt-new').click();
  if (await admin.getByTestId('qf-le').isEnabled())
    await admin.getByTestId('qf-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('qf-customer'), `CO${S}`);
  await pick(admin, admin.getByTestId('qf-product').first(), `GER-${S}`);
  await admin.getByTestId('qf-qty').fill('2');
  await admin.getByTestId('qf-disc').fill('10');
  await admin.getByTestId('qf-tax').fill('14');
  await admin.getByRole('button', { name: 'Criar orçamento' }).click();
  await admin.waitForURL(/\/vendas\/orcamentos\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  // 1 000 −10 % = 900 × 2 = 1 800 + 14 % = 2 052,00.
  await admin.getByTestId('qd-total').filter({ hasText: '2 052,00' }).waitFor();
  await admin.getByTestId('qd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByRole('row').filter({ hasText: 'Desconto acima do limite' }).waitFor();
});

await step('submeter: desconto acima do limite aguarda outra pessoa, que aprova', async () => {
  await admin.getByTestId('qd-submit').click();
  await toast(/submetido/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Para aprovação' }).waitFor();
  await admin.getByText('outra pessoa tem de aprovar').waitFor();
  if (await admin.getByTestId('qd-approve').count()) throw new Error('quem submeteu pode aprovar');
  await appr.goto(L.url);
  await appr.getByTestId('qd-approve').click();
  await confirm2('Aprovar');
  await toast2(/aprovado/);
  await admin.reload();
  await admin.getByTestId('qd-status').filter({ hasText: 'Aprovado' }).waitFor();
});

await step('enviar por e-mail: número da série e versão 1 fotografada', async () => {
  await admin.getByTestId('qd-send').click();
  await admin.getByTestId('qd-channel').waitFor();
  if (await admin.getByTestId('qd-series').count())
    await admin.getByTestId('qd-series').selectOption({ label: `OR${S} (OR${S}-)` });
  await admin.getByTestId('qd-channel').selectOption('EMAIL');
  await admin.getByTestId('qd-ok').click();
  await dlg().getByText(/e-mail do destinatário/).waitFor();
  await admin.getByTestId('qd-sent-to').fill('compras@cliente.invalid');
  await admin.getByTestId('qd-ok').click();
  await toast(/Envio registado/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Enviado' }).waitFor();
  await admin.getByRole('heading', { name: new RegExp(`OR${S}-\\d+ · versão 1`) }).waitFor();
  await admin.getByTestId('qd-versions').getByText('Versão 1').waitFor();
});

await step('rever: versão 2 com o mesmo número; 3 unidades a 3 % ficam aprovadas logo', async () => {
  await admin.getByTestId('qd-revise').click();
  await admin.getByTestId('qd-reason').fill('Cliente pediu 3 unidades');
  await admin.getByTestId('qd-ok').click();
  await toast(/Nova versão/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('qd-edit').click();
  await admin.getByTestId('qf-qty').fill('3');
  await admin.getByTestId('qf-disc').fill('3');
  await admin.getByRole('button', { name: 'Guardar', exact: true }).click();
  await admin.waitForURL(/\/vendas\/orcamentos\/[0-9a-f-]{36}$/);
  // 1 000 −3 % = 970 × 3 = 2 910 + 14 % = 3 317,40.
  await admin.getByTestId('qd-total').filter({ hasText: '3 317,40' }).waitFor();
  await admin.getByTestId('qd-submit').click();
  await toast(/submetido/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Aprovado' }).waitFor();
  await send('HAND');
  await admin.getByRole('heading', { name: new RegExp(`OR${S}-\\d+ · versão 2`) }).waitFor();
  if ((await admin.getByTestId('qd-versions').locator('li').count()) !== 2) throw new Error('esperava 2 versões');
});

await step('aceitação do cliente sobre a versão 2; aceite não se revê nem anula', async () => {
  await admin.getByTestId('qd-accept').click();
  await admin.getByTestId('qd-ok').click();
  await dlg().getByText(/Quem decidiu/).waitFor();
  await admin.getByTestId('qd-by').fill('Ana Compras');
  await admin.getByTestId('qd-ok').click();
  await toast(/Aceitação registada/);
  await admin.getByTestId('qd-status').filter({ hasText: 'Aceite' }).waitFor();
  await admin.getByTestId('qd-history').getByText('Aceite pelo cliente').waitFor();
  for (const t of ['qd-revise', 'qd-cancel', 'qd-edit'])
    if (await admin.getByTestId(t).count()) throw new Error(`${t} visível num orçamento aceite`);
  await admin.goto(`${BASE}/vendas/orcamentos?q=CO${S}`);
  await admin.getByRole('row').filter({ hasText: `CO${S}` }).getByTestId('qt-status').filter({ hasText: 'Aceite' }).waitFor();
});

await step('telemóvel: ficha do orçamento sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.url);
  await m.getByTestId('qd-totals').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
