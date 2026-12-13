import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const YEAR = new Date().getFullYear();
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const L = {};

await step('preparar: centro de custo, fornecedor, conta bancária e duas requisições por aprovar (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 09' });
  await admin.goto(`${BASE}/painel`);
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  for (const [t, c] of [
    ['PURCHASE_REQUISITION', 'RQ'], ['PURCHASE_ORDER', 'OB'], ['PURCHASE_RECEIPT', 'RB'], ['PURCHASE_INVOICE', 'FB'],
  ])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}${S}`, prefix: `${c}${S}/` });
  for (const l of await api('GET', 'procurement/approval-levels'))
    if (l.status === 'ACTIVE') await api('PATCH', `procurement/approval-levels/${l.id}`, { expectedVersion: l.version, status: 'INACTIVE' });
  await api('POST', 'procurement/approval-levels', { code: `CB${S}`, name: `Chefia ${S}`, sequence: 1, minAmount: '0' });
  const dept = await api('POST', 'organization/departments', { code: `D${S}`, name: `Oficina ${S}`, legalEntityId: L.le.id });
  L.cc = await api('POST', 'organization/cost-centers', { code: `CC${S}`, name: `Manutenção ${S}`, legalEntityId: L.le.id });
  const un = await api('POST', 'inventory/settings/uoms', { code: `B${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.prod = await api('POST', 'inventory/products', { sku: `BB-${S}`, name: `Bomba ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  L.wh = await api('POST', 'inventory/warehouses', { code: `B${S}`, name: `Armazém ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `orcamento_${S}`, name: `orçamento ${S}`,
    permissionCodes: [
      'procurement.suppliers.approve', 'procurement.orders.approve', 'procurement.requisitions.approve',
      'procurement.budgets.read', 'procurement.payables.read',
    ],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.api2 = apiOn(appr);
  let s = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `FB${S}`, name: `Fornecedor ${S}`, partnerType: 'ORGANIZATION', taxId: `5${S}0001`, countryCode: 'AO' },
  });
  s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
  L.sup = await L.api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
  let bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: 'Empresa de Demonstração', bankName: `Banco ${S}`,
    accountNumber: `00${S}123456`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await L.api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  const req = async (qty, purpose) => {
    let r = await api('POST', 'procurement/requisitions', {
      departmentId: dept.id, costCenterId: L.cc.id, neededBy: day(20), purpose,
      lines: [{ productId: L.prod.id, quantity: qty, estimatedUnitPrice: '1000' }],
    });
    return api('POST', `procurement/requisitions/${r.id}/submit`, { expectedVersion: r.version });
  };
  L.r1 = await req('10', `Bombas para a estação ${S}`);
  L.r2 = await req('6', `Reserva de bombas ${S}`);
});

await step('verba do centro de custo pela navegação: 15 000,00 com bloqueio', async () => {
  await admin.getByRole('link', { name: 'Orçamento de compras' }).first().click();
  await admin.waitForURL(/\/compras\/orcamento$/);
  await admin.getByTestId('bg-new').click();
  await admin.getByTestId('bg-cc').selectOption(L.cc.id);
  await admin.getByTestId('bg-amount').fill('15000');
  await admin.getByTestId('bg-control').selectOption('BLOCK');
  await admin.getByTestId('bg-save').click();
  await toastOn(admin)(/Verba guardada/);
  await admin.getByTestId(`bg-available-CC${S}`).filter({ hasText: '15 000,00' }).waitFor();
});

await step('aprovar a requisição compromete a verba; a segunda passaria a verba e é recusada', async () => {
  await appr.goto(`${BASE}/compras/requisicoes/${L.r1.id}`);
  await appr.getByTestId('rd-approve').click();
  await confirmOn(appr)('Aprovar');
  await toastOn(appr)(/Requisição aprovada/);
  await appr.goto(`${BASE}/compras/requisicoes/${L.r2.id}`);
  await appr.getByTestId('rd-approve').click();
  await confirmOn(appr)('Aprovar');
  await appr.getByTestId('rd-error').getByText(/Passa a verba de compras/).waitFor();
  await appr.getByTestId('rd-status').filter({ hasText: /aprovação/i }).waitFor();
  await appr.goto(`${BASE}/compras/orcamento`);
  const row = appr.getByRole('row').filter({ hasText: `CC${S}` });
  await row.getByText('10 000,00').first().waitFor();
  await appr.getByTestId(`bg-available-CC${S}`).filter({ hasText: '5 000,00' }).waitFor();
  if (await appr.getByTestId('bg-new').count()) throw new Error('leitor vê Nova verba');
  await row.getByRole('button', { name: /Documentos de/ }).click();
  await appr.getByTestId('bg-documents').getByText(/Requisição/).first().waitFor();
  await appr.screenshot({ path: `${OUT}/01-orcamento.png`, fullPage: true });
});

await step('ordem, recepção e factura (API): a ordem tira à requisição o que encomenda; a factura cria a obrigação', async () => {
  let o = await api('POST', 'procurement/orders', {
    legalEntityId: L.le.id, supplierId: L.sup.id, warehouseId: L.wh.id, costCenterId: L.cc.id,
    lines: [{ requisitionLineId: L.r1.lines[0].id, quantity: '6', unitPrice: '1000', taxRate: '14' }],
  });
  o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
  o = await L.api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
  o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
  const b = (await api('GET', `procurement/budgets?fiscalYear=${YEAR}`)).find((x) => x.costCenter.id === L.cc.id);
  if (b.committedRequisitions !== '4000.00' || b.committedOrders !== '6000.00')
    throw new Error(`compromisso ${b.committedRequisitions} + ${b.committedOrders}`);
  let r = await api('POST', 'procurement/receipts', { orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '6' }] });
  await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  let inv = await api('POST', 'procurement/invoices', {
    orderId: o.id, invoiceNumber: `FT ${S}/10`, invoiceDate: day(0), declaredTotal: '6840',
    lines: [{ orderLineId: o.lines[0].id, quantity: '6', unitPrice: '1000', taxRate: '14' }],
  });
  inv = await api('POST', `procurement/invoices/${inv.id}/validate`, { expectedVersion: inv.version });
  if (inv.status !== 'VALIDATED') throw new Error(inv.status);
  L.inv = inv;
});

await step('obrigação a pagar pela factura e pela navegação; pagamento parcial; contabilização sem regra fica falhada', async () => {
  await admin.goto(`${BASE}/compras/facturas/${L.inv.id}`);
  await admin.getByTestId('id-payable').click();
  await admin.waitForURL(/\/compras\/obrigacoes\/[0-9a-f-]{36}$/);
  L.payUrl = admin.url();
  await admin.getByTestId('py-balance').filter({ hasText: '6 840,00' }).waitFor();
  await admin.getByTestId('py-accounting').getByText('Factura').first().waitFor();
  await admin.getByTestId('py-pay').click();
  await admin.getByTestId('py-amount').fill('7000');
  await admin.getByTestId('py-reference').fill(`TRF-${S}`);
  if (!(await admin.getByTestId('py-bank').inputValue())) await admin.getByTestId('py-bank').selectOption({ index: 1 });
  await admin.getByTestId('py-pay-ok').click();
  await admin.getByRole('dialog').getByText(/O saldo em dívida é 6840.00/).first().waitFor();
  await admin.getByTestId('py-amount').fill('4000');
  await admin.getByTestId('py-pay-ok').click();
  await toastOn(admin)(/Pagamento registado/);
  await admin.getByTestId('py-status').filter({ hasText: 'Paga em parte' }).waitFor();
  await admin.getByTestId('py-balance').filter({ hasText: '2 840,00' }).waitFor();
  await admin.getByTestId('py-payments').getByText(`TRF-${S}`).waitFor();
  await admin.getByTestId('py-accounting').getByText('Pagamento').first().waitFor();
  await admin.screenshot({ path: `${OUT}/02-obrigacao.png`, fullPage: true });
  await admin.getByRole('link', { name: 'Obrigações a pagar' }).first().click();
  await admin.waitForURL(/\/compras\/obrigacoes$/);
  // A lista é por vencimento: com muitos registos, procura-se a factura em vez de contar com a primeira página.
  await admin.getByRole('searchbox').first().fill(`FT ${S}/10`);
  await admin.getByRole('row').filter({ hasText: `FT ${S}/10` }).getByText('Paga em parte').waitFor();
  // O leitor vê a obrigação mas não paga.
  await appr.goto(L.payUrl);
  await appr.getByTestId('py-balance').filter({ hasText: '2 840,00' }).waitFor();
  if (await appr.getByTestId('py-pay').count()) throw new Error('leitor vê Registar pagamento');
});

await step('o realizado entra na verba e a ordem facturada sai do comprometido', async () => {
  await admin.goto(`${BASE}/compras/orcamento`);
  const row = admin.getByRole('row').filter({ hasText: `CC${S}` });
  await row.getByText('6 000,00').first().waitFor();
  await admin.getByTestId(`bg-available-CC${S}`).filter({ hasText: '5 000,00' }).waitFor();
});

await step('telemóvel (390 px): obrigação sem deslocamento horizontal', async () => {
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await m.newPage();
  await mp.context().addCookies(await admin.context().cookies());
  await mp.goto(BASE);
  await mp.evaluate((t) => localStorage.setItem('sg.tenantId', t), L.tenantId);
  await mp.goto(L.payUrl);
  await mp.getByTestId('py-state').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await mp.screenshot({ path: `${OUT}/03-mobile.png`, fullPage: true });
  await m.close();
  if (over > 1) throw new Error(`overflow horizontal de ${over}px`);
});

await finish();
