import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.9a — orçamentos: criado e preparado no ecrã (grelha conta × centro de custo × mês), submetido, aprovado e
// activado por outra pessoa; revisão com motivo abaixo do realizado no razão, activada só com confirmação explícita.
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
const year = Number(new Date().toISOString().slice(0, 4));

await step('preparar: entidade com plano, exercício, centro de custo e quem aprova (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['finance', 'accounting'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `orc19_${S}`, name: `aprova orçamento ${S}`,
    permissionCodes: ['finance.budgets.read', 'finance.budgets.approve', 'accounting.read', 'accounting.approve', 'accounting.post'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `B${S}`, legalName: `Entidade orçamento ${S}, Lda.`, taxId: `5${S}19`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const series = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'JOURNAL', code: `DG${S}`, prefix: `DG${S}/`, padding: 4 });
  const chart = await api('POST', 'accounting/charts', {
    legalEntityId: L.le.id, code: `PC${S}`, name: `Plano ${S}`, jurisdiction: 'ao', baseModel: 'Estrutura própria de teste',
  });
  const acc = (code, level, nature, parentId, extra = {}) =>
    api('POST', 'accounting/accounts', { chartId: chart.id, code, name: `Conta ${code}`, level, nature, parentId, ...extra });
  const c1 = await acc('1', 'CLASS', 'ASSET', null);
  const c11 = await acc('11', 'ACCOUNT', 'ASSET', c1.id);
  L.cash = await acc('111', 'SUBACCOUNT', 'ASSET', c11.id, { postable: true });
  const c6 = await acc('6', 'CLASS', 'EXPENSE', null);
  const c62 = await acc('62', 'ACCOUNT', 'EXPENSE', c6.id);
  L.supplies = await acc('621', 'SUBACCOUNT', 'EXPENSE', c62.id, { postable: true });
  L.year = await api('POST', 'accounting/fiscal-years', {
    legalEntityId: L.le.id, code: `${year}-${S}`, startDate: `${year}-01-01`, endDate: `${year}-12-31`,
  });
  L.journal = await api('POST', 'accounting/journals', { legalEntityId: L.le.id, code: `DG${S}`.slice(0, 20), name: 'Diário geral', type: 'GENERAL', documentSeriesId: series.id });
  L.cc = await api('POST', 'organization/cost-centers', { code: `OF${S}`, name: `Oficina ${S}`, legalEntityId: L.le.id });
});

await step('criar no ecrã e preparar a versão 1: 621 × oficina, 1 000 no 1.º mês e 500 no 2.º; submeter', async () => {
  await admin.goto(`${BASE}/financas/orcamentos`);
  await admin.getByTestId('bg-new').click();
  await admin.getByTestId('bg-le').selectOption(L.le.id);
  await admin.getByTestId('bg-fy').locator(`option[value="${L.year.id}"]`).waitFor({ state: 'attached' });
  await admin.getByTestId('bg-fy').selectOption(L.year.id);
  await admin.getByTestId('bg-code').fill(`orc-${S}`);
  await admin.getByTestId('bg-name').fill(`Orçamento ${S}`);
  await admin.getByTestId('bg-create').click();
  await toast(/Orçamento criado/);
  await admin.getByTestId('bd-version-status').filter({ hasText: 'Rascunho' }).waitFor();
  L.budgetId = admin.url().split('/').pop();
  await admin.getByTestId('bd-add-row').click();
  await admin.getByTestId('bd-acc-0').selectOption(L.supplies.id);
  await admin.getByTestId('bd-cc-0').selectOption({ label: `OF${S} — Oficina ${S}` });
  await admin.getByTestId('bd-amt-0-0').fill('1000');
  await admin.getByTestId('bd-amt-0-1').fill('500,00');
  await admin.getByTestId('bd-save').click();
  await toast(/Linhas guardadas/);
  await admin.getByTestId('bd-expense').filter({ hasText: '1 500,00' }).waitFor();
  await admin.getByTestId('bd-submit').click();
  await confirm1('Submeter');
  await toast(/Submetida/);
  await admin.getByTestId('bd-version-status').filter({ hasText: 'Submetida' }).waitFor();
  if (await admin.getByTestId('bd-approve').count()) throw new Error('quem preparou pode aprovar');
});

await step('outra pessoa aprova e activa: versão 1 activa', async () => {
  await appr.goto(`${BASE}/financas/orcamentos/${L.budgetId}`);
  await appr.getByTestId('bd-approve').click();
  await confirm2('Aprovar');
  await toast2(/falta activar/);
  await appr.getByTestId('bd-activate').click();
  await confirm2('Activar');
  await toast2(/Versão activa/);
  await appr.getByTestId('bd-version-status').filter({ hasText: 'Activa' }).waitFor();
  await appr.screenshot({ path: `${OUT}/01-activa.png`, fullPage: true });
});

await step('realizado no razão: 2 000 na conta 621 da oficina (lançamento contabilizado por outra pessoa)', async () => {
  const draft = await api('POST', 'accounting/entries', {
    legalEntityId: L.le.id, journalId: L.journal.id, entryDate: `${year}-03-10`, description: `Despesa E2E ${S}`,
    lines: [{ accountId: L.supplies.id, debit: '2000', costCenterId: L.cc.id }, { accountId: L.cash.id, credit: '2000' }],
  });
  const sub = await api('POST', `accounting/entries/${draft.id}/submit`, { expectedVersion: draft.version });
  const app = await api2('POST', `accounting/entries/${sub.id}/approve`, { expectedVersion: sub.version });
  await api2('POST', `accounting/entries/${app.id}/post`, { expectedVersion: app.version });
});

await step('revisão com motivo; aviso na aprovação; activação exige confirmação explícita e fica registada', async () => {
  await admin.goto(`${BASE}/financas/orcamentos/${L.budgetId}`);
  await admin.getByTestId('bd-revise').click();
  await admin.getByTestId('bd-reason').fill('Corte a meio do ano');
  await admin.getByTestId('bd-reason-ok').click();
  await toast(/Revisão aberta/);
  await admin.getByTestId('bd-version-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('bd-amt-0-1').fill('');
  await admin.getByTestId('bd-save').click();
  await toast(/Linhas guardadas/);
  await admin.getByTestId('bd-submit').click();
  await confirm1('Submeter');
  await toast(/Submetida/);

  await appr.goto(`${BASE}/financas/orcamentos/${L.budgetId}`);
  await appr.getByTestId('bd-warnings').filter({ hasText: 'falta 1 000,00' }).waitFor();
  await appr.getByTestId('bd-approve').click();
  await confirm2('Aprovar');
  await toast2(/falta activar/);
  await appr.getByTestId('bd-activate').click();
  await confirm2('Activar');
  await confirm2('Activar com confirmação');
  await toast2(/Versão activa/);
  await appr.getByTestId('bd-overruns').filter({ hasText: 'falta 1 000,00' }).waitFor();
  const b = await api('GET', `finance/budgets/${L.budgetId}`);
  const states = b.versions.map((v) => `${v.number}:${v.status}`).join(' ');
  if (states !== '2:ACTIVE 1:SUPERSEDED') throw new Error(`versões: ${states}`);
  await appr.screenshot({ path: `${OUT}/02-revisao.png`, fullPage: true });
});

await step('telemóvel: lista e detalhe sem deslocamento horizontal da página', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/orcamentos`, `${BASE}/financas/orcamentos/${L.budgetId}`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
