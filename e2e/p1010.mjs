import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast = toastOn(admin);
const L = {};
const day = (n) => {
  const x = new Date();
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const year = Number(day(0).slice(0, 4));

await step('preparar: cliente com limite 2 000, facturas de 550 vencida há 10 dias e por vencer (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/sales`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `cb10_${S}`, name: `cobranças ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'sales.receipts.read', 'sales.receipts.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `C${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year - 1}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.series = {};
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: `K${c}${S}`, fiscalYear: Number(day(-40).slice(0, 4)), prefix: `${c} K${S}/` });
    L.series[kind] = await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `K${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVK-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '500' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30, creditLimit: '2000',
    partner: { code: `CK${S}`, name: `Cliente cobrança ${S}`, partnerType: 'ORGANIZATION', taxId: `4${S}0010`, countryCode: 'AO', addressLine: 'Rua 1', city: 'Luanda' },
  });
  const invoice = async (date) => {
    const i = await api('POST', 'sales/invoices', {
      legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: date,
      lines: [{ productId: sv.id, quantity: '1', taxCodeIds: [t.id] }],
    });
    return api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version, seriesId: L.series.INVOICE.id });
  };
  L.late = await invoice(day(-40));
  L.fresh = await invoice(day(0));
});

await step('lista de cobrança e ficha: em dívida, vencido, antiguidade e exposição ao limite', async () => {
  await admin.goto(`${BASE}/vendas/cobrancas`);
  await admin.getByRole('searchbox').first().fill(`CK${S}`);
  await admin.getByRole('link', { name: new RegExp(`CK${S}`) }).first().click();
  await admin.waitForURL(/\/vendas\/cobrancas\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('cd-open').filter({ hasText: '1 100,00' }).waitFor();
  await admin.getByTestId('cd-overdue').filter({ hasText: '550,00' }).waitFor();
  await admin.getByText('1–30 dias (10 d)').waitFor();
  await admin.getByTestId('cd-exposure').filter({ hasText: '1 100,00' }).waitFor();
  await admin.getByTestId('cd-available').filter({ hasText: '900,00' }).waitFor();
});

await step('promessa de pagamento: registada sem alterar saldos; contacto com próxima acção', async () => {
  await admin.getByTestId('cd-new-promise').click();
  await admin.getByTestId(`cd-p-inv-${L.late.number}`).check();
  await admin.getByTestId('cd-p-amount').fill('550');
  await admin.getByTestId('cd-p-contact').fill('Sr. Costa');
  await admin.getByTestId('cd-ok').click();
  await toast(/não é um pagamento/);
  await admin.getByTestId('cd-p-status').filter({ hasText: 'Em aberto' }).waitFor();
  await admin.getByTestId('cd-open').filter({ hasText: '1 100,00' }).waitFor();
  await admin.getByTestId('cd-new-activity').click();
  await admin.getByTestId('cd-a-outcome').selectOption('PROMISED');
  await admin.getByTestId('cd-a-notes').fill('Prometeu pagar a factura vencida');
  await admin.getByTestId('cd-a-next').fill(day(3));
  await admin.getByTestId('cd-ok').click();
  await toast(/Contacto registado/);
  await admin.getByTestId('cd-activities').getByText('Prometeu pagar a factura vencida').waitFor();
});

await step('pagamento confirmado da factura prometida: promessa cumprida e dívida 550,00', async () => {
  const r = await api('POST', 'sales/receipts', {
    requestKey: `e2e-cb-${S}`, legalEntityId: L.le.id, customerId: L.c.id, purpose: 'RECEIPT', amount: '550',
    receivedDate: day(0), method: 'CASH', allocations: [{ invoiceId: L.late.id, amount: '550' }],
  });
  await api2('POST', `sales/receipts/${r.id}/confirm`, { expectedVersion: r.version, seriesId: L.series.RECEIPT.id });
  await admin.goto(L.url);
  await admin.getByTestId('cd-p-status').filter({ hasText: 'Cumprida' }).waitFor();
  await admin.getByTestId('cd-open').filter({ hasText: '550,00' }).waitFor();
  await admin.getByTestId('cd-overdue').filter({ hasText: '0,00' }).waitFor();
});

await step('anular uma promessa em aberto com motivo', async () => {
  await admin.getByTestId('cd-new-promise').click();
  await admin.getByTestId(`cd-p-inv-${L.fresh.number}`).check();
  await admin.getByTestId('cd-p-amount').fill('550');
  await admin.getByTestId('cd-ok').click();
  await toast(/Promessa registada/);
  await admin.getByTestId('cd-p-cancel').click();
  await admin.getByTestId('cd-reason').fill('Cliente pediu outra data');
  await admin.getByTestId('cd-ok').click();
  await toast(/Promessa anulada/);
  await admin.getByTestId('cd-p-status').filter({ hasText: 'Anulada' }).waitFor();
});

await step('telemóvel: ficha de cobrança sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.url);
  await m.getByTestId('cd-credit').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
