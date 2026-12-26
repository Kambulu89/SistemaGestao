import { readFileSync } from 'node:fs';
import { apiOn, BASE, devices, login, start } from './lib.mjs';

// Prompt 11.9b — execução do orçamento: realizado do razão por centro de custo, disponível, exportação CSV e
// reconciliação com o alerta de regras de gastos sem centro de custo.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const L = {};
const year = Number(new Date().toISOString().slice(0, 4));

await step('preparar: plano, exercício, centro de custo, orçamento activo de 5 000 e 1 200 contabilizados (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['finance', 'accounting'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `orc20_${S}`, name: `aprova execução ${S}`,
    permissionCodes: ['finance.budgets.read', 'finance.budgets.approve', 'accounting.read', 'accounting.approve', 'accounting.post'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `X${S}`, legalName: `Entidade execução ${S}, Lda.`, taxId: `5${S}20`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const series = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'JOURNAL', code: `DX${S}`, prefix: `DX${S}/`, padding: 4 });
  const chart = await api('POST', 'accounting/charts', {
    legalEntityId: L.le.id, code: `PX${S}`, name: `Plano ${S}`, jurisdiction: 'ao', baseModel: 'Estrutura própria de teste',
  });
  const acc = (code, level, nature, parentId, extra = {}) =>
    api('POST', 'accounting/accounts', { chartId: chart.id, code, name: `Conta ${code}`, level, nature, parentId, ...extra });
  const c1 = await acc('1', 'CLASS', 'ASSET', null);
  const c11 = await acc('11', 'ACCOUNT', 'ASSET', c1.id);
  const cash = await acc('111', 'SUBACCOUNT', 'ASSET', c11.id, { postable: true });
  const c6 = await acc('6', 'CLASS', 'EXPENSE', null);
  const c62 = await acc('62', 'ACCOUNT', 'EXPENSE', c6.id);
  const supplies = await acc('621', 'SUBACCOUNT', 'EXPENSE', c62.id, { postable: true });
  const fy = await api('POST', 'accounting/fiscal-years', {
    legalEntityId: L.le.id, code: `${year}-${S}`, startDate: `${year}-01-01`, endDate: `${year}-12-31`,
  });
  const journal = await api('POST', 'accounting/journals', { legalEntityId: L.le.id, code: `DX${S}`.slice(0, 20), name: 'Diário geral', type: 'GENERAL', documentSeriesId: series.id });
  const cc = await api('POST', 'organization/cost-centers', { code: `OF${S}`, name: `Oficina ${S}`, legalEntityId: L.le.id });
  L.ccCode = cc.code;
  // Regra de gastos sem centro de custo (para o alerta da reconciliação).
  L.rule = await api('POST', 'accounting/posting-rules', {
    legalEntityId: L.le.id, code: `AJ${S}`, name: `Quebras ${S}`, source: 'INVENTORY', event: 'ADJUSTMENT_LOSS',
    journalId: journal.id, autoPost: true, validFrom: `${year}-01-01`,
    lines: [
      { side: 'DEBIT', accountId: supplies.id, amountKey: 'value' },
      { side: 'CREDIT', accountId: cash.id, amountKey: 'value' },
    ],
  });
  const [o] = await api('GET', `finance/budgets/options?legalEntityId=${L.le.id}`);
  const p1 = o.fiscalYears.find((y) => y.id === fy.id).periods[0];
  const b = await api('POST', 'finance/budgets', { legalEntityId: L.le.id, fiscalYearId: fy.id, code: `exe-${S}`, name: `Execução ${S}` });
  L.budgetId = b.id;
  let v = b.versions[0];
  v = await api('PUT', `finance/budget-versions/${v.id}/lines`, {
    expectedVersion: v.version, lines: [{ accountId: supplies.id, costCenterId: cc.id, periodId: p1.id, amount: '5000' }],
  });
  v = await api('POST', `finance/budget-versions/${v.id}/submit`, { expectedVersion: v.version });
  v = await api2('POST', `finance/budget-versions/${v.id}/approve`, { expectedVersion: v.version });
  await api2('POST', `finance/budget-versions/${v.id}/activate`, { expectedVersion: v.version });
  const draft = await api('POST', 'accounting/entries', {
    legalEntityId: L.le.id, journalId: journal.id, entryDate: `${year}-01-15`, description: `Despesa E2E ${S}`,
    lines: [{ accountId: supplies.id, debit: '1200', costCenterId: cc.id }, { accountId: cash.id, credit: '1200' }],
  });
  const sub = await api('POST', `accounting/entries/${draft.id}/submit`, { expectedVersion: draft.version });
  const app = await api2('POST', `accounting/entries/${sub.id}/approve`, { expectedVersion: sub.version });
  await api2('POST', `accounting/entries/${app.id}/post`, { expectedVersion: app.version });
});

await step('execução no ecrã: realizado 1 200 e disponível 3 800 no centro de custo', async () => {
  await admin.goto(`${BASE}/financas/orcamentos/${L.budgetId}`);
  await admin.getByTestId('bd-execution').click();
  await admin.getByTestId('be-summary').waitFor();
  await admin.getByTestId('be-available').filter({ hasText: '3 800,00' }).waitFor();
  await admin.getByTestId(`be-cc-available-${L.ccCode}`).filter({ hasText: '3 800,00' }).waitFor();
  await admin.getByTestId('be-matrix').getByText('1 200,00 / 5 000,00').waitFor();
  await admin.screenshot({ path: `${OUT}/01-execucao.png`, fullPage: true });
});

await step('exportar CSV: ficheiro com BOM, separador ";" e os valores do centro de custo', async () => {
  const [dl] = await Promise.all([admin.waitForEvent('download'), admin.getByTestId('be-export').click()]);
  const file = `${OUT}/export.csv`;
  await dl.saveAs(file);
  const text = readFileSync(file, 'utf8');
  if (!text.startsWith('\uFEFF')) throw new Error('CSV sem BOM');
  if (!text.includes('Secção;Conta;Nome da conta;Centro de custo')) throw new Error('cabeçalho do CSV');
  if (!text.includes(';3800,00;')) throw new Error('disponível 3800,00 em falta no CSV');
  if (!dl.suggestedFilename().endsWith('.csv')) throw new Error(`nome ${dl.suggestedFilename()}`);
});

await step('reconciliação: alerta da regra de gastos sem centro de custo e sem documentos das Compras', async () => {
  await admin.getByRole('tab', { name: 'Reconciliação' }).click();
  await admin.getByTestId('be-rules').getByText(`AJ${S}`).waitFor();
  await admin.getByText('Ainda não há facturas nem notas de crédito validadas').waitFor();
  await admin.screenshot({ path: `${OUT}/02-reconciliacao.png`, fullPage: true });
});

await step('telemóvel: execução sem deslocamento horizontal da página', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/financas/orcamentos/${L.budgetId}/execucao`);
  await mp.getByTestId('be-summary').waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
