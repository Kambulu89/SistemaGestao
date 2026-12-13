import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const EVIDENCE = new URL('./fixtures/bomba-partida.png', import.meta.url).pathname;
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: ordem com 6 bombas e a instalação recebidas e facturadas (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  for (const [t, c] of [
    ['PURCHASE_ORDER', 'OD'], ['PURCHASE_RECEIPT', 'RD'], ['PURCHASE_INVOICE', 'FD'],
    ['PURCHASE_RETURN', 'DV'], ['PURCHASE_CREDIT_NOTE', 'NC'],
  ])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CD${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const un = await api('POST', 'inventory/settings/uoms', { code: `D${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BD-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const wh = await api('POST', 'inventory/warehouses', { code: `D${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `devolucao_${S}`, name: `devolução ${S}`,
    permissionCodes: ['procurement.suppliers.approve', 'procurement.orders.approve', 'procurement.returns.read', 'procurement.invoices.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  const api2 = apiOn(appr);
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FD${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `4${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  s = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: s.id, warehouseId: wh.id,
    lines: [
      { productId: L.prod.id, quantity: '10', unitPrice: '1000', discountRate: '10', taxRate: '14' },
      { description: `Instalação ${S}`, quantity: '1', unitPrice: '5000' },
    ],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  let r = await api('POST', 'procurement/receipts', {
    orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '6' }, { orderLineId: o.lines[1].id, quantity: '1' }],
  });
  r = await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  let inv = await api('POST', 'procurement/invoices', {
    orderId: o.id, invoiceNumber: `FT ${S}/9`, invoiceDate: day(0), declaredTotal: '11156',
    lines: [
      { orderLineId: o.lines[0].id, quantity: '6', unitPrice: '1000', discountRate: '10', taxRate: '14' },
      { orderLineId: o.lines[1].id, quantity: '1', unitPrice: '5000' },
    ],
  });
  inv = await api('POST', `procurement/invoices/${inv.id}/validate`, { expectedVersion: inv.version });
  if (inv.status !== 'VALIDATED') throw new Error(`factura ${inv.status}`);
  Object.assign(L, { po: o, rc: r, inv });
});

await step('não conformidade a partir da recepção: rascunho a crédito com 2 bombas danificadas', async () => {
  await admin.goto(`${BASE}/compras/recepcoes/${L.rc.id}`);
  await admin.getByTestId('rd-return').click();
  await admin.waitForURL(/\/compras\/devolucoes\/nova\?receiptId=/);
  const acc = admin.getByTestId('dvl-0');
  await acc.getByText(/Aceite \(em stock\) · disponível 6/).waitFor();
  await admin.getByTestId('dvf-reason').selectOption('DAMAGED');
  await admin.getByTestId('dvf-remedy').selectOption('CREDIT');
  await admin.getByTestId('dvf-description').fill('Duas bombas chegaram com a carcaça partida');
  await admin.getByTestId('dvf-carrier').fill(`GT-${S}`);
  await acc.getByTestId('dvl-qty').fill('7');
  await acc.getByText('Acima do disponível nesta linha.').waitFor();
  await acc.getByTestId('dvl-qty').fill('2');
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await toastOn(admin)(/Devolução registada em rascunho/);
  await admin.waitForURL(/\/compras\/devolucoes\/[0-9a-f-]{36}$/);
  L.retUrl = admin.url();
  await admin.getByTestId('dv-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('dv-evidence').filter({ hasText: 'Sem evidências' }).waitFor();
  if (!(await admin.getByTestId('dv-confirm').isDisabled())) throw new Error('confirmar sem evidência');
});

await step('evidência junta e confirmação: sai do stock, ordem acertada, crédito pendente; recepção já não se estorna', async () => {
  await admin.getByTestId('dv-attachments').locator('input[type=file]').setInputFiles(EVIDENCE);
  await toastOn(admin)(/carregado/);
  await admin.getByTestId('dv-evidence').filter({ hasText: '1 evidência' }).waitFor();
  await admin.getByTestId('dv-confirm').click();
  await confirmOn(admin)('Confirmar');
  await toastOn(admin)(/Devolução confirmada/);
  await admin.getByTestId('dv-status').filter({ hasText: 'Confirmada' }).waitFor();
  await admin.getByTestId('dv-credit').filter({ hasText: 'Crédito pendente' }).waitFor();
  await admin.getByTestId('dv-posting').waitFor();
  await admin.getByTestId('dv-credit-qty').filter({ hasText: /0\s*\/\s*2/ }).waitFor();
  if (await admin.locator('input[type=file]').count()) throw new Error('evidências editáveis depois de confirmada');
  await admin.screenshot({ path: `${OUT}/01-devolucao.png`, fullPage: true });
  await admin.goto(`${BASE}/compras/recepcoes/${L.rc.id}`);
  await admin.getByTestId('rd-returns').getByText(/DV\d+\//).first().waitFor();
  if (await admin.getByTestId('rd-reverse').count()) throw new Error('recepção com devolução continua a estornar-se');
  // O leitor (aprovação) vê a devolução, sem acções.
  await appr.goto(L.retUrl);
  await appr.getByTestId('dv-status').filter({ hasText: 'Confirmada' }).waitFor();
  if (await appr.getByTestId('dv-credit-new').count()) throw new Error('leitor vê registar nota de crédito');
});

await step('nota de crédito a partir da devolução: quantidade pendente e total; validar abate a factura', async () => {
  await admin.goto(L.retUrl);
  await admin.getByTestId('dv-credit-new').first().click();
  await admin.waitForURL(/\/compras\/notas-credito\/nova\?/);
  await admin.getByTestId('ncf-total').filter({ hasText: '2 052,00' }).waitFor();
  await admin.getByTestId('ncf-number').fill(`NC ${S}/1`);
  await admin.getByTestId('ncf-reason').fill('Bombas danificadas devolvidas');
  await admin.getByTestId('ncf-declared').fill('2000');
  await admin.getByTestId('ncf-total').filter({ hasText: /diferença para o declarado\s*[−-]52,00/ }).waitFor();
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await admin.getByText(/difere do calculado pela factura/).first().waitFor();
  await admin.getByTestId('ncf-declared').fill('2052');
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await toastOn(admin)(/Nota de crédito registada/);
  await admin.waitForURL(/\/compras\/notas-credito\/[0-9a-f-]{36}$/);
  await admin.getByTestId('nc-validate').click();
  await confirmOn(admin)('Validar');
  await toastOn(admin)(/Nota de crédito validada/);
  await admin.getByTestId('nc-status').filter({ hasText: 'Validada' }).waitFor();
  await admin.screenshot({ path: `${OUT}/02-nota-credito.png`, fullPage: true });
  await admin.goto(L.retUrl);
  await admin.getByTestId('dv-credit').filter({ hasText: 'Creditada' }).waitFor();
  await admin.goto(`${BASE}/compras/facturas/${L.inv.id}`);
  await admin.getByTestId('id-balance').filter({ hasText: /Creditado 2 052,00.*saldo da factura 9 104,00/ }).waitFor();
});

await step('a mesma nota de crédito outra vez é recusada como duplicada', async () => {
  await admin.getByTestId('id-credit-new').click();
  await admin.waitForURL(/\/compras\/notas-credito\/nova\?invoiceId=/);
  await admin.getByTestId('ncf-number').fill(`nc ${S}/1`);
  await admin.getByTestId('ncf-reason').fill('Outra vez');
  await admin.getByTestId('ncf-declared').fill('100');
  await admin.getByTestId('ncl-1').getByTestId('ncl-amount').fill('100');
  await admin.getByRole('button', { name: 'Registar rascunho' }).click();
  await admin.getByText(/Esta nota de crédito do fornecedor já está registada/).first().waitFor();
});

await step('listas e telemóvel (390 px): devolução sem deslocamento horizontal', async () => {
  await admin.goto(`${BASE}/painel`);
  await admin.getByRole('link', { name: 'Devoluções a fornecedor' }).first().click();
  await admin.waitForURL(/\/compras\/devolucoes$/);
  await admin.getByRole('row').filter({ hasText: `Fornecedor ${S}` }).getByText('Creditada').waitFor();
  await admin.getByRole('link', { name: 'Notas de crédito' }).first().click();
  await admin.getByRole('row').filter({ hasText: `NC ${S}/1` }).getByText('Validada').waitFor();
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.retUrl);
  await mp.getByTestId('dv-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
