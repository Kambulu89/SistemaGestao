import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0');
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const other = await newPage();
const api = apiOn(admin);
const toast = toastOn(admin);
const L = {};
const dlg = () => admin.getByRole('dialog');

await step('preparar: funcionalidade de vendas e um fornecedor existente (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  for (const f of ['sales', 'procurement'])
    await api('PUT', `platform/tenants/${L.tenantId}/entitlements/${f}`, { enabled: true, reason: 'E2E do Prompt 10' });
  L.supplier = await api('POST', 'procurement/suppliers', {
    supplierType: 'GOODS', currency: 'AOA', paymentTermsDays: 30,
    partner: { code: `TF${S}`, name: `Terceiro ${S}`, partnerType: 'ORGANIZATION', taxId: `7${S}0001`, countryCode: 'AO' },
  });
  await admin.goto(`${BASE}/painel`);
});

await step('segmento criado na página de segmentos', async () => {
  await admin.goto(`${BASE}/vendas/segmentos`);
  await admin.getByTestId('sg-new').click();
  await admin.getByTestId('sg-code').fill(`SG${S}`);
  await admin.getByTestId('sg-name').fill(`Retalho ${S}`);
  await admin.getByTestId('sg-save').click();
  await toast(/Segmento guardado/);
  await admin.getByRole('row').filter({ hasText: `SG${S}` }).waitFor();
});

await step('cliente novo pela navegação, com segmento; versão 1 dos dados fiscais', async () => {
  await admin.goto(`${BASE}/painel`);
  await admin.getByRole('link', { name: 'Clientes', exact: true }).first().click();
  await admin.waitForURL(/\/vendas\/clientes$/);
  await admin.getByTestId('cu-new').click();
  await admin.getByTestId('cf-code').fill(`CL${S}`);
  await admin.getByTestId('cf-name').fill(`Cliente ${S} Lda`);
  await admin.getByTestId('cf-taxid').fill(`8${S}0001`);
  await admin.getByTestId('cf-address').fill('Rua A, 1');
  await admin.getByTestId('cf-terms').fill('30');
  await admin.getByTestId('cf-segment').selectOption({ label: `SG${S} — Retalho ${S}` });
  await admin.getByRole('button', { name: 'Criar cliente' }).click();
  await admin.waitForURL(/\/vendas\/clientes\/[0-9a-f-]{36}$/);
  L.customerId = admin.url().split('/').pop();
  await admin.getByTestId('cd-status').filter({ hasText: 'Activo' }).waitFor();
  await admin.getByTestId('cd-credit').filter({ hasText: 'Sem limite' }).waitFor();
  const v = admin.getByTestId('cd-versions').locator('li');
  if ((await v.count()) !== 1) throw new Error('esperava 1 versão');
});

await step('limite de crédito com motivo', async () => {
  await admin.getByTestId('cd-credit-edit').click();
  await admin.getByTestId('cd-credit-value').fill('1500000,50');
  await admin.getByTestId('cd-ok').click();
  await dlg().getByText(/motivo/i).first().waitFor();
  await admin.getByTestId('cd-credit-reason').fill('Aprovado pela direcção comercial');
  await admin.getByTestId('cd-ok').click();
  await toast(/Limite de crédito guardado/);
  await admin.getByTestId('cd-credit').filter({ hasText: /1\s?500\s?000,50/ }).waitFor();
});

await step('mudar o nome cria a versão 2; a versão 1 fica com o nome antigo', async () => {
  await admin.getByTestId('cd-edit').click();
  await admin.getByTestId('cf-name').fill(`Cliente ${S} SA`);
  await admin.getByRole('button', { name: 'Guardar', exact: true }).click();
  await admin.waitForURL(/\/vendas\/clientes\/[0-9a-f-]{36}$/);
  const v = admin.getByTestId('cd-versions');
  await v.getByText('Versão 2').waitFor();
  await v.locator('li').filter({ hasText: 'Versão 1' }).filter({ hasText: `Cliente ${S} Lda` }).waitFor();
});

await step('morada de entrega por omissão e contacto', async () => {
  await admin.getByTestId('cd-address-new').click();
  await admin.getByTestId('cd-a-kind').selectOption('DELIVERY');
  await admin.getByTestId('cd-a-label').fill('Armazém Viana');
  await admin.getByTestId('cd-a-line').fill('Estrada de Catete, km 20');
  await admin.getByTestId('cd-a-default').check();
  await admin.getByTestId('cd-ok').click();
  await toast(/Morada guardada/);
  await admin.getByTestId('cd-addresses').getByText('Armazém Viana').waitFor();
  await admin.getByTestId('cd-contact-new').click();
  await admin.getByTestId('cd-c-name').fill('Ana Comercial');
  await admin.getByTestId('cd-c-email').fill(`ana${S}@exemplo.invalid`);
  await admin.getByTestId('cd-ok').click();
  await toast(/Contacto acrescentado/);
  await admin.getByTestId('cd-contacts').getByText('Ana Comercial').waitFor();
});

await step('bloquear exige motivo; bloqueado aparece na lista e na cronologia', async () => {
  await admin.getByTestId('cd-block').click();
  await admin.getByTestId('cd-ok').click();
  await dlg().getByText(/motivo/i).first().waitFor();
  await admin.getByTestId('cd-reason').fill('Dívida vencida');
  await admin.getByTestId('cd-ok').click();
  await toast(/Estado alterado/);
  await admin.getByTestId('cd-status').filter({ hasText: 'Bloqueado' }).waitFor();
  await admin.getByTestId('cd-history').getByText('Dívida vencida').waitFor();
  await admin.goto(`${BASE}/vendas/clientes?q=CL${S}`);
  await admin.getByRole('row').filter({ hasText: `CL${S}` }).getByTestId('cu-status').filter({ hasText: 'Bloqueado' }).waitFor();
});

await step('o NIF de um fornecedor reutiliza o terceiro (sem ficha duplicada)', async () => {
  await admin.goto(`${BASE}/vendas/clientes/novo`);
  await admin.getByTestId('cf-taxid').fill(`7${S}0001`);
  await admin.getByTestId('cf-taxid').blur();
  await admin.getByTestId('cf-existing').getByText(`TF${S}`).waitFor();
  await admin.getByTestId('cf-reuse').click();
  await admin.waitForURL(/\/vendas\/clientes\/[0-9a-f-]{36}$/);
  await admin.getByText('Também fornecedor').waitFor();
  const c = await api('GET', `sales/customers/${admin.url().split('/').pop()}`);
  if (c.partner.id !== L.supplier.partner.id) throw new Error('não reutilizou o terceiro');
});

await step('sem permissão de vendas: API recusa e a navegação não mostra Vendas', async () => {
  await login(other, 'aprovacao@demo.invalid');
  const r = await other.evaluate(async (id) => {
    const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '');
    const res = await fetch(`/api/v1/sales/customers/${id}`, {
      headers: { 'x-xsrf-token': xsrf, 'x-tenant-id': localStorage.getItem('sg.tenantId') },
    });
    return res.status;
  }, L.customerId);
  if (r !== 403) throw new Error(`esperava 403, veio ${r}`);
  if ((await other.getByRole('link', { name: 'Clientes', exact: true }).count()) !== 0)
    throw new Error('mostra Clientes a quem não tem permissão');
});

await step('telemóvel: ficha do cliente sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await ctx.newPage();
  await login(m, 'admin@demo.invalid');
  await m.goto(`${BASE}/vendas/clientes/${L.customerId}`);
  await m.getByTestId('cd-versions').waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`deslocamento horizontal ${over}px`);
  await ctx.close();
});

await finish();
