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
const dialogOk = (page, name) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();

await step('preparar: entidade, conta com 20 000 confirmados, dois fornecedores com uma factura de 2 280 cada (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['procurement', 'inventory', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `lote14_${S}`, name: `aprova lotes ${S}`,
    permissionCodes: [
      'procurement.suppliers.approve', 'procurement.orders.approve', 'finance.treasury.confirm',
      'finance.batches.read', 'finance.batches.approve', 'finance.batches.execute', 'finance.payments.read', 'finance.titles.read',
    ],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `L${S}`, legalName: `Entidade lotes ${S}, Lda.`, taxId: `5${S}21`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  for (const [t, c] of [['PURCHASE_ORDER', 'OB'], ['PURCHASE_RECEIPT', 'RB'], ['PURCHASE_INVOICE', 'FB']])
    await api('POST', 'document-series', { legalEntityId: L.le.id, documentType: t, code: `${c}L${S}`, prefix: `${c}L${S}/` });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade lotes ${S}`, bankName: `Banco ${S}`, accountNumber: `88${S}0021`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', {
    legalEntityId: L.le.id, kind: 'BANK', code: `L${S}`, name: `Banco lotes ${S}`, bankAccountId: bank.id, openingBalance: '20000', openingDate: today,
  });
  const tx = (await api('GET', `finance/transactions?accountId=${L.account.id}`))[0];
  await api2('POST', `finance/transactions/${tx.id}/confirm`, { expectedVersion: tx.version });
  const un = await api('POST', 'inventory/settings/uoms', { code: `L${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const prod = await api('POST', 'inventory/products', { sku: `LT-${S}`, name: `Peça ${S}`, productType: 'STOCKABLE', baseUomId: un.id });
  const wh = await api('POST', 'inventory/warehouses', { code: `L${S}`, name: `Armazém lotes ${S}`, legalEntityId: L.le.id, warehouseType: 'MAIN' });
  L.inv = {};
  for (const k of ['A', 'B']) {
    let s = await api('POST', 'procurement/suppliers', {
      supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
      partner: { code: `F${k}${S}`, name: `Fornecedor ${k} ${S}`, partnerType: 'ORGANIZATION', taxId: `5${S}${k === 'A' ? '31' : '41'}`, countryCode: 'AO' },
    });
    s = await api('POST', `procurement/suppliers/${s.id}/submit`, { expectedVersion: s.version, items: [] });
    const sup = await api2('POST', `procurement/suppliers/${s.id}/approve`, { expectedVersion: s.version });
    let o = await api('POST', 'procurement/orders', {
      legalEntityId: L.le.id, supplierId: sup.id, warehouseId: wh.id,
      lines: [{ productId: prod.id, quantity: '2', unitPrice: '1000', taxRate: '14' }],
    });
    o = await api('POST', `procurement/orders/${o.id}/submit`, { expectedVersion: o.version });
    for (let n = 0; o.approvalStatus !== 'APPROVED' && n < 5; n++)
      o = await api2('POST', `procurement/orders/${o.id}/approve`, { expectedVersion: o.version });
    o = await api('POST', `procurement/orders/${o.id}/issue`, { expectedVersion: o.version });
    const r = await api('POST', 'procurement/receipts', { orderId: o.id, lines: [{ orderLineId: o.lines[0].id, quantity: '2' }] });
    await api('POST', `procurement/receipts/${r.id}/confirm`, { expectedVersion: r.version });
    let inv = await api('POST', 'procurement/invoices', {
      orderId: o.id, invoiceNumber: `FT ${k}${S}/1`, invoiceDate: today, declaredTotal: '2280',
      lines: [{ orderLineId: o.lines[0].id, quantity: '2', unitPrice: '1000', taxRate: '14' }],
    });
    inv = await api('POST', `procurement/invoices/${inv.id}/validate`, { expectedVersion: inv.version });
    if (inv.status !== 'VALIDATED') throw new Error(inv.status);
    L.inv[k] = inv;
  }
});

await step('novo lote no ecrã: junta a factura A (tudo) e parte da B; um pagamento por fornecedor; submete', async () => {
  await admin.goto(`${BASE}/financas/lotes/novo`);
  await admin.getByTestId('bf-le').selectOption(L.le.id);
  await admin.getByTestId('bf-account').selectOption(L.account.id);
  await admin.getByTestId('bf-reference').fill(`ORD-${S}`);
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toast(/Rascunho criado/);
  await admin.waitForURL(/\/financas\/lotes\/[0-9a-f-]{36}$/);
  L.batchId = admin.url().split('/').pop();
  await admin.getByTestId('fbd-status').filter({ hasText: 'Rascunho' }).waitFor();
  const refA = L.inv.A.number ?? L.inv.A.documentNumber;
  const fa = admin.getByTestId(/^fbd-amount-/).nth(0);
  await fa.waitFor();
  const ids = await admin.getByTestId(/^fbd-amount-/).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  L.refs = ids.map((x) => x.replace('fbd-amount-', '')).filter((x) => x.includes(S));
  if (L.refs.length !== 2) throw new Error(`candidatos ${ids.join(', ')} (${refA})`);
  await admin.getByTestId(`fbd-amount-${L.refs[0]}`).fill('2280');
  await admin.getByTestId(`fbd-amount-${L.refs[1]}`).fill('1000');
  await admin.getByTestId('fbd-add').click();
  await toast(/Títulos juntos ao lote/);
  await admin.getByTestId('fbd-total').filter({ hasText: '3 280,00' }).waitFor();
  await admin.getByTestId('fbd-payments').getByText(`Fornecedor A ${S}`).waitFor();
  await admin.getByTestId('fbd-payments').getByText(`Fornecedor B ${S}`).waitFor();
  await admin.getByTestId('fbd-submit').click();
  await dialogOk(admin, 'Submeter');
  await toast(/Submetido para aprovação/);
  await admin.getByTestId('fbd-status').filter({ hasText: 'Submetido' }).waitFor();
  for (const id of ['fbd-approve', 'fbd-execute', 'fbd-add'])
    if (await admin.getByTestId(id).count()) throw new Error(`quem preparou vê ${id}`);
  await admin.screenshot({ path: `${OUT}/01-lote-submetido.png`, fullPage: true });
});

await step('sem duplicar: noutro lote o título vem marcado e a API recusa juntá-lo', async () => {
  const b2 = await api('POST', 'finance/batches', {
    requestKey: `e2e-lote-${S}`, accountId: L.account.id, method: 'TRANSFER', valueDate: today, reference: `ORD2-${S}`,
  });
  await admin.goto(`${BASE}/financas/lotes/${b2.id}`);
  await admin.getByText(`Já está no lote ORD-${S}.`).first().waitFor();
  if (await admin.getByTestId(`fbd-amount-${L.refs[0]}`).isEnabled()) throw new Error('título de outro lote editável');
  const cand = await api('GET', `finance/batches/${b2.id}/candidates`);
  const t = cand.find((c) => c.originRef === L.refs[0]);
  const r = await admin.evaluate(async ([id, version, titleId]) => {
    const tenant = localStorage.getItem('sg.tenantId');
    const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) ?? [])[1] ?? '');
    const res = await fetch(`/api/v1/finance/batches/${id}/instructions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant-id': tenant, 'x-xsrf-token': xsrf },
      body: JSON.stringify({ expectedVersion: version, instructions: [{ titleId, amount: '1' }] }),
    });
    return { status: res.status, body: await res.json() };
  }, [b2.id, b2.version, t.id]);
  if (r.status !== 409 || r.body.error.code !== 'TITLE_IN_BATCH') throw new Error(JSON.stringify(r));
  await admin.getByTestId('fbd-cancel').click();
  await admin.getByTestId('fbd-reason').fill('Lote duplicado por engano');
  await admin.getByTestId('fbd-ok').click();
  await toast(/Cancelado/);
  await admin.getByTestId('fbd-status').filter({ hasText: 'Cancelado' }).waitFor();
});

await step('outra pessoa aprova: aprovado ainda não paga', async () => {
  await appr.goto(`${BASE}/financas/lotes/${L.batchId}`);
  await appr.getByTestId('fbd-approve').click();
  await dialogOk(appr, 'Aprovar');
  await toast2(/Aprovado: falta a execução/);
  await appr.getByTestId('fbd-status').filter({ hasText: 'Aprovado (por executar)' }).waitFor();
  const acc = await api('GET', `finance/accounts/${L.account.id}`);
  if (acc.balance !== '20000.00') throw new Error(`saldo ${acc.balance}`);
});

await step('execução: um pagamento por fornecedor, títulos liquidados nas compras, conta movimentada uma vez por pagamento', async () => {
  await appr.getByTestId('fbd-execute').click();
  await dialogOk(appr, 'Executar');
  await toast2(/Executado: 2 pagos/);
  await appr.getByTestId('fbd-status').filter({ hasText: 'Executado' }).waitFor();
  await appr.getByTestId('fbd-result').filter({ hasText: '2 títulos pagos' }).waitFor();
  for (const ref of L.refs) await appr.getByTestId(`fbd-line-${ref}`).filter({ hasText: 'Paga' }).waitFor();
  const acc = await api('GET', `finance/accounts/${L.account.id}`);
  if (acc.balance !== '16720.00') throw new Error(`saldo ${acc.balance}`);
  const b = await api('GET', `finance/batches/${L.batchId}`);
  const pays = [...new Set(b.instructions.map((i) => i.paymentId))];
  if (pays.length !== 2) throw new Error(`pagamentos ${pays.length}`);
  const titles = await api('GET', `finance/titles?legalEntityId=${L.le.id}&kind=PAYABLE&limit=50`);
  const open = Object.fromEntries(titles.map((t) => [t.originRef, t.open]));
  if (open[L.refs[1]] !== '1280.00') throw new Error(`em aberto ${JSON.stringify(open)}`);
  if (L.refs[0] in open && open[L.refs[0]] !== '0.00') throw new Error(`em aberto ${JSON.stringify(open)}`);
  await appr.getByRole('link', { name: 'Ver o pagamento' }).first().click();
  await appr.waitForURL(/\/financas\/pagamentos\/[0-9a-f-]{36}$/);
  await appr.getByTestId('fpd-status').filter({ hasText: 'Executado' }).waitFor();
  await appr.getByTestId('fpd-settled').first().waitFor();
  await admin.goto(`${BASE}/financas/lotes/${L.batchId}`);
  await admin.getByText('Lote executado').first().waitFor();
  await admin.screenshot({ path: `${OUT}/02-lote-executado.png`, fullPage: true });
});

await step('telemóvel: lista e lote sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/lotes`, `${BASE}/financas/lotes/${L.batchId}`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
