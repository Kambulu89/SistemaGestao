// Anexos entre instâncias (app_audit). Modo "partilhado": 3401/3402 com a MESMA ATTACHMENTS_DIR (volume partilhado);
// modo "separado": 3405/3406 com pastas diferentes (máquinas sem volume comum). Uso: node attachments-multi.mjs <modo>
import { PW } from './http.mjs';
const mode = process.argv[2] ?? 'partilhado';
const [A, B] = mode === 'separado' ? ['http://127.0.0.1:3405', 'http://127.0.0.1:3406'] : ['http://127.0.0.1:3401', 'http://127.0.0.1:3402'];
const lr = await fetch(`${A}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@demo.invalid', password: PW }) });
const cookies = lr.headers.getSetCookie().map((c) => c.split(';')[0]);
const cookie = cookies.join('; ');
const xsrf = decodeURIComponent(cookies.find((c) => c.startsWith('XSRF-TOKEN=')).split('=')[1]);
const tenant = (await (await fetch(`${A}/api/v1/auth/me`, { headers: { cookie } })).json()).data.tenants[0].id;
const h = { cookie, 'x-xsrf-token': xsrf, 'x-tenant-id': tenant };
const upload = async (base, name) => {
  const fd = new FormData();
  fd.set('subjectType', 'tenant_profile');
  fd.set('subjectId', tenant);
  fd.set('file', new Blob([`%PDF-1.4\n% ${name}\n`], { type: 'application/pdf' }), name);
  const r = await fetch(`${base}/api/v1/attachments`, { method: 'POST', headers: h, body: fd });
  return { status: r.status, id: (await r.json()).data?.id };
};
const get = async (base, id) => {
  const r = await fetch(`${base}/api/v1/attachments/${id}/content`, { headers: h });
  const t = await r.text();
  return { status: r.status, code: r.status === 200 ? 'OK' : JSON.parse(t).error.code };
};
const out = { modo: mode };
const x = await upload(A, 'carregado-em-A.pdf');
const y = await upload(B, 'carregado-em-B.pdf');
out.carregarAeDescarregarB = await get(B, x.id);
out.carregarBeDescarregarA = await get(A, y.id);
if (process.argv[3]) out.depoisDeReiniciar = { A: await get(A, process.argv[3]), B: await get(B, process.argv[3]) };
out.idParaReinicio = x.id;
const del = await fetch(`${B}/api/v1/attachments/${y.id}`, { method: 'DELETE', headers: h });
out.apagarEmB = del.status;
out.depoisDeApagadoEmA = await get(A, y.id);
out.inexistente = await get(A, '00000000-0000-4000-8000-000000000000');
console.log(JSON.stringify(out, null, 1));
