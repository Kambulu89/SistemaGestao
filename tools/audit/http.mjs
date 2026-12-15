// Cliente HTTP para os testes de concorrência e carga da auditoria (só app_audit, instâncias locais).
export const PW = process.env.AUDIT_PASSWORD ?? '';
if (!PW) throw new Error('Defina AUDIT_PASSWORD (a DEMO_PASSWORD das contas @demo.invalid da base de auditoria).');
export const I1 = 'http://127.0.0.1:3401';
export const I2 = 'http://127.0.0.1:3402';

/**
 * Guarda: estas ferramentas só correm com as instâncias de auditoria (app_audit). Se houver qualquer ligação da conta
 * da aplicação à base de desenvolvimento `app` (um servidor de desenvolvimento a correr), recusa: as portas podiam
 * pertencer-lhe e os pedidos escreveriam na `app`.
 */
import { execFileSync } from 'node:child_process';
const toApp = execFileSync('su', ['postgres', '-c', "psql -d postgres -Atc \"select count(*) from pg_stat_activity where usename = 'app' and datname = 'app'\""], { encoding: 'utf8' }).trim();
if (toApp !== '0') throw new Error(`RECUSADO: há ${toApp} ligação(ões) da aplicação à base de desenvolvimento app.`);

/** Sessão numa instância: entra, escolhe a empresa DEMO e devolve `call(method, path, body)` e `on(outraInstância)`. */
export async function session(base, email, password = PW) {
  const r = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (r.status !== 200) throw new Error(`login ${email} ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie().map((c) => c.split(';')[0]);
  const cookie = cookies.join('; ');
  const xsrf = decodeURIComponent(cookies.find((c) => c.startsWith('XSRF-TOKEN='))?.split('=')[1] ?? '');
  const raw = async (b, method, path, body, tenantId) => {
    const t0 = performance.now();
    const res = await fetch(`${b}/api/v1/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie, 'x-xsrf-token': xsrf, ...(tenantId ? { 'x-tenant-id': tenantId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, body: json, text, ms: performance.now() - t0 };
  };
  const me = await raw(base, 'GET', 'auth/me');
  const tenants = me.body?.data?.tenants ?? [];
  const tenantId = (tenants.find((t) => t.code === 'DEMO') ?? tenants[0])?.id;
  if (!tenantId) throw new Error(`sem empresa para ${email}: ${me.text.slice(0, 200)}`);
  const make = (b) => ({
    tenantId,
    raw: (method, path, body) => raw(b, method, path, body, tenantId),
    async call(method, path, body, expect) {
      const r = await raw(b, method, path, body, tenantId);
      if (expect && r.status !== expect) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 400)}`);
      return r.body?.data;
    },
    on: (other) => make(other),
  });
  return make(base);
}
