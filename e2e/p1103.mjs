import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const toast2 = toastOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));

await step('preparar: entidade, conta bancária aprovada e conta financeira, factura de 2 200 emitida (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `pag13_${S}`, name: `executa ${S}`,
    permissionCodes: ['sales.fiscal.confirm', 'finance.payments.confirm', 'finance.payments.read', 'finance.titles.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `P${S}`, legalName: `Entidade pagamentos ${S}, Lda.`, taxId: `5${S}11`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade pagamentos ${S}`, bankName: `Banco ${S}`, accountNumber: `66${S}0011`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', { legalEntityId: L.le.id, kind: 'BANK', code: `P${S}`, name: `Banco pagamentos ${S}`, bankAccountId: bank.id });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `P${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} P${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `P${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVP-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CP${S}`, name: `Cliente pagamentos ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}12`, countryCode: 'AO' },
  });
  const i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: sv.id, quantity: '2', taxCodeIds: [t.id] }],
  });
  L.inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
});

await step('novo recebimento no ecrã: conta, contraparte e factura (tudo); fica por executar', async () => {
  await admin.goto(`${BASE}/financas/pagamentos/novo?direction=IN`);
  await admin.getByTestId('pf-le').selectOption(L.le.id);
  await admin.getByTestId('pf-account').selectOption(L.account.id);
  await admin.getByTestId('pf-reference').fill(`TRF-${S}`);
  await admin.getByTestId('pf-party').selectOption({ label: `CP${S} — Cliente pagamentos ${S} (1)` });
  await admin.getByRole('button', { name: 'Tudo' }).click();
  await admin.getByTestId('pf-summary').filter({ hasText: '2 200,00' }).waitFor();
  await admin.getByRole('button', { name: 'Registar' }).click();
  await toast(/falta a execução/);
  await admin.waitForURL(/\/financas\/pagamentos\/[0-9a-f-]{36}$/);
  L.payId = admin.url().split('/').pop();
  await admin.getByTestId('fpd-status').filter({ hasText: 'Por executar' }).waitFor();
  if (await admin.getByTestId('fpd-confirm').count()) throw new Error('quem registou pode executar');
});

await step('outra pessoa executa: factura liquidada nas vendas, conta movimentada, título liquidado', async () => {
  await appr.goto(`${BASE}/financas/pagamentos/${L.payId}`);
  await appr.getByTestId('fpd-confirm').click();
  await appr.getByTestId('fpd-ok').click();
  await toast2(/Executado/);
  await appr.getByTestId('fpd-status').filter({ hasText: 'Executado' }).waitFor();
  await appr.getByTestId('fpd-settled').first().waitFor();
  const inv = await api('GET', `sales/invoices/${L.inv.id}`);
  if (inv.collectionStatus !== 'PAID') throw new Error(`factura ${inv.collectionStatus}`);
  const acc = await api('GET', `finance/accounts/${L.account.id}`);
  if (acc.balance !== '2200.00') throw new Error(`saldo ${acc.balance}`);
  await admin.reload();
  await admin.getByTestId('fpd-movement').click();
  await admin.waitForURL(/\/financas\/movimentos\/[0-9a-f-]{36}$/);
  await admin.getByTestId('ftd-status').filter({ hasText: 'Confirmado' }).waitFor();
  if (await admin.getByTestId('ftd-reverse').count()) throw new Error('liquidação estornável na tesouraria');
});

await step('liquidações passam para as Finanças (confirmação): a venda deixa de aceitar recebimentos directos', async () => {
  await admin.goto(`${BASE}/financas/liquidacoes`);
  const row = admin.getByRole('table', { name: 'Liquidações por entidade', exact: true }).locator('tr', { hasText: `P${S}` });
  await row.getByTestId('fs-mode').filter({ hasText: 'Nas origens' }).waitFor();
  await row.getByTestId('fs-toggle').click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Passar para as Finanças', exact: true }).click();
  await toast(/Definição guardada/);
  await row.getByTestId('fs-mode').filter({ hasText: 'Nas Finanças' }).waitFor();
  const r = await admin.evaluate(async ([le, c]) => {
    const tenant = localStorage.getItem('sg.tenantId');
    const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) ?? [])[1] ?? '');
    const res = await fetch('/api/v1/sales/receipts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant-id': tenant, 'x-xsrf-token': xsrf },
      body: JSON.stringify({ requestKey: `direct-${Date.now()}`, legalEntityId: le, customerId: c, amount: '10', method: 'CASH', receivedDate: new Date().toISOString().slice(0, 10) }),
    });
    return { status: res.status, body: await res.json() };
  }, [L.le.id, L.c.id]);
  if (r.status !== 409 || r.body.error.code !== 'SETTLEMENT_IN_FINANCE') throw new Error(JSON.stringify(r));
});

await step('telemóvel: lista e pagamento sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/pagamentos`, `${BASE}/financas/pagamentos/${L.payId}`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
