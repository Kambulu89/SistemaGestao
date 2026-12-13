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
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const entity = () => admin.getByTestId(`fi-entity-${L.le.code}`);
const invoice = async () => {
  let i = await api('POST', 'sales/invoices', {
    legalEntityId: L.le.id, customerId: L.c.id, invoiceDate: today,
    lines: [{ productId: L.s.id, quantity: '1', taxCodeIds: [L.tax.id] }],
  });
  return api('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version, seriesId: L.series.id });
};

await step('preparar: imposto, série FT em simulação, cliente; integração reposta (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/sales`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.le = (await api('GET', 'organization/legal-entities'))[0];
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', { code: `fi9_${S}`, name: `fiscal ${S}`, permissionCodes: ['sales.fiscal.read', 'sales.fiscal.confirm'] });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  let t = await api('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `E${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' });
  t = await api('POST', `sales/fiscal/tax-codes/${t.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste E2E ${S}` });
  await api2('POST', `sales/fiscal/tax-rates/${t.rates[0].id}/confirm`, { expectedVersion: t.rates[0].version });
  L.tax = t;
  const x = await api('POST', 'sales/fiscal/series', { legalEntityId: L.le.id, documentKind: 'INVOICE', fiscalCode: 'FT', code: `E${S}`, fiscalYear: year, prefix: `FT E${S}/` });
  L.series = await api('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version });
  const un = await api('POST', 'inventory/settings/uoms', { code: `E${S}`, name: `Unidade ${S}`, category: 'UNIT' });
  L.s = await api('POST', 'inventory/products', { sku: `SVE-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '500' });
  L.c = await api('POST', 'sales/customers', {
    currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `CE${S}`, name: `Cliente fiscal ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}0009`, countryCode: 'AO', addressLine: 'Rua Fiscal 1', city: 'Luanda' },
  });
  let st = (await api('GET', 'sales/fiscal/integration')).entities.find((e) => e.legalEntity.id === L.le.id);
  if (st.contingency)
    await api('POST', `sales/fiscal/integration/${L.le.id}/contingency`, { active: false, reason: 'Repor E2E', expectedVersion: st.version });
  st = (await api('GET', 'sales/fiscal/integration')).entities.find((e) => e.legalEntity.id === L.le.id);
  await api('PUT', `sales/fiscal/integration/${L.le.id}`, { provider: 'LOCAL_SIMULATOR', simulatorScenario: 'ACCEPT', maxAttempts: 5, expectedVersion: st.version });
  await api('POST', 'sales/fiscal/submissions/process', {});
});

await step('página de integração: aviso de simulação, adaptador oficial indisponível; cenário "indisponível" com 2 tentativas', async () => {
  await admin.goto(`${BASE}/vendas/fiscal/integracao`);
  await admin.getByTestId('fi-simulation').getByText('nada é enviado').waitFor();
  const off = entity().getByTestId('fi-provider').locator('option[value="AGT_OFFICIAL"]');
  if (!(await off.isDisabled())) throw new Error('adaptador oficial seleccionável');
  await entity().getByTestId('fi-scenario').selectOption('UNAVAILABLE');
  await entity().getByLabel('Máximo de tentativas').fill('2');
  await entity().getByTestId('fi-save').click();
  await toast(/Integração guardada/);
});

await step('factura emitida vai para a fila; falhas transitórias esgotam as tentativas; repetir com motivo e aceitar', async () => {
  L.a = await invoice();
  await admin.goto(`${BASE}/vendas/facturas/${L.a.id}`);
  await admin.getByTestId('id-fiscal-link').filter({ hasText: 'Na fila' }).click();
  await admin.waitForURL(/\/vendas\/fiscal\/submissoes\//);
  L.subUrl = admin.url();
  await admin.getByTestId('fsub-simulation').waitFor();
  await admin.getByTestId('fsub-payload').getByText('"format": "SG-SIM-1"').waitFor();
  await admin.getByTestId('fsub-process').click();
  await toast(/Processado/);
  await admin.getByTestId('fsub-result').getByText('SIM-503').waitFor();
  await admin.getByTestId('fsub-process').click();
  await admin.getByTestId('fsub-status').filter({ hasText: 'Falhou' }).waitFor();
  // Simulador volta a aceitar; repetir exige motivo.
  await admin.goto(`${BASE}/vendas/fiscal/integracao`);
  await entity().getByTestId('fi-scenario').selectOption('ACCEPT');
  await entity().getByTestId('fi-save').click();
  await toast(/Integração guardada/);
  await admin.goto(L.subUrl);
  await admin.getByTestId('fsub-requeue').click();
  await admin.getByTestId('fsub-ok').click();
  await admin.getByRole('dialog').getByText(/motivo/i).first().waitFor();
  await admin.getByTestId('fsub-reason').fill('Serviço reposto');
  await admin.getByTestId('fsub-ok').click();
  await toast(/De volta à fila/);
  await admin.getByTestId('fsub-status').filter({ hasText: 'Na fila' }).waitFor();
  await admin.getByTestId('fsub-process').click();
  await admin.getByTestId('fsub-status').filter({ hasText: 'A aguardar' }).waitFor();
  await admin.getByTestId('fsub-process').click();
  await admin.getByTestId('fsub-status').filter({ hasText: 'Aceite (simulação)' }).waitFor();
  await admin.getByTestId('fsub-history').getByText('SIM-000').waitFor();
  await admin.getByTestId('fsub-document').click();
  await admin.getByTestId('id-fiscal').filter({ hasText: 'aceite' }).waitFor();
});

await step('contingência: activar com motivo, factura retida, terminar devolve-a à fila e é aceite', async () => {
  await admin.goto(`${BASE}/vendas/fiscal/integracao`);
  await entity().getByTestId('fi-toggle-contingency').filter({ hasText: 'Activar' }).click();
  await admin.getByTestId('fi-reason').fill('Sem ligação ao serviço fiscal');
  await admin.getByTestId('fi-ok').click();
  await toast(/Contingência activada/);
  await entity().getByTestId('fi-contingency').waitFor();
  L.b = await invoice();
  await admin.goto(`${BASE}/vendas/facturas/${L.b.id}`);
  await admin.getByTestId('id-fiscal').filter({ hasText: 'contingência' }).waitFor();
  await admin.getByTestId('id-fiscal-link').filter({ hasText: 'Retida em contingência' }).waitFor();
  await admin.goto(`${BASE}/vendas/fiscal/integracao`);
  await entity().getByTestId('fi-toggle-contingency').filter({ hasText: 'Terminar' }).click();
  await admin.getByTestId('fi-reason').fill('Ligação reposta');
  await admin.getByTestId('fi-ok').click();
  await toast(/documento\(s\) de volta à fila/);
  // Um clique faz no máximo 20 chamadas; com documentos de outros testes na fila, processa-se de novo enquanto o aviso
  // disser que ainda há trabalho (como faria quem usa o ecrã).
  for (let n = 0; n < 6; n++) {
    await admin.getByTestId('fi-process').click();
    const msg = admin.getByRole('status').filter({ hasText: /Fila processada/ }).first();
    await msg.waitFor();
    const more = /ainda há/.test(await msg.textContent());
    for (const b of await admin.getByRole('button', { name: 'Fechar aviso' }).all()) await b.click().catch(() => {});
    if (!more) break;
  }
  await admin.goto(`${BASE}/vendas/facturas/${L.b.id}`);
  await admin.getByTestId('id-fiscal').filter({ hasText: 'aceite' }).waitFor();
  await admin.getByTestId('id-fiscal-link').click();
  await admin.getByText('Emitido em contingência').waitFor();
});

await step('telemóvel: submissão sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(L.subUrl);
  await m.getByTestId('fsub-history').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
