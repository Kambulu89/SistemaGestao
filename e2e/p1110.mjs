import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.8 — crédito e cobrança: política versionada preparada no ecrã e aprovada por outra pessoa; juros e desconto
// só calculados; acções geradas pelos níveis e registadas.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const toast2 = toastOn(appr);
const confirm1 = confirmOn(admin);
const confirm2 = confirmOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));

await step('preparar: factura de 550 vencida há 40 dias e outra de hoje (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `cob18_${S}`, name: `aprova cobrança ${S}`,
    permissionCodes: ['sales.fiscal.confirm', 'finance.collections.approve', 'finance.payments.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `K${S}`, legalName: `Entidade cobrança ${S}, Lda.`, taxId: `5${S}17`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `K${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year - 1}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  for (const y of [...new Set([Number(day(-70).slice(0, 4)), year])]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: 'INVOICE', fiscalCode: 'FT', code: `FT${y}`, fiscalYear: y, prefix: `FT K${S}/${y}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `K${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVK-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '500' });
  const c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CK${S}`, name: `Cliente cobrança ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}18`, countryCode: 'AO' },
  });
  for (const d of [day(-70), today]) {
    const i = await api('POST', 'sales/invoices', {
      legalEntityId: L.le.id, customerId: c.id, invoiceDate: d,
      lines: [{ productId: sv.id, quantity: '1', taxCodeIds: [t.id] }],
    });
    await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
  }
});

await step('política no ecrã: juro 12 %, tolerância 5 dias, dois níveis; submetida', async () => {
  await admin.goto(`${BASE}/financas/politicas-cobranca`);
  await admin.getByTestId('cp-new').click();
  await admin.getByTestId('cp-le').selectOption(L.le.id);
  await admin.getByTestId('cp-from').fill(day(-365));
  await admin.getByTestId('cp-interest').fill('12');
  await admin.getByLabel('Tolerância (dias)').fill('5');
  await admin.getByTestId('cp-source').fill(`Condições gerais E2E ${S}`);
  await admin.getByTestId('cp-add-level').click();
  await admin.getByTestId('cp-add-level').click();
  await admin.getByTestId('cp-days-1').fill('30');
  await admin.getByTestId('cp-action-1').selectOption('CALL');
  await admin.getByTestId('cp-ok').click();
  await toast(/Rascunho guardado/);
  const row = admin.getByRole('table', { name: 'Versões da política de cobrança' }).locator('tr', { hasText: `Condições gerais E2E ${S}` });
  await row.getByTestId('cp-submit').click();
  await confirm1('Submeter');
  await toast(/Submetida/);
  await row.getByTestId('cp-status').filter({ hasText: 'Submetida' }).waitFor();
  if (await row.getByTestId('cp-approve').count()) throw new Error('quem submeteu pode aprovar');
});

await step('outra pessoa aprova: em vigor', async () => {
  await appr.goto(`${BASE}/financas/politicas-cobranca`);
  const row = appr.getByRole('table', { name: 'Versões da política de cobrança' }).locator('tr', { hasText: `Condições gerais E2E ${S}` });
  await row.getByTestId('cp-approve').click();
  await confirm2('Aprovar');
  await toast2(/Versão aprovada/);
  await row.getByTestId('cp-status').filter({ hasText: 'Aprovada · em vigor' }).waitFor();
});

await step('cobrança: juros de 6,33 só calculados; gerar as acções dos níveis e registar a primeira', async () => {
  await admin.goto(`${BASE}/financas/cobranca`);
  await admin.getByTestId('co-le').selectOption(L.le.id);
  const t = admin.getByRole('table', { name: 'Títulos a receber em cobrança' });
  await t.locator('[data-testid^="co-interest-"]', { hasText: '6,33' }).waitFor();
  await admin.getByTestId('co-generate').click();
  await toast(/2 acções novas/);
  const acts = admin.getByRole('table', { name: 'Acções de cobrança' });
  await acts.getByText('Telefonema').waitFor();
  await admin.getByTestId('co-done-1').click();
  await admin.getByTestId('co-result').fill('Lembrete enviado ao cliente');
  await admin.getByTestId('co-ok').click();
  await toast(/Acção registada/);
  await acts.getByText('Lembrete enviado ao cliente').waitFor();
  const inv = await api('GET', `finance/collections?legalEntityId=${L.le.id}&overdue=true`);
  if (inv.items[0].title.open !== '550.00') throw new Error('os juros foram cobrados');
  await admin.screenshot({ path: `${OUT}/01-cobranca.png`, fullPage: true });
});

await step('telemóvel: cobrança e políticas sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/cobranca`, `${BASE}/financas/politicas-cobranca`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
