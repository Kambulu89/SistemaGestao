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
const pick = async (p, loc, text) => {
  await loc.locator('input').fill(text);
  await p.getByRole('option', { name: new RegExp(text) }).first().click();
};
const confirmAs = async (url, kind) => {
  await appr.goto(url);
  await appr.getByTestId('rcd-confirm').click();
  await appr.getByRole('dialog').getByText('entraram efectivamente').waitFor();
  // A lista de séries só aparece quando há escolha: espera-a até 3 s em vez de um tempo fixo.
  await appr.getByTestId('rcd-series').waitFor({ timeout: 3000 }).catch(() => {});
  if (await appr.getByTestId('rcd-series').count()) await appr.getByTestId('rcd-series').selectOption({ value: L.series[kind].id });
  await appr.getByTestId('rcd-ok').click();
  await toast2(/confirmado/i);
  await appr.getByTestId('rcd-status').filter({ hasText: 'Confirmado' }).waitFor();
};

await step('preparar: imposto confirmado, séries FT/RC/FR em simulação, cliente e duas facturas emitidas (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/sales`, { enabled: true, reason: 'E2E do Prompt 10' });
  const opts = await api('GET', 'sales/receipts/options');
  L.le = opts.bankAccounts.length ? opts.legalEntities.find((e) => opts.bankAccounts.some((b) => b.legalEntityId === e.id)) : opts.legalEntities[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `tes7_${S}`, name: `tesouraria ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'sales.receipts.read', 'sales.receipts.confirm'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `R${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.series = {};
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC'], ['INVOICE_RECEIPT', 'FR']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: `${c}${S}`, fiscalYear: year, prefix: `${c} ${S}/` });
    L.series[kind] = await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `R${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.s = await api('POST', 'inventory/products', { sku: `RSV-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CR${S}`, name: `Cliente recibo ${S}`, partnerType: 'ORGANIZATION', taxId: `8${S}0007`, countryCode: 'AO', addressLine: 'Rua do Recibo 1', city: 'Luanda' },
  });
  const invoice = async (qty, kind = 'INVOICE') => {
    let i = await api('POST', 'sales/invoices', {
      legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today, documentKind: kind,
      lines: [{ productId: L.s.id, quantity: qty, taxCodeIds: [t.id] }],
    });
    if (kind === 'INVOICE') i = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version, seriesId: L.series.INVOICE.id });
    return i;
  };
  L.a = await invoice('1'); // 1 100,00
  L.b = await invoice('2'); // 2 200,00
  L.d = await invoice('1'); // 1 100,00 (para o adiantamento)
});

await step('registar recebimento de 3 000: A toda, B 1 500, resto 400 como adiantamento; pendente', async () => {
  await admin.goto(`${BASE}/vendas/recebimentos`);
  await admin.getByTestId('rc-new').click();
  await admin.waitForURL(/\/vendas\/recebimentos\/novo/);
  if (await admin.getByTestId('rf-le').isEnabled()) await admin.getByTestId('rf-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('rf-customer'), `CR${S}`);
  await admin.getByTestId(`rf-alloc-${L.a.number}`).waitFor();
  await admin.getByTestId('rf-amount').fill('3000');
  const banks = await admin.getByTestId('rf-bank').locator('option').count();
  if (banks > 1) {
    await admin.getByTestId('rf-bank').selectOption({ index: 1 });
  } else {
    await admin.getByTestId('rf-method').selectOption('CASH');
  }
  await admin.getByTestId('rf-ref').fill(`TRF-${S}`);
  await admin.getByTestId(`rf-alloc-${L.a.number}`).fill('1100');
  await admin.getByTestId(`rf-alloc-${L.b.number}`).fill('1500');
  await admin.getByTestId('rf-advance').filter({ hasText: '400,00' }).waitFor();
  await admin.getByRole('button', { name: 'Registar', exact: true }).click();
  await toast(/falta a confirmação/);
  await admin.waitForURL(/\/vendas\/recebimentos\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('rcd-status').filter({ hasText: 'Por confirmar' }).waitFor();
  if (await admin.getByTestId('rcd-confirm').count()) throw new Error('quem registou não pode confirmar');
  // Antes da confirmação a factura não está paga.
  const a = await api('GET', `sales/invoices/${L.a.id}`);
  if (a.collectionStatus !== 'UNPAID' || a.paidTotal !== '0.00') throw new Error(`factura A já abatida: ${a.collectionStatus} ${a.paidTotal}`);
});

await step('tesouraria (outra pessoa) confirma: recibo numerado, A paga, B paga em parte, adiantamento 400', async () => {
  await confirmAs(L.url, 'RECEIPT');
  await appr.getByRole('heading', { name: new RegExp(`RC ${S}/\\d+`) }).waitFor();
  await appr.getByTestId('rcd-advance-balance').filter({ hasText: 'disponível 400,00' }).waitFor();
  await admin.goto(`${BASE}/vendas/facturas/${L.a.id}`);
  await admin.getByTestId('id-collection').filter({ hasText: 'Paga' }).waitFor();
  await admin.getByTestId('id-payments').getByText(new RegExp(`RC ${S}/`)).waitFor();
  await admin.goto(`${BASE}/vendas/facturas/${L.b.id}`);
  await admin.getByTestId('id-collection').filter({ hasText: 'Paga em parte' }).waitFor();
  await admin.getByText('Pago: 1 500,00').waitFor();
});

await step('usar o adiantamento na factura D: 400 de 1 100; não se usa duas vezes', async () => {
  await admin.goto(L.url);
  await admin.getByTestId('rcd-advance').click();
  await admin.getByTestId('rcd-a-invoice').locator('option').nth(1).waitFor({ state: 'attached' });
  await admin.getByTestId('rcd-a-invoice').selectOption({ value: L.d.id });
  await admin.getByTestId('rcd-a-amount').fill('400');
  await admin.getByTestId('rcd-ok').click();
  await toast(/Adiantamento/);
  await admin.getByTestId('rcd-advance-balance').filter({ hasText: 'disponível 0,00' }).waitFor();
  await admin.getByTestId('rcd-allocations').getByText('Adiantamento usado em').waitFor();
  if (await admin.getByTestId('rcd-advance').count()) throw new Error('adiantamento esgotado ainda disponível');
  const d = await api('GET', `sales/invoices/${L.d.id}`);
  if (d.paidTotal !== '400.00' || d.collectionStatus !== 'PARTIAL') throw new Error(`D: ${d.paidTotal} ${d.collectionStatus}`);
});

await step('factura-recibo: rascunho sem botão Emitir; recebimento registado; emitida só na confirmação', async () => {
  await admin.goto(`${BASE}/vendas/facturas/nova`);
  await admin.getByTestId('if-kind').selectOption('INVOICE_RECEIPT');
  if (await admin.getByTestId('if-le').isEnabled()) await admin.getByTestId('if-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('if-customer'), `CR${S}`);
  await pick(admin, admin.getByTestId('if-product').first(), `RSV-${S}`);
  await admin.getByTestId('if-qty').fill('1');
  await admin.getByTestId(`if-tax-R${S}`).check();
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await admin.waitForURL(/\/vendas\/facturas\/[0-9a-f-]{36}$/);
  L.fr = admin.url().split('/').pop();
  await admin.getByTestId('id-kind').filter({ hasText: 'Factura-recibo' }).waitFor();
  if (await admin.getByTestId('id-issue').count()) throw new Error('factura-recibo com Emitir');
  await admin.getByTestId('id-register-payment').click();
  await admin.waitForURL(/purpose=INVOICE_RECEIPT/);
  if (await admin.getByTestId('rf-le').isEnabled()) await admin.getByTestId('rf-le').selectOption({ value: L.le.id });
  await pick(admin, admin.getByTestId('rf-customer'), `CR${S}`);
  await admin.getByTestId('rf-fr').locator('option').nth(1).waitFor({ state: 'attached' });
  await admin.getByTestId('rf-fr').selectOption({ value: L.fr });
  if ((await admin.getByTestId('rf-amount').inputValue()) !== '1100.00') throw new Error('valor da FR não preenchido');
  await admin.getByTestId('rf-method').selectOption('CASH');
  await admin.getByRole('button', { name: 'Registar', exact: true }).click();
  await toast(/falta a confirmação/);
  await admin.waitForURL(/\/vendas\/recebimentos\/[0-9a-f-]{36}$/);
  const url = admin.url();
  const draft = await api('GET', `sales/invoices/${L.fr}`);
  if (draft.status !== 'DRAFT') throw new Error('FR emitida antes da confirmação');
  await confirmAs(url, 'INVOICE_RECEIPT');
  await admin.goto(`${BASE}/vendas/facturas/${L.fr}`);
  await admin.getByRole('heading', { name: new RegExp(`FR ${S}/\\d+`) }).waitFor();
  await admin.getByTestId('id-collection').filter({ hasText: 'Paga' }).waitFor();
  await admin.getByTestId('id-payments').waitFor();
});

await step('recusa com motivo: recebimento pendente recusado não afecta nada', async () => {
  const r = await api('POST', 'sales/receipts', {
    requestKey: `e2e-rej-${S}`, legalEntityId: L.le.id, customerId: L.c.id, purpose: 'RECEIPT', amount: '100',
    receivedDate: today, method: 'CASH', allocations: [{ invoiceId: L.b.id, amount: '100' }],
  });
  await appr.goto(`${BASE}/vendas/recebimentos/${r.id}`);
  await appr.getByTestId('rcd-reject').click();
  await appr.getByTestId('rcd-reason').fill('Não entrou no banco');
  await appr.getByTestId('rcd-ok').click();
  await toast2(/recusado/i);
  await appr.getByTestId('rcd-status').filter({ hasText: 'Recusado' }).waitFor();
  const b = await api('GET', `sales/invoices/${L.b.id}`);
  if (b.paidTotal !== '1500.00') throw new Error(`B alterada: ${b.paidTotal}`);
});

await step('telemóvel: recebimento sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.url);
  await m.getByTestId('rcd-allocations').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
