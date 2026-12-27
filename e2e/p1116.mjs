import { readFileSync } from 'node:fs';
import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.10c — saldo mínimo com alertas, previsto vs real de uma versão publicada (transferência interna fora das
// entradas e saídas, previsto 0 sem percentagem) e exportação CSV.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const L = {};
const today = new Date().toISOString().slice(0, 10);

const confirmPending = async (accountId) => {
  for (const t of await api('GET', `finance/transactions?accountId=${accountId}`))
    if (t.status === 'PENDING') await api2('POST', `finance/transactions/${t.id}/confirm`, { expectedVersion: t.version });
};

await step('preparar: entidade com dois bancos (10 000 e 0) confirmados (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['finance', 'accounting'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', { code: `real22_${S}`, name: `real ${S}`, permissionCodes: ['finance.treasury.confirm'] });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `R${S}`, legalName: `Entidade real ${S}, Lda.`, taxId: `7${S}22`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  L.accounts = [];
  for (const [n, opening] of [[1, '10000'], [2, '0']]) {
    const bank = await api('POST', 'bank-accounts', {
      legalEntityId: L.le.id, holderName: `Entidade real ${S}`, bankName: `Banco ${n} ${S}`, accountNumber: `9${n}${S}0022`, currency: 'AOA',
    });
    if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
      await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
    const a = await api('POST', 'finance/accounts', {
      legalEntityId: L.le.id, kind: 'BANK', code: `B${n}${S}`, name: `Banco ${n} ${S}`, bankAccountId: bank.id,
      ...(opening !== '0' ? { openingBalance: opening, openingDate: today } : {}),
    });
    await confirmPending(a.id);
    L.accounts.push(a);
  }
  L.cat = await api('POST', 'finance/categories', { code: `R${S}`, name: `Real ${S}`, direction: 'BOTH' });
});

await step('saldo mínimo no ecrã: 12 000 alerta em todos os períodos; 5 000 não alerta', async () => {
  await admin.goto(`${BASE}/financas/previsao`);
  await admin.getByTestId('fc-le').selectOption(L.le.id);
  await admin.getByTestId('fc-opening').filter({ hasText: '10 000,00' }).waitFor();
  await admin.getByTestId('fc-alerts').getByText('Sem saldo mínimo definido').waitFor();
  await admin.getByTestId('fc-settings').click();
  await admin.getByTestId('fc-min').fill('12000');
  await admin.getByTestId('fc-min-save').click();
  await toast(/Saldo mínimo guardado/);
  await admin.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();
  await admin.getByTestId('fc-alert-W01').getByText(/faltam 2 000,00/).waitFor();
  await admin.screenshot({ path: `${OUT}/01-alertas.png`, fullPage: true });
  await admin.getByTestId('fc-settings').click();
  await admin.getByTestId('fc-min').fill('5000');
  await admin.getByTestId('fc-min-save').click();
  await toast(/Saldo mínimo guardado/);
  await admin.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();
  await admin.getByTestId('fc-alerts').getByText('Nenhum período fica abaixo do mínimo nem negativo.').waitFor();
});

await step('exportar a previsão base em CSV (com o saldo real e o mínimo)', async () => {
  const [d] = await Promise.all([admin.waitForEvent('download'), admin.getByTestId('fc-export').click()]);
  const csv = readFileSync(await d.path(), 'utf8');
  if (!csv.includes('Saldo final previsto') || !csv.includes('10000,00')) throw new Error(`CSV inesperado: ${csv.slice(0, 200)}`);
});

await step('publicar a base e registar o real: recebimento de 1 500 e transferência interna de 3 000 (API)', async () => {
  L.version = await api('POST', 'finance/forecast/versions', { legalEntityId: L.le.id });
  await api('POST', 'finance/transactions', {
    requestKey: `e2e-real-${S}`, accountId: L.accounts[0].id, direction: 'IN', amount: '1500', valueDate: today,
    categoryId: L.cat.id, description: 'Recebimento não previsto', reference: `R-${S}`,
  });
  await api('POST', 'finance/transfers', {
    requestKey: `e2e-tr-${S}`, fromAccountId: L.accounts[0].id, toAccountId: L.accounts[1].id, amount: '3000',
    valueDate: today, description: 'Transferência interna',
  });
  await confirmPending(L.accounts[0].id);
  await confirmPending(L.accounts[1].id);
});

await step('previsto vs real no ecrã: entrada real 1 500 (previsto 0 → n/a), transferência fora, em curso', async () => {
  await admin.goto(`${BASE}/financas/previsao/cenarios`);
  await admin.getByTestId('fs-le').selectOption(L.le.id);
  await admin.getByTestId('fs-actuals-1-BASE').click();
  await admin.getByTestId('fs-actuals').waitFor();
  await admin.getByTestId('fs-act-status-W01').filter({ hasText: 'Em curso' }).waitFor();
  await admin.getByTestId('fs-act-real-W01-inflow').filter({ hasText: '1 500,00' }).waitFor();
  await admin.getByTestId('fs-act-real-W01-outflow').filter({ hasText: '0,00' }).waitFor();
  await admin.getByTestId('fs-act-pct-W01-inflow').filter({ hasText: 'n/a' }).waitFor();
  await admin.getByTestId('fs-act-real-W01-closing').filter({ hasText: '11 500,00' }).waitFor();
  await admin.getByTestId('fs-act-transfers').getByText(/Transferências internas: 1 \(efeito líquido\s+0,00\)/).waitFor();
  await admin.getByTestId('fs-act-real-W02-inflow').filter({ hasText: '—' }).waitFor();
  await admin.screenshot({ path: `${OUT}/02-previsto-real.png`, fullPage: true });
  const [d] = await Promise.all([admin.waitForEvent('download'), admin.getByTestId('fs-export-actuals').click()]);
  const csv = readFileSync(await d.path(), 'utf8');
  if (!csv.includes('Desvio %') || !csv.includes('1500,00') || !csv.includes('Transferências internas'))
    throw new Error(`CSV inesperado: ${csv.slice(0, 300)}`);
});

await step('telemóvel: previsto vs real sem deslocamento horizontal da página', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/financas/previsao/cenarios`);
  await mp.getByTestId('fs-le').selectOption(L.le.id);
  await mp.getByTestId('fs-actuals-1-BASE').click();
  await mp.getByTestId('fs-actuals').waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
