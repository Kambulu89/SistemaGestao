// Acessibilidade objectiva (axe-core + teclado) nas telas principais, contra o frontend local da app_audit.
// Uso: AXE_PATH=<caminho de axe.min.js> E2E_BASE_URL=http://localhost:4300 E2E_PASSWORD=… node tools/audit/a11y.mjs
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
const BASE = process.env.E2E_BASE_URL;
const AXE = readFileSync(process.env.AXE_PATH, 'utf8');
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
const results = [];
const audit = async (label) => {
  await page.waitForLoadState('networkidle');
  await page.addScriptTag({ content: AXE });
  const r = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, exemplo: v.nodes[0]?.target?.join(' ') }));
  });
  results.push({ ecra: label, violacoes: r });
};
// Login: teclado (Tab percorre os campos e o botão com foco visível).
await page.goto(`${BASE}/entrar`);
await audit('entrar');
const focus = [];
for (let i = 0; i < 4; i++) {
  await page.keyboard.press('Tab');
  focus.push(await page.evaluate(() => {
    const el = document.activeElement;
    const s = getComputedStyle(el);
    return `${el.tagName.toLowerCase()}${el.getAttribute('type') ? '[' + el.getAttribute('type') + ']' : ''} foco:${s.outlineStyle !== 'none' || s.boxShadow !== 'none' ? 'visível' : 'INVISÍVEL'}`;
  }));
}
results.push({ ecra: 'entrar (teclado)', ordemDoFoco: focus });
// Erro acessível: palavra-passe errada (o botão fica desactivado com o formulário vazio).
await page.fill('input[type=email]', 'colaborador@demo.invalid');
await page.fill('input[type=password]', 'errada-para-a-auditoria');
await page.getByRole('button', { name: 'Entrar' }).click();
await page.getByRole('alert').first().waitFor().catch(() => {});
await audit('entrar (com erro)');
await page.fill('input[type=email]', 'admin@demo.invalid');
await page.fill('input[type=password]', process.env.E2E_PASSWORD);
await page.keyboard.press('Enter');
await page.waitForURL(/painel|empresas/);
for (const [label, url] of [
  ['painel', '/painel'],
  ['lista de pagamentos', '/financas/pagamentos'],
  ['lista de facturas', '/vendas/facturas'],
  ['lista de obrigações', '/compras/obrigacoes'],
  ['carteira de títulos', '/financas/titulos'],
  ['novo pagamento (formulário)', '/financas/pagamentos/novo?direction=IN'],
  ['extractos', '/financas/extractos'],
  ['colaboradores', '/rh/colaboradores'],
]) {
  await page.goto(`${BASE}${url}`);
  await audit(label);
}
// Ficha e diálogo modal: primeiro lote de pagamento, se houver.
await page.goto(`${BASE}/financas/lotes`);
const link = page.getByTestId('fb-link').first();
if (await link.count()) {
  await link.click();
  await page.waitForURL(/\/financas\/lotes\/[0-9a-f-]{36}$/);
  await audit('ficha de lote');
}
// Formulário com erro de validação do servidor (gravar vazio).
await page.goto(`${BASE}/financas/lotes/novo`);
await page.getByRole('button', { name: 'Criar rascunho' }).click();
await page.waitForTimeout(800);
await audit('novo lote com erros');
// Diálogo modal: confirmação de terminar sessão ou paleta (Ctrl+K).
await page.keyboard.press('Control+k');
await page.getByRole('dialog').first().waitFor({ timeout: 3000 }).catch(() => {});
await audit('paleta de comandos (diálogo)');
const trapped = await page.evaluate(() => !!document.activeElement?.closest('dialog,[role=dialog]'));
results.push({ ecra: 'paleta (foco dentro do diálogo)', focoNoDialogo: trapped });
await browser.close();
console.log(JSON.stringify(results, null, 1));
