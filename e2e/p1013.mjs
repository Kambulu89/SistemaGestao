import { readFileSync } from 'node:fs';
import { apiOn, BASE, devices, login, start } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const appr = await newPage();
const api = apiOn(admin);
const api2 = apiOn(appr);
const L = {};
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));

async function download(page, click) {
  const [d] = await Promise.all([page.waitForEvent('download'), click()]);
  const buf = readFileSync(await d.path());
  return { name: d.suggestedFilename(), buf };
}

await step('preparar: entidade, imposto confirmado, séries em simulação, serviço e cliente (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/sales`, { enabled: true, reason: 'E2E do Prompt 10' });
  // Ambiente de desenvolvimento: cada execução cria uma entidade de teste.
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 10' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `rep13_${S}`, name: `relatórios ${S}`,
    permissionCodes: ['sales.fiscal.confirm', 'sales.receipts.read', 'sales.receipts.confirm', 'sales.notes.issue'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `R${S}`, legalName: `Entidade relatórios ${S}, Lda.`, taxId: `51${S}013`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `R${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.tax = t;
  for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC'], ['CREDIT_NOTE', 'NC']]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} R${S}/` });
    await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `R${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.sv = await api('POST', 'inventory/products', { sku: `SVR-${S}`, name: `Consultoria ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CR${S}`, name: `Cliente relatórios ${S}`, partnerType: 'ORGANIZATION', taxId: `3${S}0013`, countryCode: 'AO', addressLine: 'Rua 1', city: 'Luanda' },
  });
  const i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: L.sv.id, quantity: '2', taxCodeIds: [L.tax.id] }],
  });
  L.draft = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: L.sv.id, quantity: '1', taxCodeIds: [L.tax.id] }],
  });
  L.inv = await api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version });
});

await step('factura emitida: descarregar o PDF (número, NIF, aviso de simulação); rascunho sem botão', async () => {
  await admin.goto(`${BASE}/vendas/facturas/${L.inv.id}`);
  await admin.getByTestId('id-status').filter({ hasText: 'Emitida' }).waitFor();
  const { name, buf } = await download(admin, () => admin.getByTestId('id-pdf').click());
  const s = buf.toString('latin1');
  if (!s.startsWith('%PDF-1.4')) throw new Error('não é PDF');
  if (name !== `${L.inv.number.replace(/[^A-Za-z0-9_-]+/g, '_')}.pdf`) throw new Error(name);
  for (const x of [L.inv.number, `NIF 51${S}013`, `NIF 3${S}0013`, 'SIMULA', '2 200,00'])
    if (!s.includes(x)) throw new Error(`falta ${x}`);
  await admin.goto(`${BASE}/vendas/facturas/${L.draft.id}`);
  await admin.getByTestId('id-status').filter({ hasText: 'Rascunho' }).waitFor();
  if (await admin.getByTestId('id-pdf').count()) throw new Error('rascunho com PDF');
});

await step('nota de crédito emitida por outra pessoa e recibo confirmado: PDF de cada um', async () => {
  const n = await api('POST', 'sales/notes', {
    kind: 'CREDIT', invoiceId: L.inv.id, reasonCode: 'DAMAGE', reason: 'Serviço incompleto', noteDate: today,
    lines: [{ invoiceLineId: L.inv.lines[0].id, mode: 'QUANTITY', quantity: '1' }],
  });
  L.note = await api2('POST', `sales/notes/${n.id}/issue`, { expectedVersion: n.version });
  await admin.goto(`${BASE}/vendas/notas/${L.note.id}`);
  let d = await download(admin, () => admin.getByTestId('nd-pdf').click());
  let s = d.buf.toString('latin1');
  for (const x of [L.note.number, `factura ${L.inv.number}`, 'Nota de cr'])
    if (!s.includes(x)) throw new Error(`nota: falta ${x}`);
  const r = await api('POST', 'sales/receipts', {
    requestKey: `e2e-rep-${S}`, legalEntityId: L.le.id, customerId: L.c.id, purpose: 'RECEIPT', amount: '1100',
    receivedDate: today, method: 'CASH', allocations: [{ invoiceId: L.inv.id, amount: '1100' }],
  });
  L.rc = await api2('POST', `sales/receipts/${r.id}/confirm`, { expectedVersion: r.version });
  await admin.goto(`${BASE}/vendas/recebimentos/${L.rc.id}`);
  d = await download(admin, () => admin.getByTestId('rcd-pdf').click());
  s = d.buf.toString('latin1');
  for (const x of [L.rc.number, `factura ${L.inv.number}`, '1 100,00'])
    if (!s.includes(x)) throw new Error(`recibo: falta ${x}`);
});

await step('relatórios: impostos da entidade (facturas menos notas) e exportação CSV/Excel', async () => {
  await admin.goto(`${BASE}/vendas/relatorios`);
  await admin.getByText('Modo de simulação').first().waitFor();
  await admin.getByTestId('sr-kind').selectOption('vat');
  await admin.getByTestId('sr-le').selectOption(L.le.id);
  await admin.getByRole('button', { name: 'Gerar' }).click();
  const row = admin.getByTestId('sr-table').locator('tr', { hasText: `R${S}` });
  await row.getByText('1 000,00').waitFor();
  await row.getByText('100,00').waitFor();
  await admin.getByTestId('sr-total').filter({ hasText: 'AOA — Base 1 000,00 · Imposto 100,00' }).waitFor();
  const csv = await download(admin, () => admin.getByTestId('sr-csv').click());
  if (!/^vendas-vat-.*\.csv$/.test(csv.name)) throw new Error(csv.name);
  const text = csv.buf.toString('utf8');
  if (!text.includes(`R${S};R${S};Imposto;10,0000;;2;1000,00;100,00;AOA`)) throw new Error(text);
  const xl = await download(admin, () => admin.getByTestId('sr-xlsx').click());
  if (xl.buf.subarray(0, 2).toString('latin1') !== 'PK' || !xl.name.endsWith('.xlsx')) throw new Error('xlsx');
  // Vendas e dívidas da entidade.
  await admin.getByTestId('sr-kind').selectOption('sales');
  await admin.getByRole('button', { name: 'Gerar' }).click();
  await admin.getByTestId('sr-table').locator('tr', { hasText: L.inv.number }).getByText('2 200,00').first().waitFor();
  await admin.getByTestId('sr-kind').selectOption('debts');
  await admin.getByRole('button', { name: 'Gerar' }).click();
  await admin.getByTestId('sr-table').getByText('Sem documentos no período.').waitFor();
  const ev = await api('GET', 'audit-events?action=sales.report.exported&limit=5');
  if (ev.length < 2) throw new Error('exportações não auditadas');
});

await step('telemóvel: relatório sem deslocamento horizontal da página', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(`${BASE}/vendas/relatorios`);
  await mp.getByTestId('sr-kind').selectOption('sales');
  await mp.getByTestId('sr-le').selectOption(L.le.id);
  await mp.getByRole('button', { name: 'Gerar' }).click();
  await mp.getByTestId('sr-table').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
