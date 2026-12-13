import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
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
const issueAs = async (p, kind) => {
  await p.getByTestId('nd-issue').click();
  await p.getByRole('dialog').getByText('fica numerada e imutável').waitFor();
  // A lista de séries só aparece quando há escolha: espera-a até 3 s em vez de um tempo fixo.
  await p.getByTestId('nd-series').waitFor({ timeout: 3000 }).catch(() => {});
  if (await p.getByTestId('nd-series').count()) await p.getByTestId('nd-series').selectOption({ value: L.series[kind].id });
  await p.getByTestId('nd-ok').click();
};

await step('preparar: imposto, séries FT/NC/ND/RC em simulação, encomenda expedida e facturada (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `nc8_${S}`, name: `notas ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'sales.notes.read', 'sales.notes.issue', 'sales.receipts.read', 'sales.receipts.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `N${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.series = {};
  for (const [kind, c] of [['INVOICE', 'FT'], ['CREDIT_NOTE', 'NC'], ['DEBIT_NOTE', 'ND'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: `${c}${S}`, fiscalYear: year, prefix: `${c} ${S}/` });
    L.series[kind] = await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const os = await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: 'SALES_ORDER', code: `EN${S}`, prefix: `EN${S}-` });
  const un = await api('POST', 'inventory/settings/uoms', { code: `N${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.p = await api('POST', 'inventory/products', { sku: `VAL-${S}`, name: `Válvula ${S}`, productType: 'STOCKABLE', baseUomId: un.id, currency: 'AOA', salePrice: '100' });
  L.s = await api('POST', 'inventory/products', { sku: `MON-${S}`, name: `Montagem ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '500' });
  const wh = await api('POST', 'inventory/warehouses', { code: `N${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  await api('POST', 'inventory/integrations/purchase-receipts', {
    idempotencyKey: `e2e-stock8-${S}`, warehouseId: wh.id, orderRef: `PO8-${S}`, documentRef: `GR8-${S}`,
    lines: [{ productId: L.p.id, quantity: '10', unitCost: '60' }],
  });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CN${S}`, name: `Cliente nota ${S}`, partnerType: 'ORGANIZATION', taxId: `7${S}0008`, countryCode: 'AO', addressLine: 'Rua da Nota 1', city: 'Luanda' },
  });
  let so = await api('POST', 'sales/orders', {
    legalEntityId: L.le.id, customerId: L.c.id, warehouseId: wh.id, orderDate: today,
    lines: [{ productId: L.p.id, quantity: '4', taxRate: '10' }, { productId: L.s.id, quantity: '1', taxRate: '10' }],
  });
  so = await api('POST', `sales/orders/${so.id}/submit`, { expectedVersion: so.version, seriesId: os.id });
  so = await api('POST', `sales/orders/${so.id}/deliver`, {
    expectedVersion: so.version, requestKey: `e2e-deliv8-${S}`, deliveryDate: today,
    lines: [{ lineId: so.lines[0].id, quantity: '3' }, { lineId: so.lines[1].id, quantity: '1' }],
  });
  L.order = so;
  let inv = await api('POST', 'sales/invoices', {
    orderId: so.id, invoiceDate: today,
    lines: [{ orderLineId: so.lines[0].id, quantity: '3', taxCodeIds: [t.id] }, { orderLineId: so.lines[1].id, quantity: '1', taxCodeIds: [t.id] }],
  });
  L.inv = await api('POST', `sales/invoices/${inv.id}/issue`, { expectedVersion: inv.version, seriesId: L.series.INVOICE.id }); // 880,00
});

await step('devolução física na encomenda: 1 unidade volta ao armazém, sem mexer na factura', async () => {
  await admin.goto(`${BASE}/vendas/encomendas/${L.order.id}`);
  await admin.getByTestId('od-return').click();
  await admin.getByTestId('od-r-qty').first().waitFor();
  await admin.getByTestId('od-r-qty').first().fill('1');
  await admin.getByTestId('od-r-reason').fill('Válvula com fuga');
  await admin.getByTestId('od-ok').click();
  await toast(/Devolução registada/);
  await admin.getByTestId('od-returns').getByText(`${L.order.number}/D1`).waitFor();
  const inv = await api('GET', `sales/invoices/${L.inv.id}`);
  if (inv.status !== 'ISSUED' || inv.creditedTotal !== '0.00') throw new Error('a devolução mexeu na factura');
});

await step('nota de crédito a partir da factura, ligada à devolução; quem preparou não emite', async () => {
  await admin.goto(`${BASE}/vendas/facturas/${L.inv.id}`);
  await admin.getByTestId('id-credit-note').click();
  await admin.waitForURL(/\/vendas\/notas\/nova\?/);
  await admin.getByTestId('nf-line-1').waitFor();
  await admin.getByTestId('nf-reason-code').selectOption('RETURN');
  await admin.getByTestId('nf-reason').fill('Devolução da válvula com fuga');
  await admin.getByTestId('nf-return').selectOption({ index: 1 });
  await admin.getByTestId('nf-qty-1').fill('2');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  // Mais do que voltou na devolução: recusado na linha.
  await admin.getByTestId('nf-line-1').getByText(/só há 1 por creditar/).waitFor();
  await admin.getByTestId('nf-qty-1').fill('1');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toast(/Rascunho criado/);
  await admin.waitForURL(/\/vendas\/notas\/[0-9a-f-]{36}$/);
  L.ncUrl = admin.url();
  await admin.getByTestId('nd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('nd-total').filter({ hasText: '110,00' }).waitFor();
  await admin.getByTestId('nd-return').getByText(`${L.order.number}/D1`).waitFor();
  if (await admin.getByTestId('nd-issue').count()) throw new Error('quem preparou pode emitir a nota de crédito');
});

await step('outra pessoa emite: número NC em simulação, factura corrigida com 770,00 em dívida', async () => {
  await appr.goto(L.ncUrl);
  await issueAs(appr, 'CREDIT_NOTE');
  await toast2(/Nota emitida/);
  await appr.getByTestId('nd-status').filter({ hasText: 'Emitida' }).waitFor();
  await appr.getByRole('heading', { name: new RegExp(`NC ${S}/\\d+`) }).waitFor();
  await appr.getByTestId('nd-simulation').waitFor();
  await admin.goto(`${BASE}/vendas/facturas/${L.inv.id}`);
  await admin.getByTestId('id-status').filter({ hasText: 'Corrigida' }).waitFor();
  await admin.getByTestId('id-open').filter({ hasText: '770,00' }).waitFor();
  await admin.getByTestId('id-notes').getByText(new RegExp(`NC ${S}/`)).waitFor();
});

await step('nota de débito por valor na linha do serviço: emitida por quem a preparou, dívida 825,00', async () => {
  await admin.getByTestId('id-debit-note').click();
  await admin.getByTestId('nf-line-2').waitFor();
  await admin.getByTestId('nf-reason-code').selectOption('ADDITIONAL_CHARGE');
  await admin.getByTestId('nf-reason').fill('Deslocação adicional');
  if (await admin.getByTestId('nf-qty-2').count()) throw new Error('débito por quantidade disponível');
  await admin.getByTestId('nf-amount-2').fill('50');
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toast(/Rascunho criado/);
  await admin.waitForURL(/\/vendas\/notas\/[0-9a-f-]{36}$/);
  await issueAs(admin, 'DEBIT_NOTE');
  await toast(/Nota emitida/);
  await admin.getByRole('heading', { name: new RegExp(`ND ${S}/\\d+`) }).waitFor();
  await admin.getByTestId('nd-invoice').click();
  await admin.getByTestId('id-open').filter({ hasText: '825,00' }).waitFor();
});

await step('factura paga; nova nota de crédito fica como crédito do cliente e é reembolsada com confirmação', async () => {
  let rc = await api('POST', 'sales/receipts', {
    requestKey: `e2e-rc8-${S}`, legalEntityId: L.le.id, customerId: L.c.id, purpose: 'RECEIPT', amount: '825',
    receivedDate: today, method: 'CASH', allocations: [{ invoiceId: L.inv.id, amount: '825' }],
  });
  await api2('POST', `sales/receipts/${rc.id}/confirm`, { expectedVersion: rc.version, seriesId: L.series.RECEIPT.id });
  const inv = await api('GET', `sales/invoices/${L.inv.id}`);
  let nc = await api('POST', 'sales/notes', {
    kind: 'CREDIT', invoiceId: L.inv.id, reasonCode: 'PRICE_CORRECTION', reason: 'Preço da montagem acordado a menos',
    noteDate: today, lines: [{ invoiceLineId: inv.lines[1].id, mode: 'VALUE', amount: '100' }],
  });
  await api2('POST', `sales/notes/${nc.id}/issue`, { expectedVersion: nc.version, seriesId: L.series.CREDIT_NOTE.id });
  await admin.goto(`${BASE}/vendas/notas/${nc.id}`);
  await admin.getByTestId('nd-available').filter({ hasText: '110,00' }).waitFor();
  await admin.getByTestId('nd-refund').click();
  await admin.getByTestId('nd-r-method').selectOption('CASH');
  await admin.getByTestId('nd-ok').click();
  await toast(/Reembolso registado/);
  await admin.getByTestId('nd-rf-status').filter({ hasText: 'Por confirmar' }).waitFor();
  await admin.getByTestId('nd-available').filter({ hasText: '0,00' }).waitFor();
  if (await admin.getByTestId('nd-rf-confirm').count()) throw new Error('quem registou pode confirmar o reembolso');
  await appr.goto(`${BASE}/vendas/notas/${nc.id}`);
  await appr.getByTestId('nd-rf-confirm').click();
  await appr.getByTestId('nd-ok').click();
  await toast2(/Reembolso confirmado/);
  await appr.getByTestId('nd-rf-status').filter({ hasText: 'Pago' }).waitFor();
  L.refundUrl = appr.url();
});

await step('lista de notas e telemóvel sem deslocamento horizontal', async () => {
  await admin.goto(`${BASE}/vendas/notas`);
  await admin.locator("table").getByText(new RegExp(`ND ${S}/`)).first().waitFor();
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.refundUrl);
  await m.getByTestId('nd-credit').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
