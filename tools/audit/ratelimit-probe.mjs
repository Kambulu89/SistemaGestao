// Sondagem do limitador de entradas contra as instâncias da app_audit (nunca a app). Sem alterar código.
import { PW } from './http.mjs';
const login = async (base, email, password, xff) => {
  const t0 = performance.now();
  const r = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(xff ? { 'x-forwarded-for': xff } : {}) },
    body: JSON.stringify({ email, password }),
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, code: body.error?.code ?? 'OK', message: body.error?.message, retry: r.headers.get('retry-after'), ms: Math.round(performance.now() - t0) };
};
const LB = 'http://127.0.0.1:3400', I1 = 'http://127.0.0.1:3401';
const out = {};
// 1. Bloqueio de conta alheia: 10 tentativas erradas de "outra pessoa" (IPs diferentes) e depois a palavra-passe certa.
const victim = 'aprovacao@demo.invalid';
const tries = [];
for (let i = 0; i < 10; i++) tries.push((await login(LB, victim, 'errada-' + i, `203.0.113.${i + 1}`)).status);
out.lockout = { tentativasErradas: tries, depoisComPalavraPasseCerta: await login(LB, victim, PW, '198.51.100.7') };
// 2. Enumeração: conta inexistente vs. palavra-passe errada (estado, código, mensagem, tempo).
out.enumeracao = {
  inexistente: await login(LB, 'nao-existe-xyz@demo.invalid', 'qualquer-coisa', '192.0.2.10'),
  palavraErrada: await login(LB, 'colaborador@demo.invalid', 'errada', '192.0.2.11'),
};
// 3. IP: o servidor usa o X-Forwarded-For? Mesmo email inexistente para não bloquear contas; 3 pedidos por IP falso.
const ipProbe = [];
for (const xff of ['10.9.9.1', '10.9.9.2']) ipProbe.push({ xff, direct: (await login(I1, `ip-${xff}@demo.invalid`, 'x', xff)).status });
out.xffDirectoNaInstancia = ipProbe;
// 4. Entrada legítima de outra conta continua a funcionar.
out.legitimo = await login(LB, 'admin@demo.invalid', PW, '198.51.100.8');
console.log(JSON.stringify(out, null, 1));
