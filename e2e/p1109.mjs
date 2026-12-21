import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.7c — adiantamento a fornecedor: registado no ecrã, executado por outra pessoa (a conta mexe e o saldo
// nasce), aplicado a uma factura do mesmo fornecedor (paga nas Compras sem mexer na conta).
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
const L = {};
const today = new Date().toISOString().slice(0, 10);
const balance = async () => (await api('GET', `finance/accounts/${L.account.id}`)).balance;

await step('preparar: conta com 20 000, fornecedor homologado com uma factura de 2 280 validada (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `adf17_${S}`, name: `executa adiantamentos ${S}`,
    permissionCodes: [
      'procurement.suppliers.approve', 'procurement.orders.approve', 'finance.treasury.confirm',
      'finance.payments.read', 'finance.payments.confirm',
    ],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `D${S}`, legalName: `Entidade adiantamentos ${S}, Lda.`, taxId: `5${S}91`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  for (const [t, c] of [['PURCHASE_ORDER', 'OB'], ['PURCHASE_RECEIPT', 'RB'], ['PURCHASE_INVOICE', 'FB']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}D${S}`, prefix: `${c}D${S}/` });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade adiantamentos ${S}`, bankName: `Banco ${S}`, accountNumber: `77${S}0091`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', {
    legalEntityId: L.le.id, kind: 'BANK', code: `D${S}`, name: `Banco adiantamentos ${S}`, bankAccountId: bank.id, openingBalance: '20000', openingDate: today,
  });
  const tx = (await api('GET', `finance/transactions?accountId=${L.account.id}`))[0];
  await api2('POST', `finance/transactions/${tx.id}/confirm`, { expectedVersion: tx.version });
  const un = await api('POST', 'inventory/settings/uoms', { code: `D${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const prod = await api('POST', 'inventory/products', { sku: `DT-${S}`, name: `Peça ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const wh = await api('POST', 'inventory/warehouses', { code: `D${S}`, name: `Armazém adiantamentos ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FD${S}`, name: `Fornecedor adiantamentos ${S}`, partnerType: 'ORGANIZATION', taxId: `5${S}93`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  L.supplier = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: L.supplier.id, warehouseId: wh.id,
    lines: [{ productId: prod.id, quantity: '2', unitPrice: '1000', taxRate: '14' }],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  for (let n = 0; o.approvalStatus !== 'APPROVED' && n < 5; n++)
    o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  const r = await api('POST', 'procurement/receipts', { orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '2' }] });
  await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  let inv = await api('POST', 'procurement/invoices', {
    orderId: o.id, invoiceNumber: `FT D${S}/1`, invoiceDate: today, declaredTotal: '2280',
    lines: [{ orderLineId: o.lines[0].id, quantity: '2', unitPrice: '1000', taxRate: '14' }],
  });
  inv = await api('POST', `procurement/invoices/${inv.id}/validate`, { expectedVersion: inv.version });
  if (inv.status !== 'VALIDATED') throw new Error(inv.status);
  L.invoiceNumber = inv.invoiceNumber ?? `FT D${S}/1`;
});

await step('registar no ecrã um adiantamento de 1 000 ao fornecedor homologado: fica por executar', async () => {
  await admin.goto(`${BASE}/financas/adiantamentos-fornecedores`);
  await admin.getByTestId('sa-new').click();
  await admin.getByTestId('sa-account').selectOption(L.account.id);
  await admin.getByTestId('sa-supplier').selectOption(L.supplier.id);
  await admin.getByTestId('sa-amount').fill('1000');
  await admin.getByTestId('sa-reference').fill(`ADF-${S}`);
  await admin.getByTestId('sa-ok').click();
  await toast(/Adiantamento registado/);
  await admin.waitForURL(/\/financas\/pagamentos\/[0-9a-f-]{36}$/);
  L.paymentId = admin.url().split('/').pop();
  await admin.getByTestId('fpd-status').filter({ hasText: 'Por executar' }).waitFor();
  await admin.getByTestId('fpd-advance-info').filter({ hasText: 'Nasce quando for executado' }).waitFor();
  if ((await balance()) !== '20000.00') throw new Error('o registo mexeu na conta');
});

await step('outra pessoa executa: a conta mexe e o saldo do adiantamento nasce', async () => {
  await appr.goto(`${BASE}/financas/pagamentos/${L.paymentId}`);
  await appr.getByTestId('fpd-confirm').click();
  await appr.getByTestId('fpd-ok').click();
  await toast2(/Executado/);
  await appr.getByTestId('fpd-advance-info').filter({ hasText: 'Saldo 1 000,00' }).waitFor();
  if ((await balance()) !== '19000.00') throw new Error(`saldo ${await balance()}`);
});

await step('aplicar 600 à factura do fornecedor: a factura fica paga em parte e a conta não mexe', async () => {
  await admin.goto(`${BASE}/financas/adiantamentos-fornecedores`);
  await admin.getByRole('table', { name: 'Adiantamentos a fornecedores' }).locator('tr', { hasText: `Fornecedor adiantamentos ${S}` }).getByTestId('sa-link').click();
  await admin.waitForURL(/\/financas\/adiantamentos-fornecedores\/[0-9a-f-]{36}$/);
  await admin.getByTestId('sad-balance').filter({ hasText: '1 000,00' }).waitFor();
  const amount = admin.locator('[data-testid^="sad-amount-"]').first();
  await amount.fill('600');
  await admin.locator('[data-testid^="sad-apply-"]').first().click();
  await confirm1('Aplicar');
  await toast(/Aplicado a/);
  await admin.getByTestId('sad-balance').filter({ hasText: '400,00' }).waitFor();
  await admin.getByTestId('sad-applications').filter({ hasText: '600,00' }).waitFor();
  if ((await balance()) !== '19000.00') throw new Error('aplicar mexeu na conta');
  const titles = await api('GET', `finance/titles?kind=PAYABLE&legalEntityId=${L.le.id}`);
  const t = titles.find((x) => x.originRef.includes(`D${S}`));
  if (!t || t.open !== '1680.00') throw new Error(`em aberto ${t?.open}`);
  await admin.screenshot({ path: `${OUT}/01-adiantamento.png`, fullPage: true });
});

await step('telemóvel: lista e ficha do adiantamento sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/adiantamentos-fornecedores`, admin.url()]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
