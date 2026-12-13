import { apiOn, BASE, confirmOn, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const toast = toastOn(admin);
const toast2 = toastOn(appr);
const confirm2 = confirmOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const plus = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const pick = async (p, loc, text) => {
  await loc.locator('input').fill(text);
  await p.getByRole('option', { name: new RegExp(text) }).first().click();
};
const dlg = () => admin.getByRole('dialog');

await step('preparar: stock, produto e serviço, cliente com limite 500, orçamento aceite e quem aprova (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  L.series = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'SALES_ORDER', code: `EV${S}`, prefix: `EV${S}-` });
  const qs = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'SALES_QUOTE', code: `OQ${S}`, prefix: `OQ${S}-` });
  const un = await api('POST', 'inventory/settings/uoms', { code: `E${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.p = await api('POST', 'inventory/products', {
    sku: `CAB-${S}`, name: `Cabo ${S}`, productType: 'STOCKABLE', baseUomId: un.id, currency: 'AOA', salePrice: '100',
  });
  L.s = await api('POST', 'inventory/products', {
    sku: `MON-${S}`, name: `Montagem ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '300',
  });
  L.wh = await api('POST', 'inventory/warehouses', { code: `W${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  await api('POST', 'inventory/integrations/purchase-receipts', {
    idempotencyKey: `e2e-stock-${S}`, warehouseId: L.wh.id, orderRef: `PO-${S}`, documentRef: `GR-${S}`,
    lines: [{ productId: L.p.id, quantity: '10', unitCost: '60' }],
  });
  let c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CE${S}`, name: `Cliente encomenda ${S}`, partnerType: 'ORGANIZATION', taxId: `9${S}0004`, countryCode: 'AO' },
  });
  c = await api('POST', `sales/customers/${c.id}/credit`, { expectedVersion: c.version, creditLimit: '500', reason: 'E2E' });
  let q = await api('POST', 'sales/quotes', {
    legalEntityId: L.le.id, customerId: c.id, quoteDate: today, validUntil: plus(20),
    lines: [{ productId: L.p.id, quantity: '2', taxRate: '14' }],
  });
  q = await api('POST', `sales/quotes/${q.id}/submit`, { expectedVersion: q.version });
  q = await api('POST', `sales/quotes/${q.id}/send`, { expectedVersion: q.version, channel: 'HAND', seriesId: qs.id });
  q = await api('POST', `sales/quotes/${q.id}/accept`, { expectedVersion: q.version, versionNo: 1, decidedByName: 'Ana' });
  L.quote = q;
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `enc_${S}`, name: `aprovar encomendas ${S}`, permissionCodes: ['sales.orders.read', 'sales.orders.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  await admin.goto(`${BASE}/painel`);
});

await step('encomenda nova pela navegação: produto de stock e serviço', async () => {
  await admin.getByRole('link', { name: 'Encomendas de venda', exact: true }).first().click();
  await admin.waitForURL(/\/vendas\/encomendas$/);
  await admin.getByTestId('so-new').click();
  if (await admin.getByTestId('of-le').isEnabled()) await admin.getByTestId('of-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('of-customer'), `CE${S}`);
  await admin.getByTestId('of-warehouse').selectOption({ value: L.wh.id });
  await pick(admin, admin.getByTestId('of-product').first(), `CAB-${S}`);
  await admin.getByTestId('of-qty').first().fill('4');
  await admin.getByTestId('of-tax').first().fill('14');
  await admin.getByTestId('of-add').click();
  await pick(admin, admin.getByTestId('of-product').nth(1), `MON-${S}`);
  await admin.getByTestId('of-qty').nth(1).fill('1');
  await admin.getByTestId('of-tax').nth(1).fill('14');
  await admin.getByRole('button', { name: 'Criar encomenda' }).click();
  await admin.waitForURL(/\/vendas\/encomendas\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  // 4 × 100 + 300 = 700 + 14 % = 798,00.
  await admin.getByTestId('od-total').filter({ hasText: '798,00' }).waitFor();
});

await step('submeter: limite de crédito ultrapassado aguarda outra pessoa, que aprova e confirma', async () => {
  await admin.getByTestId('od-submit').click();
  await dlg().getByText('Os preços e o limite de crédito').waitFor();
  if (await admin.getByTestId('od-series').count()) await admin.getByTestId('od-series').selectOption({ value: L.series.id });
  await admin.getByTestId('od-ok').click();
  await toast(/submetida/);
  await admin.getByTestId('od-approval').filter({ hasText: 'Aprovação pendente' }).waitFor();
  await admin.getByTestId('od-reasons').filter({ hasText: 'Limite de crédito ultrapassado' }).waitFor();
  await admin.getByTestId('od-credit').filter({ hasText: '798,00' }).waitFor();
  if (await admin.getByTestId('od-approve').count()) throw new Error('quem submeteu pode aprovar');
  await appr.goto(L.url);
  await appr.getByTestId('od-approve').click();
  await confirm2('Aprovar');
  await toast2(/aprovada/);
  await admin.reload();
  await admin.getByTestId('od-status').filter({ hasText: 'Confirmada' }).waitFor();
  await admin.getByRole('heading', { name: new RegExp(`EV${S}-\\d+`) }).waitFor();
});

await step('reservar no inventário e expedir parcialmente (3 de 4 + serviço)', async () => {
  await admin.getByTestId('od-reserve').click();
  await toast(/Reserva registada/);
  await admin.getByTestId('od-reservation').filter({ hasText: 'Reservada' }).waitFor();
  await admin.getByTestId('od-deliver').click();
  await admin.getByTestId('od-d-qty').first().fill('3');
  await admin.getByTestId('od-ok').click();
  await toast(/Expedição registada/);
  await admin.getByTestId('od-delivery').filter({ hasText: 'Entrega parcial' }).waitFor();
  await admin.getByTestId('od-deliveries').getByText(new RegExp(`EV${S}-\\d+/E1`)).waitFor();
});

await step('fechar o resto com motivo: liberta a reserva e fecha', async () => {
  await admin.getByTestId('od-close').click();
  await admin.getByTestId('od-ok').click();
  await dlg().getByText(/motivo/i).first().waitFor();
  await admin.getByTestId('od-reason').fill('Cliente fica com 3');
  await admin.getByTestId('od-ok').click();
  await toast(/fechada/);
  await admin.getByTestId('od-status').filter({ hasText: 'Fechada' }).waitFor();
  await admin.getByTestId('od-history').getByText('Cliente fica com 3').waitFor();
});

await step('converter o orçamento aceite em encomenda (uma vez)', async () => {
  await admin.goto(`${BASE}/vendas/orcamentos/${L.quote.id}`);
  await admin.getByTestId('qd-convert').click();
  await admin.getByTestId('qd-c-warehouse').selectOption({ value: L.wh.id });
  await admin.getByTestId('qd-ok').click();
  await toast(/Encomenda criada a partir do orçamento/);
  await admin.waitForURL(/\/vendas\/encomendas\/[0-9a-f-]{36}$/);
  await admin.getByRole('link', { name: new RegExp(`OQ${S}-\\d+ v1`) }).waitFor();
  await admin.getByTestId('od-total').filter({ hasText: '228,00' }).waitFor();
  await admin.goto(`${BASE}/vendas/orcamentos/${L.quote.id}`);
  await admin.getByTestId('qd-status').filter({ hasText: 'Convertido' }).waitFor();
  await admin.getByTestId('qd-order').waitFor();
  if (await admin.getByTestId('qd-convert').count()) throw new Error('converter outra vez visível');
});

await step('telemóvel: ficha da encomenda sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.url);
  await m.getByTestId('od-state').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
