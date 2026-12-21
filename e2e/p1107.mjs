import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.7a — estorno de pagamentos executados: pedido com motivo por uma pessoa, execução ou recusa por outra; o
// recibo é anulado (em simulação), a factura volta a ficar em dívida e a conta é devolvida.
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

/** Recebimento de uma factura nova, registado pelo administrador e executado pela outra pessoa (API). */
const receipt = async (qty, ref) => {
  const i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: L.sv.id, quantity: qty, taxCodeIds: [L.tax.id] }],
  });
  const inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
  const title = (await api('GET', `finance/titles?kind=RECEIVABLE&legalEntityId=${L.le.id}`)).find((x) => x.originId === inv.id);
  const p = await api('POST', 'finance/payments', {
    requestKey: `e2e-est-${S}-${ref}`, accountId: L.account.id, direction: 'IN', method: 'TRANSFER', reference: ref,
    valueDate: today, amount: title.amount, allocations: [{ titleId: title.id, amount: title.amount }],
  });
  const done = await api2('POST', `finance/payments/${p.id}/confirm`, { expectedVersion: p.version });
  return { inv, payment: done };
};
const balance = async () => (await api('GET', `finance/accounts/${L.account.id}`)).balance;

await step('preparar: conta com saldo e um recebimento de 2 200 executado por outra pessoa (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `est17_${S}`,
    name: `estorna ${S}`,
    permissionCodes: [
      'sales.fiscal.confirm',
      'finance.payments.read',
      'finance.payments.confirm',
      'finance.payments.reverse',
      'finance.treasury.confirm',
    ],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `E${S}`, legalName: `Entidade estornos ${S}, Lda.`, taxId: `5${S}71`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade estornos ${S}`, bankName: `Banco ${S}`, accountNumber: `88${S}0071`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', {
    legalEntityId: L.le.id, kind: 'BANK', code: `E${S}`, name: `Banco estornos ${S}`, bankAccountId: bank.id,
    openingBalance: '10000', openingDate: today,
  });
  const opening = (await api('GET', `finance/transactions?accountId=${L.account.id}`))[0];
  await api2('POST', `finance/transactions/${opening.id}/confirm`, { expectedVersion: opening.version });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `E${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.tax = t;
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} E${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `E${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.sv = await api('POST', 'inventory/products', { sku: `SVE-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CE${S}`, name: `Cliente estornos ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}72`, countryCode: 'AO' },
  });
  L.first = await receipt('2', `TRF-E1-${S}`);
  if ((await balance()) !== '12200.00') throw new Error(`saldo ${await balance()}`);
});

await step('pedir o estorno no ecrã, com motivo: fica pendente e quem pediu não o executa', async () => {
  await admin.goto(`${BASE}/financas/pagamentos/${L.first.payment.id}`);
  await admin.getByTestId('fpd-status').filter({ hasText: 'Executado' }).waitFor();
  await admin.getByTestId('fpd-rev-request').click();
  await admin.getByTestId('fpd-reason').fill('Transferência devolvida pelo banco');
  await admin.getByTestId('fpd-ok').click();
  await toast(/Estorno pedido/);
  await admin.getByTestId('fpd-rev-status').filter({ hasText: 'Estorno pedido' }).waitFor();
  if (await admin.getByTestId('fpd-rev-execute').count()) throw new Error('quem pediu pode executar');
  if ((await balance()) !== '12200.00') throw new Error('o pedido mexeu na conta');
});

await step('outra pessoa executa: pagamento estornado, recibo anulado, factura em dívida, conta devolvida', async () => {
  await appr.goto(`${BASE}/financas/pagamentos/${L.first.payment.id}`);
  await appr.getByTestId('fpd-rev-execute').click();
  await confirm2('Executar estorno');
  await toast2(/Estornado/);
  await appr.getByTestId('fpd-status').filter({ hasText: 'Estornado' }).waitFor();
  await appr.getByTestId('fpd-rev-status').filter({ hasText: 'Estorno executado' }).waitFor();
  await appr.getByTestId('fpd-rev-movement').waitFor();
  await appr.getByTestId('fpd-settled').filter({ hasText: 'Estornado na origem' }).waitFor();
  if ((await balance()) !== '10000.00') throw new Error(`saldo ${await balance()}`);
  const inv = await api('GET', `sales/invoices/${L.first.inv.id}`);
  if (inv.collectionStatus !== 'UNPAID') throw new Error(`factura ${inv.collectionStatus}`);
  const p = await api('GET', `finance/payments/${L.first.payment.id}`);
  const r = await api('GET', `sales/receipts/${p.allocations[0].originSettlementId}`);
  if (r.status !== 'REVERSED') throw new Error(`recibo ${r.status}`);
  await appr.screenshot({ path: `${OUT}/01-estorno.png`, fullPage: true });
});

await step('recusa com motivo por outra pessoa: nada muda e o estorno pode voltar a ser pedido', async () => {
  L.second = await receipt('1', `TRF-E2-${S}`);
  await api('POST', `finance/payments/${L.second.payment.id}/reversal`, { requestKey: `e2e-est-req-${S}`, reason: 'Pedido de teste' });
  await appr.goto(`${BASE}/financas/pagamentos/${L.second.payment.id}`);
  await appr.getByTestId('fpd-rev-reject').click();
  await appr.getByTestId('fpd-reason').fill('O cliente confirmou a transferência');
  await appr.getByTestId('fpd-ok').click();
  await toast2(/Estorno recusado/);
  await appr.getByTestId('fpd-rev-status').filter({ hasText: 'Estorno recusado' }).waitFor();
  await appr.getByTestId('fpd-status').filter({ hasText: 'Executado' }).waitFor();
  await admin.goto(`${BASE}/financas/pagamentos/${L.second.payment.id}`);
  await admin.getByTestId('fpd-rev-request').waitFor();
  if ((await balance()) !== '11100.00') throw new Error(`saldo ${await balance()}`);
});

await step('telemóvel: ficha do pagamento estornado sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'aprovacao@demo.invalid');
  await mp.goto(`${BASE}/financas/pagamentos/${L.first.payment.id}`);
  await mp.getByRole('heading').first().waitFor();
  await mp.waitForLoadState('networkidle');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
