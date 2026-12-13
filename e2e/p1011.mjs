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
const addMonths = (date, months) => {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};
const today = new Date().toISOString().slice(0, 10);
const monthStart = (n) => addMonths(`${today.slice(0, 7)}-01`, n);

await step('preparar: imposto, séries FT, serviço e cliente; aprovador com sales.recurring.approve (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/sales`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `rec11_${S}`, name: `recorrência ${S}`,
    permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm', 'sales.recurring.read', 'sales.recurring.approve'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `R${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${Number(today.slice(0, 4)) - 1}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.tax = t;
  L.series = {};
  for (const y of [...new Set([Number(monthStart(-1).slice(0, 4)), Number(today.slice(0, 4))])]) {
    const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: 'INVOICE', fiscalCode: 'FT', code: `R${y % 100}${S}`, fiscalYear: y, prefix: `FT R${S}-${y}/` });
    L.series[y] = await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  }
  const un = await api('POST', 'inventory/settings/uoms', { code: `R${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.sv = await api('POST', 'inventory/products', { sku: `MAN-${S}`, name: `Manutenção ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '500' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CR${S}`, name: `Cliente recorrente ${S}`, partnerType: 'ORGANIZATION', taxId: `3${S}0011`, countryCode: 'AO', addressLine: 'Rua 1', city: 'Luanda' },
  });
});

await step('novo contrato mensal pelo formulário e primeira versão com preço fixo; quem preparou não aprova', async () => {
  await admin.goto(`${BASE}/vendas/recorrentes`);
  await admin.getByTestId('rl-new').click();
  await admin.getByTestId('rf-reference').fill(`REC-${S}`);
  await admin.getByTestId('rf-description').fill(`Manutenção mensal ${S}`);
  if (await admin.getByTestId('rf-le').isEnabled()) await admin.getByTestId('rf-le').selectOption({ value: L.le.id });
  await admin.getByTestId('rf-customer').locator('input').fill(`CR${S}`);
  await admin.getByRole('option', { name: new RegExp(`CR${S}`) }).first().click();
  await admin.getByTestId('rf-start').fill(monthStart(-1));
  await admin.getByRole('button', { name: 'Criar contrato' }).click();
  await toast(/Contrato criado/);
  await admin.waitForURL(/\/vendas\/recorrentes\/[0-9a-f-]{36}$/);
  L.url = admin.url();
  await admin.getByTestId('rd-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('rd-new-version').click();
  if ((await admin.getByTestId('rd-v-from').inputValue()) !== monthStart(-1)) throw new Error('vigência não proposta no início');
  await admin.getByTestId('rd-v-product').locator('input').fill(`MAN-${S}`);
  await admin.getByRole('option', { name: new RegExp(`MAN-${S}`) }).first().click();
  await admin.getByTestId('rd-v-price').fill('1000');
  await admin.getByTestId(`rd-v-tax-R${S}`).check();
  await admin.getByTestId('rd-ok').click();
  await toast(/falta a aprovação/);
  await admin.getByTestId('rd-version-1').getByTestId('rd-v-status').filter({ hasText: 'Por aprovar' }).waitFor();
  if (await admin.getByTestId('rd-v-approve').count()) throw new Error('quem preparou pode aprovar');
  if (await admin.getByTestId('rd-activate').count()) throw new Error('activar sem versão aprovada');
});

await step('outra pessoa aprova; activar; dois períodos por gerar', async () => {
  await appr.goto(L.url);
  await appr.getByTestId('rd-v-approve').click();
  await appr.getByTestId('rd-ok').click();
  await toast2(/Versão aprovada/);
  await admin.goto(L.url);
  await admin.getByTestId('rd-activate').click();
  await toast(/Contrato activo/);
  await admin.getByTestId('rd-status').filter({ hasText: 'Activo' }).waitFor();
  await admin.getByTestId('rd-schedule').getByText(`${monthStart(-1)} a`).waitFor();
  const due = await admin.getByTestId('rd-schedule').getByText('por gerar').count();
  if (due !== 2) throw new Error(`períodos por gerar: ${due}`);
});

await step('gerar: dois rascunhos (nada emitido); repetir não duplica', async () => {
  await admin.getByTestId('rd-generate').click();
  await toast(/2 rascunho\(s\) de factura gerado\(s\). Nada foi emitido/);
  await admin.getByTestId('rd-periods').filter({ hasText: '2' }).waitFor();
  const links = admin.getByTestId('rd-run-invoice');
  if ((await links.count()) !== 2) throw new Error('não há dois rascunhos');
  if (await admin.getByTestId('rd-generate').count()) throw new Error('ainda há períodos por gerar');
  const runs = await admin.getByTestId('rd-runs').innerText();
  if ((runs.match(/por emitir/g) ?? []).length !== 2) throw new Error('algum rascunho foi emitido');
});

await step('o rascunho mostra o contrato e o preço fixo; a emissão é manual', async () => {
  await admin.getByTestId('rd-runs').getByText(`Rascunho de ${monthStart(-1)}`).click();
  await admin.waitForURL(/\/vendas\/facturas\//);
  await admin.getByTestId('id-recurring').getByText(`REC-${S}`).waitFor();
  await admin.getByTestId('id-status').filter({ hasText: 'Rascunho' }).waitFor();
  await admin.getByTestId('id-payable').filter({ hasText: '1 100,00' }).waitFor();
  await admin.getByTestId('id-issue').click();
  await admin.getByRole('dialog').getByText('Preços e impostos são recalculados').waitFor();
  // A lista de séries só aparece quando há escolha: espera-a até 3 s em vez de um tempo fixo.
  await admin.getByTestId('id-series').waitFor({ timeout: 3000 }).catch(() => {});
  if (await admin.getByTestId('id-series').count())
    await admin.getByTestId('id-series').selectOption({ value: L.series[Number(monthStart(-1).slice(0, 4))].id });
  await admin.getByTestId('id-ok').click();
  await toast(/emitida/);
  await admin.getByTestId('id-status').filter({ hasText: 'Emitida' }).waitFor();
});

await step('suspender com motivo', async () => {
  await admin.goto(L.url);
  await admin.getByTestId('rd-suspend').click();
  await admin.getByTestId('rd-reason').fill('Pedido do cliente');
  await admin.getByTestId('rd-ok').click();
  await toast(/Contrato suspenso/);
  await admin.getByTestId('rd-status').filter({ hasText: 'Suspenso' }).waitFor();
  await admin.getByTestId('rd-runs').getByText('emitida').first().waitFor();
});

await step('telemóvel: contrato sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  await mp.goto(L.url);
  await mp.getByTestId('rd-runs').waitFor();
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
