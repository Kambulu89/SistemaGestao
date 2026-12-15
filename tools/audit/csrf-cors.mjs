import { I1, I2, PW } from './http.mjs';
const out = {};
const pre = async (origin) => {
  const r = await fetch(`${I1}/api/v1/finance/payments`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-xsrf-token,x-tenant-id' } });
  return { status: r.status, allowOrigin: r.headers.get('access-control-allow-origin'), credentials: r.headers.get('access-control-allow-credentials') };
};
out.preflightOrigemPermitida = await pre('http://localhost:4200');
out.preflightOrigemEstranha = await pre('https://evil.example');
// Sessão real para os testes de CSRF.
const lr = await fetch(`${I1}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@demo.invalid', password: PW }) });
const cookies = lr.headers.getSetCookie();
out.cookies = cookies.map((c) => c.replace(/=([^;]+)/, '=…'));
const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
const xsrf = decodeURIComponent(cookies.find((c) => c.startsWith('XSRF-TOKEN='))?.split(';')[0].split('=')[1] ?? '');
const me = await (await fetch(`${I1}/api/v1/auth/me`, { headers: { cookie } })).json();
const tenant = me.data.tenants[0].id;
const post = async (headers, base = I1) => (await fetch(`${base}/api/v1/finance/categories`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-tenant-id': tenant, ...headers }, body: JSON.stringify({ code: 'CSRF_X', name: 'x', direction: 'BOTH' }) })).status;
out.mutacaoSemTokenCsrf = await post({});
out.mutacaoComTokenErrado = await post({ 'x-xsrf-token': 'a'.repeat(64) });
// Formulário HTML de outro site: urlencoded não dispara preflight. O login aceita-o?
const form = await fetch(`${I1}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' }, body: `email=${encodeURIComponent('colaborador@demo.invalid')}&password=${encodeURIComponent(PW)}` });
out.loginPorFormularioDeOutroSite = { status: form.status, defineSessao: form.headers.getSetCookie().some((c) => c.includes('session')) };
const textPlain = await fetch(`${I1}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body: JSON.stringify({ email: 'colaborador@demo.invalid', password: PW }) });
out.loginTextPlainDeOutroSite = textPlain.status;
// Logout numa instância invalida a sessão na outra.
const lo = await fetch(`${I1}/api/v1/auth/logout`, { method: 'POST', headers: { cookie, 'x-xsrf-token': xsrf } });
out.logout = lo.status;
out.sessaoDepoisDoLogoutNaOutraInstancia = (await fetch(`${I2}/api/v1/auth/me`, { headers: { cookie } })).status;
console.log(JSON.stringify(out, null, 1));
