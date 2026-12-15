// Limitador de entradas (D-079) entre DUAS instâncias (app_audit). Os pedidos alternam 3401/3402: contadores e cookie de
// dispositivo têm de valer nas duas. Bloqueia temporariamente contas de demonstração: limpe rate_limit_counters na
// app_audit depois. Uso: AUDIT_PASSWORD=… node ratelimit-probe.mjs
import { I1, I2, PW } from './http.mjs';
const inst = [I1, I2];
let n = 0;
const login = async (email, password, ip, cookie) => {
  const r = await fetch(`${inst[n++ % 2]}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ email, password }),
  });
  const body = await r.json().catch(() => ({}));
  const device = r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('sg_device='));
  return { status: r.status, code: body.error?.code ?? 'OK', message: body.error?.message ?? '', device };
};
const out = {};
const victim = 'aprovacao@demo.invalid';
const fails = [];
for (let i = 1; i <= 10; i++) fails.push((await login(victim, 'errada', `203.0.113.${i}`)).status);
out.vitimaDepoisDe10FalhasDeTerceiros = { falhas: fails, vitimaNoutroIp: (await login(victim, PW, '198.51.100.7')).status };
const sim = await Promise.all(Array.from({ length: 25 }, (_, i) => login('colaborador@demo.invalid', PW, `198.51.100.${50 + i}`)));
out.entradasCertasSimultaneas = Object.entries(sim.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {}));
const pair = [];
for (let i = 0; i < 7; i++) pair.push((await login('colaborador@demo.invalid', 'errada', '203.0.113.90')).status);
out.parBloqueadoEntreInstancias = pair;
const first = await login('admin@demo.invalid', PW, '198.51.100.20');
for (let i = 1; i <= 20; i++) await login('admin@demo.invalid', 'errada', `203.0.113.${100 + i}`);
out.ataqueDistribuido = {
  ipNovoSemDispositivo: (await login('admin@demo.invalid', PW, '198.51.100.21')).status,
  comDispositivoConhecido: (await login('admin@demo.invalid', PW, '198.51.100.22', first.device)).status,
};
const seq = async (email, ip) => {
  const r = [];
  for (let i = 0; i < 6; i++) r.push(await login(email, 'errada', ip));
  return r.map((x) => `${x.status} ${x.code} ${x.message}`);
};
const a = await seq(victim, '203.0.113.200');
const b = await seq('nao-existe@demo.invalid', '203.0.113.201');
out.semEnumeracao = JSON.stringify(a) === JSON.stringify(b) ? 'respostas iguais' : { existente: a, inexistente: b };
console.log(JSON.stringify(out, null, 1));
