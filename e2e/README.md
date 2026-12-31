# Testes de browser (E2E)

Scripts Playwright que percorrem os fluxos reais no browser contra uma instância **local** com os dados de demonstração
(`npm run seed:demo`). Cada script imprime `OK`/`FAIL` por passo e os erros da consola do browser.

## Proveniência

| Ficheiros                    | Origem                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `p0902.mjs` … `p0911.mjs`    | **Originais recuperados** (Prompt 09, blocos 9.2 a 9.11), escritos durante cada bloco.     |
| `p1001.mjs` … `p1013.mjs`    | **Originais recuperados** (Prompt 10, blocos 10.1 a 10.13).                                |
| `p1101.mjs` … `p1105.mjs`    | **Originais recuperados** (Prompt 11, blocos 11.1 a 11.5).                                 |
| `p1106.mjs`                  | Escrito com o bloco 11.6 (conciliação bancária).                                           |
| `p1107.mjs`                  | Escrito com o bloco 11.7a (estorno de pagamentos executados).                              |
| `p1108.mjs`                  | Escrito com o bloco 11.7b (reembolsos ao cliente pagos pelas Finanças).                    |
| `p1109.mjs`                  | Escrito com o bloco 11.7c (adiantamentos a fornecedores).                                  |
| `p1110.mjs`                  | Escrito com o bloco 11.8 (crédito e cobrança).                                             |
| `p1111.mjs`                  | Escrito com o bloco 11.9a (orçamentos: modelo e ciclo).                                    |
| `p1112.mjs`                  | Escrito com o bloco 11.9b (execução e reconciliação do orçamento).                         |
| `p1113.mjs`                  | Escrito com o bloco 11.9c (controlo das Compras pelo orçamento).                           |
| `p1114.mjs`                  | Escrito com o bloco 11.10a (previsão de tesouraria base).                                  |
| `p1115.mjs`                  | Escrito com o bloco 11.10b (cenários e versões publicadas da previsão).                    |
| `p1116.mjs`                  | Escrito com o bloco 11.10c (previsto vs real, saldo mínimo e CSV da previsão).             |
| `p1117.mjs`                  | Retenções na fonte nas vendas e nas compras (D-092).                                       |
| `p1118.mjs`                  | Conta corrente de clientes e fornecedores (D-093).                                         |
| `lib.mjs`                    | Original, alterado na auditoria: configuração só por variáveis de ambiente e só local.    |
| `fixtures/bomba-partida.png` | Original (imagem de evidência de 8×8 usada pelo `p0909`).                                  |

Alterações aos originais, ambas na verificação geral de 2026-12 e justificadas em
`docs/reports/verificacao-geral-2026-12.md`:

- `p0910`: pesquisa a obrigação em vez de contar com a primeira página da lista (dependia do volume de dados);
- `p1009`: processa a fila de novo enquanto o ecrã disser que ainda há documentos por processar.

Alteração no bloco 11.9c (D-088, justificada em `docs/reports/prompt-11.md`):

- `p0910`: a verba deixou de se criar no ecrã das Compras (agora só de leitura); o script usa uma entidade própria com
  um orçamento activo das Finanças, verifica a recusa "Passa o orçamento" e lê os valores na execução do orçamento
  (a factura de bens em stock não é gasto: D1a).

Os scripts dos **Prompts 03 a 9.1 perderam-se** com reinícios do contentor em sessões anteriores e **não foram
recriados aqui**. Esses fluxos estão cobertos pelos testes funcionais do backend e unitários do frontend, mas não por
testes de browser; a situação de cada um está no relatório da auditoria.

## Executar

1. Uma base **só para testes** (nunca a de desenvolvimento nem a de produção) com as migrações, os catálogos, os dados de
   demonstração e `node ace platform:admin --email=admin@demo.invalid` (os scripts ligam funcionalidades pela API da
   plataforma).
2. O backend e o frontend a correr contra essa base.
3. `cp e2e/.env.example e2e/.env` e preencher `E2E_BASE_URL` (URL do frontend) e `E2E_PASSWORD` (a `DEMO_PASSWORD`).
4. `bash e2e/run-all.sh` (todos) ou `bash e2e/run-all.sh p0909 p1105` (alguns). Os resultados ficam em `e2e/out/`.

Os scripts recusam um `E2E_BASE_URL` que não seja `localhost`/`127.0.0.1` (salvo `E2E_ALLOW_REMOTE=1`). Criam dados em
cada execução (com sufixos aleatórios) e não os apagam: por isso nunca devem correr contra uma base com dados reais.
O Playwright usado é o 1.63.0 (`e2e/package.json`).
