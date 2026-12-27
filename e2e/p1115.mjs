import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.10b — cenários da previsão (pressupostos e linhas manuais multimoeda), versões publicadas fixas e
// comparação com a base, com o saldo real de cada coluna à parte dos saldos previstos.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const confirm = confirmOn(admin);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const code = `PV${S.slice(-4)}`;

await step('preparar: entidade com banco de 10 000 confirmado (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['finance', 'accounting'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `cen22_${S}`, name: `cenários ${S}`, permissionCodes: ['finance.treasury.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `C${S}`, legalName: `Entidade cenários ${S}, Lda.`, taxId: `6${S}22`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade cenários ${S}`, bankName: `Banco ${S}`, accountNumber: `88${S}0022`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  const a = await api('POST', 'finance/accounts', {
    legalEntityId: L.le.id, kind: 'BANK', code: `B${S}`, name: `Banco ${S}`, bankAccountId: bank.id,
    openingBalance: '10000', openingDate: today,
  });
  const o = (await api('GET', `finance/transactions?accountId=${a.id}`))[0];
  await api2('POST', `finance/transactions/${o.id}/confirm`, { expectedVersion: o.version });
});

await step('criar cenário no ecrã: atraso, cobrança 90 %, sem orçamento, linhas em AOA e em CHF (sem taxa)', async () => {
  await admin.goto(`${BASE}/financas/previsao/cenarios`);
  await admin.getByTestId('fs-le').selectOption(L.le.id);
  await admin.getByText('Sem cenários').waitFor();
  await admin.getByTestId('fs-new').click();
  await admin.getByTestId('fs-code').fill(code);
  await admin.getByTestId('fs-name').fill(`Prudente ${S}`);
  await admin.getByTestId('fs-delay').fill('15');
  await admin.getByTestId('fs-rate').fill('90');
  await admin.getByTestId('fs-src-BUDGET').check();
  await admin.getByTestId('fs-add-line').click();
  const dlg = admin.getByRole('dialog');
  await dlg.locator('input[type=date]').nth(0).fill(day(10));
  await dlg.locator('select').nth(0).selectOption('IN');
  await admin.getByTestId('fs-line-amount-0').fill('5000');
  await admin.getByTestId('fs-line-desc-0').fill('Financiamento');
  await admin.getByTestId('fs-add-line').click();
  await dlg.locator('input[type=date]').nth(1).fill(day(20));
  await admin.getByTestId('fs-line-currency-1').fill('CHF');
  await admin.getByTestId('fs-line-amount-1').fill('100');
  await admin.getByTestId('fs-line-desc-1').fill('Equipamento');
  await admin.getByTestId('fs-save').click();
  await toast(/Cenário guardado/);
  await admin.getByText('recebimentos +15 dias · cobrança 90 % · sem orçamento residual').waitFor();
});

await step('ver a previsão do cenário: saldo real 10 000, entrada manual 5 000, CHF listado sem taxa', async () => {
  await admin.getByTestId(`fs-eval-${code}`).click();
  await admin.getByTestId('fs-ev-opening').filter({ hasText: '10 000,00' }).waitFor();
  await admin.getByTestId('fs-ev-total-MANUAL_IN').filter({ hasText: '5 000,00' }).waitFor();
  await admin.getByTestId('fs-ev-missing-rate').getByText(/Equipamento.*CHF/).waitFor();
  await admin.screenshot({ path: `${OUT}/01-cenario.png`, fullPage: true });
});

await step('publicar o cenário e a base (sem aprovação de outra pessoa)', async () => {
  await admin.getByTestId(`fs-publish-${code}`).click();
  await confirm('Publicar');
  await toast(new RegExp(`${code} v1`));
  await admin.getByTestId('fs-publish-base').click();
  await confirm('Publicar');
  await toast(/BASE v1/);
  await admin.getByRole('cell', { name: `${code} v1 · ${today}`, exact: true }).waitFor();
});

await step('alterar o cenário depois de publicado: a versão publicada não muda', async () => {
  await admin.getByTestId(`fs-edit-${code}`).click();
  await admin.getByTestId('fs-line-amount-0').fill('7000');
  await admin.getByTestId('fs-save').click();
  await toast(/Cenário guardado/);
  await admin.getByTestId('fs-ev-total-MANUAL_IN').filter({ hasText: '7 000,00' }).waitFor();
  await admin.getByTestId(`fs-cmp-s-${code}`).check();
  await admin.getByTestId(`fs-cmp-v-1-${code}`).check();
  await admin.getByTestId('fs-compare').click();
  await admin.getByTestId('fs-cmp').waitFor();
  await admin.getByTestId('fs-cmp-opening-0').filter({ hasText: '10 000,00' }).waitFor();
  await admin.getByTestId('fs-cmp-inflow-1').filter({ hasText: '7 000,00' }).waitFor();
  await admin.getByTestId('fs-cmp-inflow-2').filter({ hasText: '5 000,00' }).waitFor();
  await admin.screenshot({ path: `${OUT}/02-comparar.png`, fullPage: true });
});

await step('telemóvel: cenários sem deslocamento horizontal da página', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/financas/previsao/cenarios`);
  await mp.getByTestId('fs-le').selectOption(L.le.id);
  await mp.getByText(code).first().waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
