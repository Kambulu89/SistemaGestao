import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const toast2 = toastOn(appr);
const confirm = confirmOn(admin);
const confirm2 = confirmOn(appr);
const L = {};
const year = new Date().getFullYear();
const SOURCE = `Fonte de teste E2E ${S} (não é diploma real)`;

await step('preparar: quem confirma valores fiscais (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/sales`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `fiscal_${S}`, name: `confirmar fiscal ${S}`, permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  await admin.goto(`${BASE}/painel`);
});

await step('imposto pela navegação e taxa com fonte legal; quem prepara não confirma', async () => {
  await admin.getByRole('link', { name: 'Impostos e retenções', exact: true }).first().click();
  await admin.waitForURL(/\/vendas\/fiscal\/impostos$/);
  await admin.getByTestId('tc-new').click();
  await admin.getByTestId('tc-code').fill(`T${S}`);
  await admin.getByTestId('tc-name').fill(`Imposto de teste ${S}`);
  await admin.getByTestId('tc-save').click();
  await admin.waitForURL(/\/vendas\/fiscal\/impostos\/[0-9a-f-]{36}$/);
  L.codeUrl = admin.url();
  L.codeId = L.codeUrl.split('/').pop();
  await admin.getByTestId('tx-rate-new').click();
  await admin.getByTestId('tx-rate').fill('10');
  await admin.getByTestId('tx-from').fill(`${year}-01-01`);
  await admin.getByTestId('tx-ok').click();
  await admin.getByRole('dialog').getByText(/Fonte legal/).first().waitFor();
  await admin.getByTestId('tx-source').fill(SOURCE);
  await admin.getByTestId('tx-ok').click();
  await toast(/falta a confirmação/);
  await admin.getByTestId('tx-status').filter({ hasText: 'Por confirmar' }).waitFor();
  if (await admin.getByTestId('tx-confirm').count()) throw new Error('quem preparou pode confirmar');
});

await step('outra pessoa confirma a taxa depois de verificar a fonte', async () => {
  await appr.goto(L.codeUrl);
  await appr.getByTestId('tx-confirm').click();
  await confirm2('Confirmar');
  await toast2(/Taxa confirmada/);
  await appr.getByTestId('tx-status').filter({ hasText: 'Confirmada' }).waitFor();
});

await step('motivo de isenção preparado e confirmado por outra pessoa; imposto a 0 % (API)', async () => {
  await admin.goto(`${BASE}/vendas/fiscal/isencoes`);
  await admin.getByTestId('ex-new').click();
  await admin.getByTestId('ex-code').fill(`X${S}`);
  await admin.getByTestId('ex-desc').fill(`Isenção de teste ${S}`);
  await admin.getByTestId('ex-source').fill(SOURCE);
  await admin.getByTestId('ex-save').click();
  await toast(/falta a confirmação/);
  await appr.goto(`${BASE}/vendas/fiscal/isencoes`);
  await appr.getByRole('row').filter({ hasText: `X${S}` }).getByTestId('ex-confirm').click();
  await confirm2('Confirmar');
  await toast2(/Motivo confirmado/);
  await appr.getByRole('row').filter({ hasText: `X${S}` }).getByTestId('ex-status').filter({ hasText: 'Confirmada' }).waitFor();
  let z = await api('POST', 'sales/fiscal/tax-codes', { countryCode: L.le.countryCode ?? 'AO', code: `Z${S}`, name: `Isento ${S}`, kind: 'TAX', taxType: 'VAT' });
  z = await api('POST', `sales/fiscal/tax-codes/${z.id}/rates`, { rate: '0', validFrom: `${year}-01-01`, legalSource: SOURCE });
  await api2('POST', `sales/fiscal/tax-rates/${z.rates[0].id}/confirm`, { expectedVersion: z.rates[0].version });
  L.zero = z;
});

await step('simulação: imposto confirmado e linha isenta com motivo; aviso de simulação visível', async () => {
  await admin.goto(`${BASE}/vendas/fiscal/simulacao`);
  await admin.getByText('não comunica com a AGT').waitFor();
  await admin.getByTestId('ts-le').selectOption({ value: L.le.id });
  await admin.getByTestId('ts-net').fill('100');
  await admin.getByTestId(`ts-code-T${S}`).check();
  await admin.getByRole('button', { name: 'Linha' }).click();
  await admin.getByTestId('ts-net').nth(1).fill('50');
  await admin.getByTestId(`ts-code-Z${S}`).nth(1).check();
  await admin.getByTestId('ts-run').click();
  await admin.getByText(/motivo de isenção confirmado/).first().waitFor();
  await admin.getByTestId('ts-exempt').nth(1).fill(`X${S}`);
  await admin.getByTestId('ts-run').click();
  const totals = admin.getByTestId('ts-totals');
  await totals.filter({ hasText: '150,00' }).filter({ hasText: '160,00' }).waitFor();
  await admin.getByTestId('ts-result').getByText(SOURCE).first().waitFor();
});

await step('série fiscal em simulação: criar e activar; sem números ainda', async () => {
  await admin.goto(`${BASE}/vendas/fiscal/series`);
  await admin.getByTestId('fs-simulation').waitFor();
  await admin.getByTestId('fs-new').click();
  await admin.getByTestId('fs-le').selectOption({ value: L.le.id });
  await admin.getByTestId('fs-fcode').fill('FT');
  await admin.getByTestId('fs-code').fill(`S${S}`);
  await admin.getByTestId('fs-year').fill(String(year));
  await admin.getByTestId('fs-prefix').fill(`FT S${S}/`);
  await admin.getByTestId('fs-save').click();
  await toast(/Série guardada/);
  const row = admin.getByRole('row').filter({ hasText: `S${S}` });
  await row.getByText('Simulação').waitFor();
  await row.getByTestId('fs-activate').click();
  await confirm('Activar');
  await toast(/Série activa/);
  await row.getByTestId('fs-status').filter({ hasText: 'Activa' }).waitFor();
  await row.getByRole('button', { name: `Números de S${S}` }).click();
  await admin.getByTestId('fs-numbers').getByText('Ainda sem números').waitFor();
});

await step('telemóvel: simulação fiscal sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(`${BASE}/vendas/fiscal/simulacao`);
  await m.getByTestId('ts-run').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
