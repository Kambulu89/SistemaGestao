// Concorrência entre DUAS instâncias (processos) do backend sobre a app_audit. Cada cenário dispara o mesmo pedido em
// simultâneo para 3401 e 3402 e confere depois a BASE (não só o HTTP). Uso: node concurrency.mjs
import { execFileSync } from 'node:child_process';
import { I1, I2, session } from './http.mjs';

const S = String(Date.now() % 100000) + String(Math.floor(Math.random() * 90) + 10);
const today = new Date().toISOString().slice(0, 10);
const year = Number(today.slice(0, 4));
const sql = (q) =>
  execFileSync('su', ['postgres', '-c', `psql -d app_audit -Atc "${q.replaceAll('"', '\\"')}"`], { encoding: 'utf8' }).trim();
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + JSON.stringify(detail) : ''}`);
};
const both = async (fn) => Promise.all([fn(A1, P1), fn(A2, P2)]);

// ---------- preparação (API, instância 1) ----------
const A1 = await session(I1, 'admin@demo.invalid');
const P1 = await session(I1, 'aprovacao@demo.invalid');
const A2 = A1.on(I2);
const P2 = P1.on(I2);
for (const f of ['sales', 'finance', 'inventory'])
  await A1.call('PUT', `platform/tenants/${A1.tenantId}/entitlements/${f}`, { enabled: true, reason: 'Auditoria' }, 200);
await A1.call('PUT', `platform/tenants/${A1.tenantId}/entitlements/legal_entities.max`, { enabled: true, limitValue: 1000, reason: 'Auditoria' }, 200);
const members = await A1.call('GET', 'members?limit=50');
const role = await A1.call('POST', 'roles', {
  code: `conc_${S}`,
  name: `concorrência ${S}`,
  permissionCodes: ['sales.fiscal.confirm', 'finance.payments.confirm', 'finance.payments.read', 'finance.titles.read', 'finance.treasury.confirm', 'finance.accounts.read'],
}, 201);
const m = members.find((x) => x.email === 'aprovacao@demo.invalid');
await A1.call('POST', `members/${m.memberId ?? m.id}/roles`, { roleId: role.id, scopeType: 'TENANT' }, 200);
const le = await A1.call('POST', 'organization/legal-entities', { code: `C${S}`, legalName: `Concorrência ${S}, Lda.`, taxId: `5${S}61`, countryCode: 'AO', functionalCurrency: 'AOA' }, 201);
const bank = await A1.call('POST', 'bank-accounts', { legalEntityId: le.id, holderName: `Concorrência ${S}`, bankName: `Banco ${S}`, accountNumber: `77${S}0091`, currency: 'AOA' }, 201);
if (bank.status === 'PENDING_APPROVAL' && bank.approvalRequestId)
  await P1.call('POST', `approvals/requests/${bank.approvalRequestId}/decisions`, { decision: 'APPROVE' });
const acc = await A1.call('POST', 'finance/accounts', { legalEntityId: le.id, kind: 'BANK', code: `C${S}`, name: `Banco ${S}`, bankAccountId: bank.id, openingBalance: '50000', openingDate: today }, 201);
const opening = (await A1.call('GET', `finance/transactions?accountId=${acc.id}`))[0];
await P1.call('POST', `finance/transactions/${opening.id}/confirm`, { expectedVersion: opening.version }, 200);
let tax = await A1.call('POST', 'sales/fiscal/tax-codes', { countryCode: 'AO', code: `C${S}`, name: `Imposto ${S}`, kind: 'TAX', taxType: 'VAT' }, 201);
tax = await A1.call('POST', `sales/fiscal/tax-codes/${tax.id}/rates`, { rate: '10', validFrom: `${year}-01-01`, legalSource: `Fonte de teste ${S}` }, 201);
await P1.call('POST', `sales/fiscal/tax-rates/${tax.rates[0].id}/confirm`, { expectedVersion: tax.rates[0].version }, 200);
for (const [kind, c] of [['INVOICE', 'FT'], ['RECEIPT', 'RC']]) {
  const x = await A1.call('POST', 'sales/fiscal/series', { legalEntityId: le.id, documentKind: kind, fiscalCode: c, code: c, fiscalYear: year, prefix: `${c} C${S}/` }, 201);
  await A1.call('POST', `sales/fiscal/series/${x.id}/activate`, { expectedVersion: x.version }, 200);
}
const un = await A1.call('POST', 'inventory/settings/uoms', { code: `C${S}`, name: `Unidade ${S}`, category: 'UNIT' }, 201);
const sv = await A1.call('POST', 'inventory/products', { sku: `SVC-${S}`, name: `Serviço ${S}`, productType: 'SERVICE', baseUomId: un.id, currency: 'AOA', salePrice: '1000' }, 201);
const customer = await A1.call('POST', 'sales/customers', { currency: 'AOA', paymentTermsDays: 30, partner: { code: `CC${S}`, name: `Cliente ${S}`, partnerType: 'ORGANIZATION', taxId: `6${S}62`, countryCode: 'AO' } }, 201);
const invoice = async () => {
  const i = await A1.call('POST', 'sales/invoices', { legalEntityId: le.id, customerId: customer.id, invoiceDate: today, lines: [{ productId: sv.id, quantity: '1', taxCodeIds: [tax.id] }] }, 201);
  return A1.call('POST', `sales/invoices/${i.id}/issue`, { expectedVersion: i.version }, 200);
};
const balance = async () => (await A1.call('GET', `finance/accounts/${acc.id}`)).balance;
const titleOf = async (inv) => (await A1.call('GET', `finance/payments/open-titles?legalEntityId=${le.id}&direction=IN`)).find((t) => t.originId === inv.id || t.originRef === inv.number);
console.log(`preparado: entidade C${S}, conta ${acc.id}, saldo ${await balance()}`);

// ---------- S1: confirmar o mesmo movimento nas duas instâncias ----------
{
  const cat = await A1.call('POST', 'finance/categories', { code: `CONC_${S}`, name: `Concorrência ${S}`, direction: 'BOTH' }, 201);
  const tx = await A1.call('POST', 'finance/transactions', { requestKey: `conc-mov-${S}`, accountId: acc.id, direction: 'OUT', amount: '100', valueDate: today, description: 'Concorrência', categoryId: cat.id }, 201);
  if (tx) {
    const before = await balance();
    const r = await both((_, P) => P.raw('POST', `finance/transactions/${tx.id}/confirm`, { expectedVersion: tx.version }));
    const after = await balance();
    check('S1 confirmar o mesmo movimento em 2 instâncias: um 200 e um 409, saldo move uma vez', r.map((x) => x.status).sort().join() === '200,409' && Number(before) - Number(after) === 100, { status: r.map((x) => x.status), before, after });
  } else check('S1 confirmar o mesmo movimento', false, 'não foi possível registar o movimento (categoria obrigatória?)');
}

// ---------- S2: registar o mesmo pagamento (mesma chave) nas duas instâncias ----------
const inv1 = await invoice();
const t1 = await titleOf(inv1);
const payBody = (key, amount, title) => ({ requestKey: key, accountId: acc.id, direction: 'IN', method: 'TRANSFER', reference: `TRF-${key}`, valueDate: today, amount, allocations: [{ titleId: title.id, amount }] });
{
  const key = `conc-pag-${S}`;
  const r = await both((A) => A.raw('POST', 'finance/payments', payBody(key, t1.open, t1)));
  const n = Number(sql(`select count(*) from finance_payments where request_key = '${key}'`));
  check('S2 mesmo pagamento (mesma chave) em 2 instâncias: um só registo, mesma resposta', n === 1 && r.every((x) => x.status === 201) && r[0].body.data.id === r[1].body.data.id, { status: r.map((x) => x.status), registos: n });
  const pay = r[0].body.data;
  // ---------- S3: executar o mesmo pagamento nas duas instâncias ----------
  const before = await balance();
  const ex = await both((_, P) => P.raw('POST', `finance/payments/${pay.id}/confirm`, { expectedVersion: pay.version }));
  const after = await balance();
  const receipts = Number(sql(`select count(*) from sales_receipt_allocations ra join sales_receipts r on r.id = ra.receipt_id where ra.invoice_id = '${inv1.id}' and r.status = 'CONFIRMED'`));
  const tx = Number(sql(`select count(*) from treasury_transactions where payment_id = '${pay.id}'`));
  const ev = Number(sql(`select count(*) from sales_accounting_events where document_id in (select receipt_id from sales_receipt_allocations where invoice_id = '${inv1.id}')`));
  check('S3 executar o mesmo pagamento em 2 instâncias: um 200 e um 409; um recibo, um movimento, saldo +total uma vez', ex.map((x) => x.status).sort().join() === '200,409' && receipts === 1 && tx === 1 && Number(after) - Number(before) === Number(t1.open), { status: ex.map((x) => x.status), receipts, movimentos: tx, eventosVendas: ev, before, after, codes: ex.map((x) => x.body?.error?.code) });
}

// ---------- S4: dois pagamentos diferentes, cada um do total, executados em simultâneo ----------
{
  const inv = await invoice();
  const t = await titleOf(inv);
  const pa = await A1.call('POST', 'finance/payments', payBody(`conc-a-${S}`, t.open, t), 201);
  const pb = await A1.call('POST', 'finance/payments', payBody(`conc-b-${S}`, t.open, t), 201);
  const before = await balance();
  const r = await Promise.all([P1.raw('POST', `finance/payments/${pa.id}/confirm`, { expectedVersion: pa.version }), P2.raw('POST', `finance/payments/${pb.id}/confirm`, { expectedVersion: pb.version })]);
  const after = await balance();
  const paid = sql(`select coalesce(sum(ra.amount),0) from sales_receipt_allocations ra join sales_receipts r on r.id = ra.receipt_id where ra.invoice_id = '${inv.id}' and r.status = 'CONFIRMED'`);
  check('S4 dois pagamentos do total da mesma factura em 2 instâncias: um passa, o outro OVER_PAYMENT; sem sobrepagamento', r.map((x) => x.status).sort().join() === '200,409' && Number(paid) === Number(t.open) && Number(after) - Number(before) === Number(t.open), { status: r.map((x) => x.status), codes: r.map((x) => x.body?.error?.code), pago: paid, total: t.open, before, after });
}

// ---------- S5: fila fiscal com backlog processada por 2 instâncias e pelo comando ao mesmo tempo ----------
{
  await A1.call('PUT', `sales/fiscal/integration/${le.id}`, { expectedVersion: 0, provider: 'LOCAL_SIMULATOR', simulatorScenario: 'ACCEPT', maxAttempts: 5 }).catch(() => null);
  const docs = [];
  for (let n = 0; n < 30; n++) docs.push(await invoice());
  const ids = docs.map((d) => `'${d.id}'`).join(',');
  const queued = Number(sql(`select count(*) from fiscal_submissions where document_id in (${ids}) and status = 'QUEUED'`));
  const cmd = new Promise((resolve) => {
    import('node:child_process').then(({ execFile }) =>
      execFile('bash', ['-c', 'set -a; . ../.env; set +a; export DB_DATABASE=app_audit NODE_ENV=development; [ "$DB_DATABASE" = app_audit ] && node ace fiscal:process'], { cwd: new URL('../../backend/build', import.meta.url).pathname, env: process.env }, (e, out, err) => resolve({ code: e?.code ?? 0, out: (out + err).slice(-300) }))
    );
  });
  const runs = [];
  for (let k = 0; k < 4; k++) runs.push(...(await both((A) => A.raw('POST', 'sales/fiscal/submissions/process', {}))));
  const c = await cmd;
  // Drenar o que ficou (cada clique faz no máximo 20 chamadas).
  for (let k = 0; k < 10; k++) {
    const r = await A1.raw('POST', 'sales/fiscal/submissions/process', {});
    if (!r.body?.data?.remaining) break;
  }
  const dupSubmits = Number(sql(`select count(*) from (select submission_id from fiscal_submission_attempts a join fiscal_submissions s on s.id = a.submission_id where s.document_id in (${ids}) and a.action = 'SUBMIT' and a.outcome = 'OK' group by submission_id having count(*) > 1) x`));
  const simReq = sql(`select count(*)||'/'||count(distinct idempotency_key) from fiscal_simulator_requests where idempotency_key in (select idempotency_key from fiscal_submissions where document_id in (${ids}))`);
  const states = sql(`select string_agg(status||':'||n, ',') from (select status, count(*) n from fiscal_submissions where document_id in (${ids}) group by status) x`);
  const errors = runs.filter((r) => r.status !== 200).map((r) => r.status);
  check('S5 fila fiscal (30 documentos) por 2 instâncias + comando em simultâneo: cada documento enviado uma vez, todos aceites', queued === 30 && dupSubmits === 0 && states === 'ACCEPTED:30' && simReq.split('/')[0] === simReq.split('/')[1] && errors.length === 0, { emFila: queued, enviosDuplicados: dupSubmits, pedidosAoSimulador: simReq, estados: states, errosHttp: errors, comando: c });
}

// ---------- S6: o comando e as instâncias sobrepostos de facto (backlog maior, comando primeiro) ----------
{
  const docs = [];
  for (let n = 0; n < 60; n++) docs.push(await invoice());
  const ids = docs.map((d) => `'${d.id}'`).join(',');
  const { execFile } = await import('node:child_process');
  const cmd = new Promise((resolve) =>
    execFile('bash', ['-c', 'set -a; . ../.env; set +a; export DB_DATABASE=app_audit NODE_ENV=development; [ "$DB_DATABASE" = app_audit ] && node ace fiscal:process --limit=200'], { cwd: new URL('../../backend/build', import.meta.url).pathname, env: process.env }, (e, out, err) => resolve({ code: e?.code ?? 0, out: (out + err).trim().slice(-200) }))
  );
  await new Promise((r) => setTimeout(r, 1500));
  const runs = [];
  for (let k = 0; k < 6; k++) runs.push(...(await both((A) => A.raw('POST', 'sales/fiscal/submissions/process', {}))));
  const c = await cmd;
  for (let k = 0; k < 10; k++) {
    const r = await A1.raw('POST', 'sales/fiscal/submissions/process', {});
    if (!r.body?.data?.remaining) break;
  }
  const byCmd = Number(sql(`select count(*) from fiscal_submission_attempts a join fiscal_submissions s on s.id = a.submission_id where s.document_id in (${ids}) and a.created_by is not null and a.action = 'SUBMIT'`));
  const dupSubmits = Number(sql(`select count(*) from (select submission_id from fiscal_submission_attempts a join fiscal_submissions s on s.id = a.submission_id where s.document_id in (${ids}) and a.action = 'SUBMIT' and a.outcome = 'OK' group by submission_id having count(*) > 1) x`));
  const states = sql(`select string_agg(status||':'||n, ',') from (select status, count(*) n from fiscal_submissions where document_id in (${ids}) group by status) x`);
  const cmdCalls = Number((c.out.match(/(\d+) chamada/) ?? [])[1] ?? 0);
  check('S6 comando e 2 instâncias sobrepostos (60 documentos): o comando processa parte, ninguém envia duas vezes', cmdCalls > 0 && dupSubmits === 0 && states === 'ACCEPTED:60' && runs.every((r) => r.status === 200), { chamadasDoComando: cmdCalls, enviosDuplicados: dupSubmits, estados: states, comando: c.out });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} cenários sem defeito`);
process.exit(failed.length ? 1 : 0);
