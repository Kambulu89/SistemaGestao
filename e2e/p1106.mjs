import { apiOn, BASE, confirmOn, day, devices, login, start, toastOn } from './lib.mjs';

// Prompt 11.6 — conciliação bancária: automática explicável, regras, 1:N sem diferença, recebimento pendente
// executado ao conciliar (por outra pessoa), desfazer com motivo, telemóvel.
const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const toast2 = toastOn(appr);
const confirm2 = confirmOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));

/** Movimento manual registado pelo administrador e confirmado pela outra pessoa (API). */
const movement = async (direction, amount, valueDate, reference) => {
  const m = await api('POST', 'finance/transactions', {
    requestKey: `e2e-conc-${S}-${reference}`,
    accountId: L.account.id,
    direction,
    amount,
    valueDate,
    categoryId: L.cat.id,
    description: `Movimento ${reference}`,
    reference,
  });
  return api2('POST', `finance/transactions/${m.id}/confirm`, { expectedVersion: m.version });
};
const row = (testId) => appr.getByTestId(testId);

await step('preparar: conta com saldo, movimentos confirmados, factura com recebimento pendente e extracto (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'finance'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `conc16_${S}`,
    name: `concilia ${S}`,
    permissionCodes: [
      'sales.fiscal.confirm',
      'finance.reconciliation.manage',
      'finance.payments.confirm',
      'finance.payments.read',
      'finance.treasury.confirm',
    ],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `C${S}`, legalName: `Entidade conciliação ${S}, Lda.`, taxId: `5${S}61`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade conciliação ${S}`, bankName: `Banco ${S}`, accountNumber: `77${S}0061`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', {
    legalEntityId: L.le.id, kind: 'BANK', code: `C${S}`, name: `Banco conciliação ${S}`, bankAccountId: bank.id,
    openingBalance: '10000', openingDate: day(-40),
  });
  const opening = (await api('GET', `finance/transactions?accountId=${L.account.id}`))[0];
  await api2('POST', `finance/transactions/${opening.id}/confirm`, { expectedVersion: opening.version });
  L.cat = await api('POST', 'finance/categories', { code: `C${S}`, name: `Conciliação ${S}`, direction: 'BOTH' });
  L.m1 = await movement('IN', '500.50', day(-20), `TRF1-${S}`);
  L.m2 = await movement('OUT', '50', day(-18), `MAN-${S}`);
  L.m7 = await movement('IN', '1000', day(-3), `TRF7-${S}`);
  // Factura de 2 200 e recebimento pendente registado pelo administrador.
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `C${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} C${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `C${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  const sv = await api('POST', 'inventory/products', { sku: `SVC-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  const c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CC${S}`, name: `Cliente conciliação ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}62`, countryCode: 'AO' },
  });
  const i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: c.id, invoiceDate: today,
    lines: [{ productId: sv.id, quantity: '2', taxCodeIds: [t.id] }],
  });
  L.inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
  const title = (await api('GET', `finance/titles?kind=RECEIVABLE&legalEntityId=${L.le.id}`)).find((x) => x.originId === L.inv.id);
  L.receipt = await api('POST', 'finance/payments', {
    requestKey: `e2e-conc-rc-${S}`, accountId: L.account.id, direction: 'IN', method: 'TRANSFER', reference: `RC-${S}`,
    valueDate: day(-5), amount: '2200', allocations: [{ titleId: title.id, amount: '2200' }],
  });
  // Extracto: 10 000 + 500,50 − 50 + 2 200 + 997 = 13 647,50.
  await api('POST', 'finance/statements', {
    requestKey: `e2e-conc-st-${S}`,
    accountId: L.account.id,
    fileName: 'extracto.csv',
    content: [
      '#formato;SG-EXTRACTO-1', '#moeda;AOA', `#de;${day(-25)}`, `#ate;${day(-1)}`, '#saldo_inicial;10000', '#saldo_final;13647.50',
      'data;descricao;referencia;contraparte;montante',
      `${day(-20)};Transferência recebida;B1-${S};Cliente X;500.50`,
      `${day(-18)};Comissão de manutenção;B2-${S};;-50`,
      `${day(-5)};Recebimento de factura;B6-${S};Cliente conciliação;2200`,
      `${day(-3)};TRF cliente;B7-${S};;997`,
    ].join('\n'),
  });
});

await step('área de trabalho: resumo banco × tesouraria e propostas explicadas; automática liga as duas únicas', async () => {
  await appr.goto(`${BASE}/financas/conciliacao`);
  await appr.getByRole('table', { name: 'Contas bancárias a conciliar' }).locator('tr', { hasText: `C${S}` }).getByTestId('rc-link').click();
  await appr.waitForURL(/\/financas\/conciliacao\/[0-9a-f-]{36}$/);
  await row('rw-bank-closing').filter({ hasText: '13 647,50' }).waitFor();
  await row(`rw-proposal-B1-${S}`).filter({ hasText: 'montante igual (500.50), mesma data' }).waitFor();
  await row(`rw-proposal-B2-${S}`).waitFor();
  if (await row(`rw-proposal-B7-${S}`).count()) throw new Error('997 proposto contra 1 000');
  await row('rw-auto').click();
  await confirm2('Conciliar');
  await toast2(/2 linhas conciliadas/);
  await row('rw-auto-result').filter({ hasText: '2 conciliadas' }).waitFor();
  await appr.getByRole('table', { name: 'Conciliações da conta' }).locator('tr', { hasText: 'Automática' }).nth(1).waitFor();
});

await step('regras e 1:N: a diferença de 3 aparece e bloqueia; com a comissão registada concilia sem diferença', async () => {
  await row('rw-rules-edit').click();
  await row('rw-window').fill('3');
  await row('rw-tolerance').fill('5');
  await row('rw-rules-ok').click();
  await toast2(/Regras guardadas/);
  await row('rw-rules').filter({ hasText: 'Janela de datas: 3 dias' }).waitFor();
  await appr.getByText(/Próximo:\s*diferença\s*3,00/).waitFor();
  await row(`rw-line-B7-${S}`).check();
  await row(`rw-tx-TRF7-${S}`).check();
  await row('rw-sel-diff').filter({ hasText: '3,00' }).waitFor();
  if (!(await row('rw-match').isDisabled())) throw new Error('concilia com diferença');
  L.fee = await movement('OUT', '3', day(-3), `COM-${S}`);
  await appr.reload();
  await row(`rw-line-B7-${S}`).check();
  await row(`rw-tx-TRF7-${S}`).check();
  await row(`rw-tx-COM-${S}`).check();
  await row('rw-sel-state').filter({ hasText: 'pode conciliar' }).waitFor();
  await row('rw-note').fill('Comissão do banco');
  await row('rw-match').click();
  await toast2(/Conciliado/);
  await appr.getByRole('table', { name: 'Conciliações da conta' }).getByText('Manual: 1 linha = 2 movimentos.').waitFor();
});

await step('recebimento pendente: quem o registou não o escolhe; outra pessoa concilia e executa (factura paga)', async () => {
  await admin.goto(`${BASE}/financas/conciliacao/${L.account.id}`);
  const mine = admin.getByTestId(`rw-receipt-RC-${S}`);
  await mine.waitFor();
  if (!(await mine.isDisabled())) throw new Error('quem registou pode executar ao conciliar');
  await row(`rw-line-B6-${S}`).check();
  await row(`rw-receipt-RC-${S}`).check();
  await row('rw-sel-state').filter({ hasText: 'pode conciliar' }).waitFor();
  await row('rw-match').click();
  await confirm2('Conciliar e executar');
  await toast2(/Conciliado/);
  const p = await api2('GET', `finance/payments/${L.receipt.id}`);
  if (p.status !== 'CONFIRMED') throw new Error(`recebimento ${p.status}`);
  const inv = await api('GET', `sales/invoices/${L.inv.id}`);
  if (inv.collectionStatus !== 'PAID') throw new Error(`factura ${inv.collectionStatus}`);
  await row('rw-book-closing').filter({ hasText: '13 647,50' }).waitFor();
  await row('rw-unexplained').filter({ hasText: '0,00' }).waitFor();
  await row('rw-closing-diff').filter({ hasText: '0,00' }).waitFor();
  await appr.getByText('Nada por conciliar no extracto.').waitFor();
  await appr.screenshot({ path: `${OUT}/01-conciliacao.png`, fullPage: true });
});

await step('desfazer com motivo: a linha volta a estar por conciliar; o recebimento continua executado', async () => {
  const hist = appr.getByRole('table', { name: 'Conciliações da conta' });
  await hist.locator('tr', { hasText: '1 recebimento executado' }).getByTestId('rw-undo').click();
  await row('rw-undo-reason').fill('Rever a ligação');
  await row('rw-undo-ok').click();
  await toast2(/Conciliação desfeita/);
  await row(`rw-line-B6-${S}`).waitFor();
  await hist.getByText('Desfeita: Rever a ligação').waitFor();
  const p = await api2('GET', `finance/payments/${L.receipt.id}`);
  if (p.status !== 'CONFIRMED') throw new Error(`recebimento ${p.status}`);
});

await step('telemóvel: lista e área de trabalho sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'aprovacao@demo.invalid');
  for (const url of [`${BASE}/financas/conciliacao`, `${BASE}/financas/conciliacao/${L.account.id}`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
