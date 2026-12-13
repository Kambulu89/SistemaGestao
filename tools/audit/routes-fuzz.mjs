// Auditoria automatizada das rotas (só app_audit; ids aleatórios ou dados descartáveis). Nenhuma resposta pode ser 500
// nem levar stack/SQL; sem sessão, tudo o que não é público dá 401. Uso: node routes-fuzz.mjs
import { readFileSync } from 'node:fs';
import { I1, session } from './http.mjs';
const routes = [];
for (const d of JSON.parse(readFileSync(new URL('./routes.json', import.meta.url), 'utf8')))
  for (const r of d.routes) for (const m of r.methods) if (m !== 'HEAD') routes.push({ m, p: r.pattern, mw: r.middleware.map(String) });
const PUBLIC = /\/(health|auth\/(login|password|invitations\/accept))$/;
const SKIP = /\/auth\/(logout|sessions|password)|\/auth\/login/;
const RID = '00000000-0000-4000-8000-00000000abcd';
const fill = (p, v) => p.replace(/:[a-zA-Z_]+/g, v);
const leaks = /(at \S+ \(|node_modules|SELECT |INSERT |UPDATE |relation "|stack)/i;
const bodies = [
  {},
  { extraCampoDesconhecido: 1, outro: [1, 2] },
  { __proto__: { polluted: true }, constructor: { prototype: { polluted: true } } },
  { name: { $gt: '' }, amount: -1, quantity: '-5', date: '2026-02-30', valueDate: 'ontem', id: null, items: 'não-lista', lines: [{}], email: 'x'.repeat(5000), expectedVersion: -3, code: '' },
  [1, 2, 3],
];
const found = { erros500: [], fugas: [], semSessao401: 0, semSessaoFalhas: [], pedidos: 0 };
const check = (label, r) => {
  found.pedidos++;
  if (r.status >= 500) found.erros500.push(`${r.status} ${label}`);
  if (leaks.test(r.text)) found.fugas.push(`${label}: ${r.text.slice(0, 120)}`);
};
// 1. Sem sessão.
for (const r of routes) {
  if (PUBLIC.test(r.p) || r.p === '/api/v1/health') continue;
  const res = await fetch(`${I1}${fill(r.p, RID)}`, { method: r.m, headers: { 'content-type': 'application/json' }, body: r.m === 'GET' || r.m === 'DELETE' ? undefined : '{}' });
  found.pedidos++;
  if (res.status === 401) found.semSessao401++;
  else found.semSessaoFalhas.push(`${res.status} ${r.m} ${r.p}`);
}
// 2. Administrador da empresa com payloads e ids inválidos.
const A = await session(I1, 'admin@demo.invalid');
const run = async (s, tag) => {
  for (const r of routes) {
    if (SKIP.test(r.p) || PUBLIC.test(r.p)) continue;
    const path = fill(r.p, RID);
    if (r.m === 'GET') {
      check(`${tag} GET ${r.p}`, await s.raw('GET', path));
      if (r.p.includes(':')) check(`${tag} GET ${r.p} (id inválido)`, await s.raw('GET', fill(r.p, 'nao-e-um-id%27%3B--')));
      check(`${tag} GET ${r.p} (query)`, await s.raw('GET', `${path.replace(/^\/api\/v1\//, '')}?limit=-1&offset=abc&sort=%27%3Bdrop&direction=x&q=${'%25'.repeat(50)}`.replace(/^/, '')));
    } else for (const b of bodies) check(`${tag} ${r.m} ${r.p} ${JSON.stringify(b).slice(0, 30)}`, await s.raw(r.m, path, b));
  }
};
// `raw` recebe o caminho sem o prefixo /api/v1/.
const strip = (s) => ({ raw: (m, p, b) => s.raw(m, p.replace(/^\/api\/v1\//, ''), b) });
await run(strip(A), 'admin');
// JSON malformado (corpo que não se lê).
for (const r of routes.filter((x) => x.m !== 'GET' && !SKIP.test(x.p) && !PUBLIC.test(x.p)).slice(0, 400)) {
  const res = await fetch(`${I1}${fill(r.p, RID)}`, { method: r.m, headers: { 'content-type': 'application/json', cookie: A.cookie ?? '' }, body: '{"a": ' });
  const text = await res.text();
  check(`JSON malformado ${r.m} ${r.p}`, { status: res.status, text });
}
// 3. Utilizador sem permissões de gestão.
const C = await session(I1, 'colaborador@demo.invalid');
await run(strip(C), 'colaborador');
console.log(JSON.stringify({ rotas: routes.length, ...found, erros500: found.erros500.slice(0, 40), fugas: found.fugas.slice(0, 20), semSessaoFalhas: found.semSessaoFalhas.slice(0, 20), totalErros500: found.erros500.length, totalFugas: found.fugas.length }, null, 1));
