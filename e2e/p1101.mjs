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

await step('preparar: finanças activas, entidade, conta bancária aprovada e quem confirma (API)', async () => {
  await login(admin, 'admin@demo.invalid');
  L.tenantId = await admin.evaluate(() => localStorage.getItem('sg.tenantId'));
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/finance`, { enabled: true, reason: 'E2E do Prompt 11' });
  await api('PUT', `platform/tenants/${L.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'E2E do Prompt 11' });
  const members = await api('GET', 'members?limit=50');
  const role = await api('POST', 'roles', {
    code: `tes11_${S}`, name: `tesouraria ${S}`,
    permissionCodes: ['finance.treasury.confirm', 'finance.accounts.read'],
  });
  const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
  await api('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' });
  await login(appr, 'aprovacao@demo.invalid');
  L.le = await api('POST', 'organization/legal-entities', {
    code: `F${S}`, legalName: `Entidade finanças ${S}, Lda.`, taxId: `52${S}011`, countryCode: 'AO', functionalCurrency: 'AOA',
  });
  const bank = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade finanças ${S}`, bankName: `Banco ${S}`,
    accountNumber: `77${S}004321`, currency: 'AOA',
  });
  if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
    await api2('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  const cats = await api('GET', 'finance/categories');
  L.cat = cats.find((c) => c.code === 'E2E_DIVERSOS') ?? (await api('POST', 'finance/categories', { code: 'E2E_DIVERSOS', name: 'Diversos (E2E)', direction: 'BOTH' }));
});

await step('nova conta bancária no ecrã: banco aprovado, saldo inicial por confirmar; identificador mascarado', async () => {
  await admin.goto(`${BASE}/financas/contas/nova`);
  await admin.getByTestId('af-kind').selectOption('BANK');
  await admin.getByTestId('af-le').selectOption(L.le.id);
  await admin.getByTestId('af-code').fill(`B${S}`);
  await admin.getByTestId('af-name').fill(`Banco principal ${S}`);
  await admin.getByTestId('af-bank').selectOption({ index: 1 });
  await admin.getByTestId('af-opening').fill('10000');
  await admin.getByRole('button', { name: 'Criar conta' }).click();
  await toast(/saldo inicial espera a confirmação/);
  await admin.waitForURL(/\/financas\/contas\/[0-9a-f-]{36}$/);
  L.bankId = admin.url().split('/').pop();
  await admin.getByTestId('fad-balance').filter({ hasText: '0,00' }).waitFor();
  await admin.getByTestId('fad-identifier').filter({ hasText: '4321' }).waitFor();
  if ((await admin.getByTestId('fad-identifier').textContent()).includes(`77${S}`)) throw new Error('identificador por mascarar');
  await admin.getByTestId('fad-pending').filter({ hasText: '1 movimento' }).waitFor();
});

await step('outra pessoa confirma o saldo inicial: o saldo passa a contar', async () => {
  const tx = (await api('GET', `finance/transactions?accountId=${L.bankId}`))[0];
  await admin.goto(`${BASE}/financas/movimentos/${tx.id}`);
  await admin.getByTestId('ftd-status').filter({ hasText: 'Por confirmar' }).waitFor();
  if (await admin.getByTestId('ftd-confirm').count()) throw new Error('quem registou não pode confirmar');
  await admin.getByTestId('ftd-other').waitFor();
  await appr.goto(`${BASE}/financas/movimentos/${tx.id}`);
  await appr.getByTestId('ftd-confirm').click();
  await appr.getByTestId('ftd-ok').click();
  await toast2(/Movimento confirmado/);
  await appr.getByTestId('ftd-status').filter({ hasText: 'Confirmado' }).waitFor();
  await admin.goto(`${BASE}/financas/contas/${L.bankId}`);
  await admin.getByTestId('fad-balance').filter({ hasText: '10 000,00' }).waitFor();
});

await step('caixa: abrir com sobra (motivo), venda na sessão conta logo, fechar com falta (motivo)', async () => {
  await admin.goto(`${BASE}/financas/contas/nova`);
  await admin.getByTestId('af-kind').selectOption('CASH');
  await admin.getByTestId('af-le').selectOption(L.le.id);
  await admin.getByTestId('af-code').fill(`C${S}`);
  await admin.getByTestId('af-name').fill(`Caixa da loja ${S}`);
  await admin.getByTestId('af-currency').fill('AOA');
  await admin.getByRole('button', { name: 'Criar conta' }).click();
  await toast(/Conta criada/);
  await admin.waitForURL(/\/financas\/contas\/[0-9a-f-]{36}$/);
  L.cashId = admin.url().split('/').pop();
  await admin.getByTestId('fad-session').filter({ hasText: 'Fechada' }).waitFor();
  await admin.getByTestId('fad-open').click();
  await admin.getByTestId('fad-counted').fill('50');
  await admin.getByTestId('fad-difference').filter({ hasText: '50,00' }).waitFor();
  await admin.getByTestId('fad-ok').click();
  await admin.getByRole('dialog').getByText('Motivo da diferença').waitFor();
  await admin.getByTestId('fad-reason').fill('Fundo de maneio do dia');
  await admin.getByTestId('fad-ok').click();
  await toast(/Caixa aberta/);
  await admin.getByTestId('fad-balance').filter({ hasText: '50,00' }).waitFor();
  await admin.getByTestId('fad-move').click();
  await admin.waitForURL(/\/financas\/movimentos\/novo/);
  await admin.getByText('Na sua sessão de caixa').waitFor();
  await admin.getByTestId('mf-category').selectOption(L.cat.id);
  await admin.getByTestId('mf-amount').fill('1200');
  await admin.getByTestId('mf-description').fill('Venda a dinheiro');
  await admin.getByRole('button', { name: 'Registar' }).click();
  await toast(/Movimento registado na caixa/);
  await admin.getByTestId('ftd-status').filter({ hasText: 'Confirmado' }).waitFor();
  await admin.goto(`${BASE}/financas/contas/${L.cashId}`);
  await admin.getByTestId('fad-balance').filter({ hasText: '1 250,00' }).waitFor();
  await admin.getByTestId('fad-close').click();
  await admin.getByTestId('fad-counted').fill('1240');
  await admin.getByTestId('fad-reason').fill('Falta de 10 na contagem');
  await admin.getByTestId('fad-ok').click();
  await toast(/Caixa fechada/);
  await admin.getByTestId('fad-balance').filter({ hasText: '1 240,00' }).waitFor();
  await admin.getByTestId('fad-session').filter({ hasText: 'Fechada' }).waitFor();
});

await step('transferência banco → banco nova: duas pernas confirmadas juntas; estorno repõe os saldos', async () => {
  // Segunda conta bancária aprovada, na mesma entidade.
  const b2 = await api('POST', 'bank-accounts', {
    legalEntityId: L.le.id, holderName: `Entidade finanças ${S}`, bankName: `Banco B ${S}`, accountNumber: `88${S}009999`, currency: 'AOA',
  });
  if (b2.status === 'PENDING_APPROVAL' && b2.approvalRequestId)
    await api2('POST', `approvals/requests/${b2.approvalRequestId}/decisions`, { decision: 'APPROVE' });
  L.bank2 = await api('POST', 'finance/accounts', { legalEntityId: L.le.id, kind: 'BANK', code: `D${S}`, name: `Banco B ${S}`, bankAccountId: b2.id });
  await admin.goto(`${BASE}/financas/transferencias/nova`);
  await admin.getByTestId('tf-from').selectOption(L.bankId);
  await admin.getByTestId('tf-to').selectOption(L.bank2.id);
  await admin.getByTestId('tf-amount').fill('3000');
  await admin.getByTestId('tf-reference').fill(`TRF-${S}`);
  await admin.getByRole('button', { name: 'Registar' }).click();
  await toast(/Transferência registada/);
  await admin.waitForURL(/\/financas\/movimentos\/[0-9a-f-]{36}$/);
  L.transferId = admin.url().split('/').pop();
  await admin.getByTestId('ftd-counterpart').filter({ hasText: 'Por confirmar' }).waitFor();
  await appr.goto(`${BASE}/financas/movimentos/${L.transferId}`);
  await appr.getByTestId('ftd-confirm').click();
  await appr.getByTestId('ftd-ok').click();
  await toast2(/Movimento confirmado/);
  await appr.getByTestId('ftd-counterpart').filter({ hasText: 'Confirmado' }).waitFor();
  const bal = async () => Object.fromEntries((await api('GET', `finance/accounts?legalEntityId=${L.le.id}`)).map((a) => [a.code, a.balance]));
  let b = await bal();
  if (b[`B${S}`] !== '7000.00' || b[`D${S}`] !== '3000.00') throw new Error(JSON.stringify(b));
  // Estornar (quem confirma), com motivo.
  await appr.getByTestId('ftd-reverse').click();
  await appr.getByTestId('ftd-reason').fill('Conta de destino errada');
  await appr.getByTestId('ftd-ok').click();
  await toast2(/Movimento estornado/);
  await appr.getByTestId('ftd-status').filter({ hasText: 'Confirmado' }).waitFor();
  await appr.getByText('Estorno de').waitFor();
  b = await bal();
  if (b[`B${S}`] !== '10000.00' || b[`D${S}`] !== '0.00') throw new Error(JSON.stringify(b));
});

await step('lista de movimentos: filtro por estado; contabilização visível (falhou sem regra — não bloqueia)', async () => {
  await admin.goto(`${BASE}/financas/movimentos?status=CONFIRMED`);
  await admin.getByTestId('ft-status').first().waitFor();
  const st = await admin.getByTestId('ft-status').allTextContents();
  if (st.some((x) => !x.includes('Confirmado'))) throw new Error(st.join(','));
  await admin.goto(`${BASE}/financas/movimentos/${L.transferId}`);
  await admin.getByTestId('ftd-accounting').waitFor();
  await admin.getByTestId('ftd-event-status').first().waitFor();
  await admin.getByTestId('ftd-reversed').waitFor();
});

await step('telemóvel: contas e movimento sem deslocamento horizontal', async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const mp = await ctx.newPage();
  await login(mp, 'admin@demo.invalid');
  for (const url of [`${BASE}/financas/contas`, `${BASE}/financas/movimentos/${L.transferId}`]) {
    await mp.goto(url);
    await mp.getByRole('heading').first().waitFor();
    await mp.waitForLoadState('networkidle');
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) throw new Error(`deslocamento horizontal ${over}px em ${url}`);
  }
  await ctx.close();
});

await finish();
