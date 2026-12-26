import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.10a — previsão de tesouraria base: saldo real, orçamento residual (com contas sem efeito em caixa),
// detalhe até ao documento e saldos em moeda sem taxa listados à parte.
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
const year = Number(today.slice(0, 4));

await step('preparar: entidade, conta com 10 000, conta em CHF sem taxa, orçamento do ano seguinte (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['finance', 'accounting'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `prev22_${S}`, name: `previsão ${S}`,
    permissionCodes: ['finance.treasury.confirm', 'finance.accounts.read', 'finance.budgets.read', 'finance.budgets.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `F${S}`, legalName: `Entidade previsão ${S}, Lda.`, taxId: `5${S}22`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bankOf = async (currency, n) => {
    const b = await api('POST', 'bank-accounts', {
      legalEntityId: L.le.id, holderName: `Entidade previsão ${S}`, bankName: `Banco ${currency} ${S}`,
      accountNumber: `7${n}${S}0022`, currency,
    });
    if (b.status === 'PENDING_APPROVAL' && b.approvalRequestId)
      await api2('POST', `approvals/requests/${b.approvalRequestId}/decisions`, { decision: 'APPROVE' });
    return b;
  };
  for (const [currency, opening, n] of [['AOA', '10000', 1], ['CHF', '100', 2]]) {
    const bank = await bankOf(currency, n);
    const a = await api('POST', 'finance/accounts', {
      legalEntityId: L.le.id, kind: 'BANK', code: `${currency}${S}`, name: `Banco ${currency} ${S}`, bankAccountId: bank.id,
      openingBalance: opening, openingDate: today,
    });
    const o = (await api('GET', `finance/transactions?accountId=${a.id}`))[0];
    await api2('POST', `finance/transactions/${o.id}/confirm`, { expectedVersion: o.version });
  }
  const chart = await api('POST', 'accounting/charts', {
    legalEntityId: L.le.id, code: `PF${S}`, name: `Plano ${S}`, jurisdiction: 'ao', baseModel: 'Estrutura própria de teste',
  });
  const c6 = await api('POST', 'accounting/accounts', { chartId: chart.id, code: '6', name: 'Gastos', level: 'CLASS', nature: 'EXPENSE', parentId: null });
  const services = await api('POST', 'accounting/accounts', { chartId: chart.id, code: '62', name: 'Serviços', level: 'ACCOUNT', nature: 'EXPENSE', parentId: c6.id, postable: true });
  L.amort = await api('POST', 'accounting/accounts', { chartId: chart.id, code: '66', name: 'Amortizações', level: 'ACCOUNT', nature: 'EXPENSE', parentId: c6.id, postable: true });
  await api('POST', 'accounting/fiscal-years', { legalEntityId: L.le.id, code: `${year}-${S}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` });
  const fy2 = await api('POST', 'accounting/fiscal-years', {
    legalEntityId: L.le.id, code: `${year + 1}-${S}`, startDate: `${year + 1}-01-01`, endDate: `${year + 1}-12-31`,
  });
  const [o] = await api('GET', `finance/budgets/options?legalEntityId=${L.le.id}`);
  const feb = o.fiscalYears.find((y) => y.id === fy2.id).periods[1];
  const b = await api('POST', 'finance/budgets', { legalEntityId: L.le.id, fiscalYearId: fy2.id, code: `pv-${S}`, name: `Previsão ${S}` });
  L.budgetCode = b.code;
  let v = b.versions[0];
  v = await api('PUT', `finance/budget-versions/${v.id}/lines`, {
    expectedVersion: v.version,
    lines: [
      { accountId: services.id, costCenterId: null, periodId: feb.id, amount: '5000' },
      { accountId: L.amort.id, costCenterId: null, periodId: feb.id, amount: '800' },
    ],
  });
  v = await api('POST', `finance/budget-versions/${v.id}/submit`, { expectedVersion: v.version });
  v = await api2('POST', `finance/budget-versions/${v.id}/approve`, { expectedVersion: v.version });
  await api2('POST', `finance/budget-versions/${v.id}/activate`, { expectedVersion: v.version });
});

await step('previsão no ecrã: saldo real 10 000, orçamento de Fevereiro 5 800, conta em CHF listada sem taxa', async () => {
  await admin.goto(`${BASE}/financas/previsao`);
  await admin.getByTestId('fc-le').selectOption(L.le.id);
  await admin.getByTestId('fc-opening').filter({ hasText: '10 000,00' }).waitFor();
  await admin.getByTestId('fc-total-BUDGET_EXPENSE').filter({ hasText: '5 800,00' }).waitFor();
  await admin.getByTestId('fc-missing-rate').getByText(/CHF/).waitFor();
  await admin.screenshot({ path: `${OUT}/01-previsao.png`, fullPage: true });
});

await step('marcar as amortizações sem efeito em caixa: o orçamento residual passa a 5 000', async () => {
  await admin.getByTestId('fc-settings').click();
  await admin.getByTestId('fc-settings-accounts').getByLabel(/66 — Amortizações/).check();
  await admin.getByTestId('fc-settings-save').click();
  await toast(/Contas guardadas/);
  await admin.getByTestId('fc-total-BUDGET_EXPENSE').filter({ hasText: '5 000,00' }).waitFor();
});

await step('detalhe até ao documento: o orçamento de Fevereiro, sem imposto', async () => {
  await admin.getByTestId('fc-total-BUDGET_EXPENSE').click();
  const dlg = admin.getByRole('dialog');
  await dlg.getByText(new RegExp(`${L.budgetCode}`)).waitFor();
  await dlg.getByText('Sem imposto').first().waitFor();
  await admin.screenshot({ path: `${OUT}/02-detalhe.png`, fullPage: true });
  await dlg.getByRole('button', { name: /Fechar/ }).first().click();
});

await step('telemóvel: previsão sem deslocamento horizontal da página', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/financas/previsao`);
  await mp.getByTestId('fc-le').selectOption(L.le.id);
  await mp.getByTestId('fc-summary').waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
