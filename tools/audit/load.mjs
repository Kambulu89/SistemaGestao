// Carga controlada contra as instâncias da app_audit (nunca a app). Uso: node load.mjs <concorrência> <segundos>
import { execFileSync } from 'node:child_process';
import { I1, I2, session } from './http.mjs';
const conc = Number(process.argv[2] ?? 20);
const secs = Number(process.argv[3] ?? 30);
const sql = (q) => execFileSync('su', ['postgres', '-c', `psql -d postgres -Atc "${q}"`], { encoding: 'utf8' }).trim();
const pids = execFileSync('bash', ['-c', "pgrep -f 'node bin/server.js'"], { encoding: 'utf8' }).trim().split('\n');
const a = [await session(I1, 'admin@demo.invalid')];
a.push(a[0].on(I2));
const le = (await a[0].call('GET', 'organization/legal-entities'))[0].id;
const paths = [
  'finance/titles?limit=25',
  'finance/payments?limit=25',
  'finance/accounts',
  'sales/invoices?limit=25',
  'sales/fiscal/submissions?limit=25',
  `finance/titles/aging?legalEntityId=${le}`,
  'search?q=zzzz-sem-resultados',
  'search?q=Cliente',
  'audit-events?limit=25&offset=5000',
  'procurement/payables?limit=25',
  'inventory/products?limit=25',
];
const lat = [];
const byPath = {};
const errors = {};
let done = 0;
const until = Date.now() + secs * 1000;
const samples = [];
const sampler = setInterval(() => {
  try {
    const ps = execFileSync('ps', ['-o', 'pid=,%cpu=,rss=', '-p', pids.join(',')], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/));
    const conns = Number(sql("select count(*) from pg_stat_activity where datname = 'app_audit'"));
    const waiting = Number(sql("select count(*) from pg_stat_activity where datname = 'app_audit' and wait_event_type = 'Lock'"));
    samples.push({ cpu: ps.map((p) => Number(p[1])), rssMb: ps.map((p) => Math.round(Number(p[2]) / 1024)), conns, waiting });
  } catch {}
}, 1000);
async function worker(i) {
  while (Date.now() < until) {
    const p = paths[(i + done) % paths.length];
    const r = await a[done % 2].raw('GET', p).catch((e) => ({ status: 0, ms: 0, err: String(e) }));
    done++;
    lat.push(r.ms);
    (byPath[p] ??= []).push(r.ms);
    if (r.status !== 200) errors[`${r.status} ${p}`] = (errors[`${r.status} ${p}`] ?? 0) + 1;
  }
}
const t0 = Date.now();
await Promise.all(Array.from({ length: conc }, (_, i) => worker(i)));
clearInterval(sampler);
const dur = (Date.now() - t0) / 1000;
const pct = (arr, q) => {
  const s = [...arr].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]);
};
const nErr = Object.values(errors).reduce((x, y) => x + y, 0);
const out = {
  concorrencia: conc,
  duracaoS: Math.round(dur),
  pedidos: lat.length,
  porSegundo: Math.round(lat.length / dur),
  sucesso: `${(((lat.length - nErr) / lat.length) * 100).toFixed(2)}%`,
  erros: errors,
  ms: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), p99: pct(lat, 0.99), max: Math.round(Math.max(...lat)) },
  p95PorRota: Object.fromEntries(Object.entries(byPath).map(([k, v]) => [k, pct(v, 0.95)])),
  instancias: {
    cpuMax: samples.length ? samples[0].cpu.map((_, i) => Math.max(...samples.map((s) => s.cpu[i] ?? 0))) : null,
    rssMbMax: samples.length ? samples[0].rssMb.map((_, i) => Math.max(...samples.map((s) => s.rssMb[i] ?? 0))) : null,
  },
  ligacoesBaseMax: Math.max(0, ...samples.map((s) => s.conns)),
  esperaPorBloqueiosMax: Math.max(0, ...samples.map((s) => s.waiting)),
};
console.log(JSON.stringify(out, null, 1));
