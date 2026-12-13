// Apoio aos scripts E2E. Configuração só por variáveis de ambiente (ver e2e/.env.example); nada de credenciais aqui.
import { chromium, devices } from 'playwright';

const need = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`Defina ${name} (ver e2e/.env.example).`);
  return v;
};
export const BASE = need('E2E_BASE_URL').replace(/\/$/, '');
export const PASSWORD = need('E2E_PASSWORD');
// Protecção contra correr por engano contra um ambiente real: só endereços locais, salvo autorização explícita.
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) && process.env.E2E_ALLOW_REMOTE !== '1')
  throw new Error(`E2E_BASE_URL=${BASE} não é local; recusado (E2E_ALLOW_REMOTE=1 para forçar).`);
export { devices };

export async function start(out) {
  const browser = await chromium.launch();
  const results = [];
  const errors = [];
  const warnings = [];
  const pages = [];
  const newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && errors.push(m.text()));
    p.on('console', (m) => m.type() === 'warning' && /NG0\d+/.test(m.text()) && warnings.push(`${m.text().slice(0, 80)} @ ${p.url()}`));
    pages.push(p);
    return p;
  };
  const step = async (name, fn) => {
    try {
      await fn();
      results.push(`OK   ${name}`);
    } catch (e) {
      results.push(`FAIL ${name}: ${e.message.split('\n').slice(0, 4).join(' | ')}`);
      for (const [i, p] of pages.entries())
        await p.screenshot({ path: `${out}/fail-${results.length}-${i}.png`, fullPage: true }).catch(() => {});
    }
  };
  const finish = async () => {
    console.log(results.join('\n'));
    console.log('console errors:', errors.length ? errors.join('\n') : 'none');
    if (warnings.length) console.log('angular warnings:', warnings.join('\n'));
    await browser.close();
  };
  return { browser, newPage, step, finish };
}

export async function login(p, email) {
  await p.goto(`${BASE}/entrar`);
  await p.fill('#email', email);
  await p.fill('#password', PASSWORD);
  await p.click('button[type=submit]');
  await p.waitForURL(/\/empresas|\/painel/);
  if (p.url().includes('/empresas')) {
    await p.getByRole('button', { name: /DEMO|Demonstração/ }).first().click();
    await p.waitForURL(/\/painel/);
  }
}

export const apiOn = (p) => async (method, url, body) => {
  const r = await p.evaluate(
    async ({ method, url, body }) => {
      const xsrf = decodeURIComponent((document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1] || '');
      const r = await fetch(`/api/v1/${url}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-xsrf-token': xsrf, 'x-tenant-id': localStorage.getItem('sg.tenantId') },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { method, url, body },
  );
  if (r.status >= 300) throw new Error(`${method} ${url} → ${JSON.stringify(r)}`);
  return r.body?.data;
};

export const toastOn = (p) => async (re) => {
  await p.getByRole('status').filter({ hasText: re }).first().waitFor();
  for (const b of await p.getByRole('button', { name: 'Fechar aviso' }).all()) await b.click().catch(() => {});
};
export const confirmOn = (p) => async (label) => {
  await p.getByRole('dialog').getByText('Cancelar').waitFor();
  await p.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
};
export const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Entidade legal dos dados de demonstração (DEMO-SA). Os scripts não usam "a primeira da lista": a ordem muda com as
 * entidades que outros testes criam e os dados ficariam espalhados por entidades diferentes.
 */
export const demoEntity = async (api) => {
  const all = await api('GET', 'organization/legal-entities?limit=200');
  const le = all.find((x) => x.code === 'DEMO-SA');
  if (!le) throw new Error('Entidade DEMO-SA não encontrada (correr npm run seed:demo na base de testes).');
  return le;
};
/** Departamento da entidade indicada (nunca "o primeiro" da empresa, que pode ser de outra entidade). */
export const departmentOf = async (api, le) => {
  const d = (await api('GET', 'organization/departments?limit=200')).find((x) => x.legalEntityId === le.id);
  if (!d) throw new Error(`Sem departamento na entidade ${le.code}.`);
  return d;
};
