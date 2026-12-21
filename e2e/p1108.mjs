import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.7b — reembolso de um adiantamento por usar: registado nas Vendas, pago nas Finanças por outra pessoa
// (a entidade liquida nas Finanças); a conta move-se e o reembolso fica confirmado nas Vendas.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const toast2 = toastOn(appr);
const confirm2 = confirmOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const balance = async () => (await api('GET', `finance/accounts/${L.account.id}`)).balance;

await step('preparar: recebimento de 3 000 com 800 de adiantamento, entidade a liquidar nas Finanças (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `reb17_${S}`,
    name: `paga reembolsos ${S}`,
    permissionCodes: ['sales.fiscal.confirm', 'finance.payments.read', 'finance.payments.confirm', 'finance.treasury.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `R${S}`, legalName: `Entidade reembolsos ${S}, Lda.`, taxId: `5${S}81`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade reembolsos ${S}`, bankName: `Banco ${S}`, accountNumber: `99${S}0081`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', {
    legalEntityId: L.le.id, kind: 'BANK', code: `R${S}`, name: `Banco reembolsos ${S}`, bankAccountId: bank.id,
    openingBalance: '10000', openingDate: today,
  });
  const opening = (await api('GET', `finance/transactions?accountId=${L.account.id}`))[0];
  await api2('POST', `finance/transactions/${opening.id}/confirm`, { expectedVersion: opening.version });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `R${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} R${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `R${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVR-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  const c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CR${S}`, name: `Cliente reembolsos ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}82`, countryCode: 'AO' },
  });
  const i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: c.id, invoiceDate: today,
    lines: [{ productId: sv.id, quantity: '2', taxCodeIds: [t.id] }],
  });
  const inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
  const title = (await api('GET', `finance/titles?kind=RECEIVABLE&legalEntityId=${L.le.id}`)).find((x) => x.originId === inv.id);
  const p = await api('POST', 'finance/payments', {
    requestKey: `e2e-reb-${S}`, accountId: L.account.id, direction: 'IN', method: 'TRANSFER', reference: `TRF-R-${S}`,
    valueDate: today, amount: '3000', acceptAdvance: true, allocations: [{ titleId: title.id, amount: '2200' }],
  });
  const done = await api2('POST', `finance/payments/${p.id}/confirm`, { expectedVersion: p.version });
  L.receiptId = done.allocations[0].originSettlementId;
  await api('PUT', `finance/settings/${L.le.id}`, { expectedVersion: 0, settlementInFinance: true });
  if ((await balance()) !== '13000.00') throw new Error(`saldo ${await balance()}`);
});

await step('nas Vendas: reembolsar 300 do adiantamento no ecrã do recibo (fica por pagar, reserva o adiantamento)', async () => {
  await admin.goto(`${BASE}/vendas/recebimentos/${L.receiptId}`);
  await admin.getByTestId('rcd-advance-balance').filter({ hasText: 'disponível 800,00' }).waitFor();
  await admin.getByTestId('rcd-refund').click();
  await admin.getByTestId('rcd-r-amount').fill('300');
  await admin.getByTestId('rcd-r-reference').fill(`DEV-${S}`);
  await admin.getByTestId('rcd-ok').click();
  await toast(/Reembolso registado/);
  await admin.getByTestId('rcd-refund-status').filter({ hasText: 'Por pagar' }).waitFor();
  if ((await balance()) !== '13000.00') throw new Error('o registo mexeu na conta');
});

await step('nas Finanças: quem registou não paga; outra pessoa escolhe a conta e paga', async () => {
  await admin.goto(`${BASE}/financas/reembolsos`);
  const t = admin.getByRole('table', { name: 'Reembolsos por pagar' });
  await t.locator('tr', { hasText: `Cliente reembolsos ${S}` }).getByText('Outra pessoa paga').waitFor();
  await appr.goto(`${BASE}/financas/reembolsos`);
  await appr.getByTestId(`rf-account-DEV-${S}`).selectOption(L.account.id);
  await appr.getByTestId(`rf-pay-DEV-${S}`).click();
  await confirm2('Pagar');
  await toast2(/Reembolso pago/);
  await appr.getByTestId(`rf-pay-DEV-${S}`).waitFor({ state: 'detached' });
  if ((await balance()) !== '12700.00') throw new Error(`saldo ${await balance()}`);
  await appr.screenshot({ path: `${OUT}/01-reembolsos.png`, fullPage: true });
});

await step('o recibo mostra o reembolso pago e o adiantamento disponível de 500', async () => {
  await admin.goto(`${BASE}/vendas/recebimentos/${L.receiptId}`);
  await admin.getByTestId('rcd-refund-status').filter({ hasText: 'Pago' }).waitFor();
  await admin.getByTestId('rcd-advance-balance').filter({ hasText: 'reembolsado 300,00' }).waitFor();
  await admin.getByTestId('rcd-advance-balance').filter({ hasText: 'disponível 500,00' }).waitFor();
});

await step('telemóvel: reembolsos e recibo sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'aprovacao@demo.invalid');
  await mp.goto(`${BASE}/financas/reembolsos`);
  await mp.getByRole('heading').first().waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
