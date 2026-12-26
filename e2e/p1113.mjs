import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.9c — controlo das Compras pelo orçamento: aprovação de requisição recusada pelo orçamento activo das
// Finanças (BLOCK), política para compras sem orçamento e ecrã das verbas antigas só de leitura.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const confirm2 = confirmOn(appr);
const L = {};
const year = Number(new Date().toISOString().slice(0, 4));
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

await step('preparar: entidade, plano, exercício, centro de custo, orçamento activo de 1 000 com BLOCK (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['finance', 'accounting', 'procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `orc21_${S}`, name: `aprova compras e orçamento ${S}`,
    permissionCodes: ['finance.budgets.read', 'finance.budgets.approve', 'procurement.requisitions.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `C${S}`, legalName: `Entidade controlo ${S}, Lda.`, taxId: `5${S}21`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const chart = await api('POST', 'accounting/charts', {
    legalEntityId: L.le.id, code: `PC${S}`, name: `Plano ${S}`, jurisdiction: 'ao', baseModel: 'Estrutura própria de teste',
  });
  const c6 = await api('POST', 'accounting/accounts', { chartId: chart.id, code: '6', name: 'Gastos', level: 'CLASS', nature: 'EXPENSE', parentId: null });
  const services = await api('POST', 'accounting/accounts', { chartId: chart.id, code: '62', name: 'Serviços', level: 'ACCOUNT', nature: 'EXPENSE', parentId: c6.id, postable: true });
  const fy = await api('POST', 'accounting/fiscal-years', {
    legalEntityId: L.le.id, code: `${year}-${S}`, startDate: `${year}-01-01`, endDate: `${year}-12-31`,
  });
  const cc = await api('POST', 'organization/cost-centers', { code: `OF${S}`, name: `Oficina ${S}`, legalEntityId: L.le.id });
  const dept = await api('POST', 'organization/departments', { code: `D${S}`, name: `Manutenção ${S}`, legalEntityId: L.le.id });
  const un = await api('POST', 'inventory/settings/uoms', { code: `C${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVC-${S}`, name: `Reparação ${S}`, productType: 'SERVICE', baseUomId: un.id });
  await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'PURCHASE_REQUISITION', code: `RC${S}`, prefix: `RC${S}/` });
  const [o] = await api('GET', `finance/budgets/options?legalEntityId=${L.le.id}`);
  const month = o.fiscalYears.find((y) => y.id === fy.id).periods.find((p) => p.startDate <= day(0) && day(0) <= p.endDate);
  const b = await api('POST', 'finance/budgets', { legalEntityId: L.le.id, fiscalYearId: fy.id, code: `ctl-${S}`, name: `Controlo ${S}`, control: 'BLOCK' });
  let v = b.versions[0];
  v = await api('PUT', `finance/budget-versions/${v.id}/lines`, {
    expectedVersion: v.version, lines: [{ accountId: services.id, costCenterId: cc.id, periodId: month.id, amount: '1000' }],
  });
  v = await api('POST', `finance/budget-versions/${v.id}/submit`, { expectedVersion: v.version });
  v = await api2('POST', `finance/budget-versions/${v.id}/approve`, { expectedVersion: v.version });
  await api2('POST', `finance/budget-versions/${v.id}/activate`, { expectedVersion: v.version });
  let req = await api('POST', 'procurement/requisitions', {
    legalEntityId: L.le.id, departmentId: dept.id, costCenterId: cc.id, neededBy: day(20), purpose: `Reparação E2E ${S}`,
    lines: [{ productId: sv.id, quantity: '1', estimatedUnitPrice: '1500' }],
  });
  req = await api('POST', `procurement/requisitions/${req.id}/submit`, { expectedVersion: req.version });
  L.reqId = req.id;
});

await step('aprovar no ecrã a requisição de 1 500: recusada pelo orçamento das Finanças (passa em 500)', async () => {
  await appr.goto(`${BASE}/compras/requisicoes/${L.reqId}`);
  await appr.getByTestId('rd-approve').click();
  await confirm2('Aprovar');
  await appr.getByTestId('rd-error').filter({ hasText: '500.00' }).waitFor();
  const r = await api('GET', `procurement/requisitions/${L.reqId}`);
  if (r.status !== 'PENDING_APPROVAL') throw new Error(`estado ${r.status}`);
  await appr.screenshot({ path: `${OUT}/01-recusada.png`, fullPage: true });
});

await step('política para compras sem orçamento: ver e mudar para "avisar" (quem aprova orçamentos)', async () => {
  await admin.goto(`${BASE}/financas/orcamentos`);
  await admin.getByTestId('bg-policy').click();
  await admin.getByTestId('bp-le').selectOption(L.le.id);
  await admin.getByTestId('bp-policy').selectOption('WARN');
  await admin.getByTestId('bp-save').click();
  await toast(/Política guardada/);
  const s = await api('GET', `finance/budget-settings?legalEntityId=${L.le.id}`);
  if (s.missingBudgetPolicy !== 'WARN') throw new Error(`política ${s.missingBudgetPolicy}`);
});

await step('verbas antigas das Compras: só de leitura, com ligação para o orçamento das Finanças', async () => {
  await admin.goto(`${BASE}/compras/orcamento`);
  await admin.getByTestId('bg-moved').waitFor();
  if (await admin.getByTestId('bg-new').count()) throw new Error('ainda há "Nova verba"');
  await admin.getByTestId('bg-finance-link').click();
  await admin.waitForURL(/\/financas\/orcamentos$/);
  await admin.screenshot({ path: `${OUT}/02-orcamentos.png`, fullPage: true });
});

await step('telemóvel: verbas das Compras sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/compras/orcamento`);
  await mp.getByTestId('bg-moved').waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
