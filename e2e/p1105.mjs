import { writeFileSync, readFileSync } from 'node:fs';
import { apiOn, BASE, devices, login, start, toastOn } from './lib.mjs';

const OUT = process.argv[2];
const S = String(Date.now() % 100000).padStart(5, '0') + String(Math.floor(Math.random() * 90) + 10);
const { browser, newPage, step, finish } = await start(OUT);
const admin = await newPage();
const reader = await newPage();
const api = apiOn(admin);
const api2 = apiOn(reader);
const toast = toastOn(admin);
const L = {};
const ACC = `00${S}0042`;
const file = (name, meta, lines) => {
  const text = [
    '#formato;SG-EXTRACTO-1',
    ...Object.entries({ moeda: 'AOA', ...meta }).map(([k, v]) => `#${k};${v}`),
    'data;data_valor;descricao;referencia;contraparte;montante',
    ...lines,
  ].join('\r\n');
  const path = `${OUT}/${name}`;
  writeFileSync(path, text);
  return { path, text };
};
const NOV = file('nov.csv', { numero: `N${S}`, de: '2025-11-01', ate: '2025-11-30', saldo_inicial: '1000.00', saldo_final: '1450.50', conta: ACC.slice(-4) }, [
  `2025-11-03;2025-11-03;Transferência recebida;TRF-${S}-1;Cliente X;500,50`,
  `20/11/2025;;"Comissão; manutenção";COM-${S}-1;;-50`,
]);
const DEC_BAD = file('dez-errado.csv', { numero: `D${S}`, de: '2025-12-01', ate: '2025-12-31', saldo_inicial: '1400.00', saldo_final: '1200.00' }, [
  `2025-12-05;;Pagamento a fornecedor;PAG-${S}-1;Fornecedor Y;-200`,
]);
const DEC = file('dez.csv', { numero: `D${S}`, de: '2025-12-01', ate: '2025-12-31', saldo_inicial: '1450.50', saldo_final: '1250.50' }, [
  `2025-12-05;;Pagamento a fornecedor;PAG-${S}-1;Fornecedor Y;-200`,
]);

await step('preparar: entidade, conta bancária aprovada e conta financeira; leitor de extractos (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/finance`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', { code: `ext15_${S}`, name: `lê extractos ${S}`, permissionCodes: ['finance.statements.read'] });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(reader, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `X${S}`, legalName: `Entidade extractos ${S}, Lda.`, taxId: `5${S}51`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade extractos ${S}`, bankName: `Banco ${S}`, accountNumber: ACC, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.account = await api('POST', 'finance/accounts', { legalEntityId: L.le.id, kind: 'BANK', code: `X${S}`, name: `Banco extractos ${S}`, bankAccountId: bank.id });
});

await step('importar no ecrã: conferência sem problemas (saldos fecham), importado e fixo com o ficheiro original', async () => {
  await admin.goto(`${BASE}/financas/extractos/importar`);
  await admin.getByTestId('bi-account').selectOption(L.account.id);
  await admin.getByTestId('bi-chain').filter({ hasText: 'Primeiro extracto' }).waitFor();
  await admin.getByTestId('bi-file').setInputFiles(NOV.path);
  await admin.getByTestId('bi-ok').filter({ hasText: '2 movimentos' }).waitFor();
  await admin.getByTestId('bi-closing').filter({ hasText: '1 450,50' }).waitFor();
  await admin.getByRole('button', { name: 'Importar', exact: true }).click();
  await toast(/Extracto importado: 2 movimentos/);
  await admin.waitForURL(/\/financas\/extractos\/[0-9a-f-]{36}$/);
  L.nov = admin.url().split('/').pop();
  await admin.getByTestId('bsd-status').filter({ hasText: 'Importado' }).waitFor();
  await admin.getByTestId('bsd-closing').filter({ hasText: '1 450,50' }).waitFor();
  await admin.getByTestId('bsd-line-2').filter({ hasText: '50,00' }).waitFor();
  await admin.getByText('Comissão; manutenção').waitFor();
  const [dl] = await Promise.all([admin.waitForEvent('download'), admin.getByTestId('bsd-file').click()]);
  const got = readFileSync(await dl.path(), 'utf8');
  if (got !== NOV.text) throw new Error('ficheiro original diferente');
  const acc = await api('GET', `finance/accounts/${L.account.id}`);
  if (acc.balance !== '0.00') throw new Error(`a tesouraria mexeu: ${acc.balance}`);
});

await step('continuidade: o extracto seguinte com saldo inicial errado é apontado e recusado; o certo entra', async () => {
  await admin.goto(`${BASE}/financas/extractos/importar`);
  await admin.getByTestId('bi-account').selectOption(L.account.id);
  await admin.getByTestId('bi-chain').filter({ hasText: '2025-12-01' }).waitFor();
  await admin.getByTestId('bi-file').setInputFiles(DEC_BAD.path);
  await admin.getByTestId('bi-issues').getByText(/não é o saldo final do último extracto/).waitFor();
  await admin.getByRole('button', { name: 'Importar', exact: true }).click();
  await admin.getByText(/não é o saldo final do último extracto/).nth(1).waitFor();
  await admin.getByTestId('bi-file').setInputFiles(DEC.path);
  await admin.getByTestId('bi-ok').waitFor();
  await admin.getByRole('button', { name: 'Importar', exact: true }).click();
  await toast(/Extracto importado: 1 movimento\./);
  await admin.waitForURL(/\/financas\/extractos\/[0-9a-f-]{36}$/);
  L.dec = admin.url().split('/').pop();
  await admin.screenshot({ path: `${OUT}/01-extracto.png`, fullPage: true });
});

await step('o mesmo ficheiro não entra duas vezes; só o último se anula, com motivo', async () => {
  const r = await admin.evaluate(async ([acc, content]) => {
    const tenant = localStorage.getItem('sg.tenantId');
    const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) ?? [])[1] ?? '');
    const res = await fetch('/api/v1/finance/statements', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant-id': tenant, 'x-xsrf-token': xsrf },
      body: JSON.stringify({ requestKey: `e2e-ext-${Date.now()}`, accountId: acc, content }),
    });
    return { status: res.status, body: await res.json() };
  }, [L.account.id, NOV.text]);
  if (r.status !== 422 || !r.body.error.details.some((d) => d.code === 'STATEMENT_DUPLICATE')) throw new Error(JSON.stringify(r));
  await admin.goto(`${BASE}/financas/extractos/${L.nov}`);
  await admin.getByTestId('bsd-status').waitFor();
  if (await admin.getByTestId('bsd-cancel').count()) throw new Error('extracto anterior anulável');
  await admin.goto(`${BASE}/financas/extractos/${L.dec}`);
  await admin.getByTestId('bsd-cancel').click();
  await admin.getByTestId('bsd-reason').fill('Ficheiro do mês errado');
  await admin.getByTestId('bsd-ok').click();
  await toast(/Extracto anulado/);
  await admin.getByTestId('bsd-status').filter({ hasText: 'Anulado' }).waitFor();
  await admin.getByTestId('bsd-reason-text').filter({ hasText: 'Ficheiro do mês errado' }).waitFor();
});

await step('o leitor vê a lista e o extracto, sem importar nem anular', async () => {
  await reader.goto(`${BASE}/financas/extractos`);
  const t = reader.getByRole('table', { name: 'Extractos bancários', exact: true });
  await t.locator('tr', { hasText: `X${S}` }).first().waitFor();
  if (await reader.getByTestId('bs-import').count()) throw new Error('leitor vê Importar');
  await reader.goto(`${BASE}/financas/extractos/${L.nov}`);
  await reader.getByTestId('bsd-closing').filter({ hasText: '1 450,50' }).waitFor();
  if (await reader.getByTestId('bsd-cancel').count()) throw new Error('leitor vê Anular');
});

await step('telemóvel: lista e extracto sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/extractos`, `${BASE}/financas/extractos/${L.nov}`, `${BASE}/financas/extractos/importar`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
