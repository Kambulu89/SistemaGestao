# Auditoria técnica independente (2026-12)

Base: `7fb4c05` (branch `claude/pensive-clarke-5gm075`). Commits locais da auditoria: `29bb9cc`, `51538cc`, `e7aa34e`,
`f0f158c`, `89da77d`, `a23223c` (e o deste relatório). **Nenhum push, PR ou deploy.**

Conclusão: **auditoria parcialmente concluída**, com os riscos e as limitações da secção 7 pendentes.

## 1. Resumo executivo

Encontrados e corrigidos 7 defeitos reais, todos reproduzidos antes da correcção por um teste que falhava:

| #   | Defeito                                                                               | Severidade |
| --- | ------------------------------------------------------------------------------------- | ---------- |
| D1  | SQL e textos técnicos gravados e mostrados como motivo de falha (6 sítios)            | MÉDIO      |
| D2  | Consultar a carteira de títulos bloqueava linhas (p95 1 350 ms, 17 sessões em espera) | MÉDIO      |
| D3  | Paginação com empates: registos repetidos e em falta entre páginas (25 listagens)     | MÉDIO      |
| D4  | CSRF no login (formulário de outro site criava sessão)                                | MÉDIO      |
| D5  | Autocomplete reabria a lista com resultados velhos e pesquisava depois de destruído   | BAIXO      |
| D6  | Pesquisa global: Escape ou abrir um resultado não cancelava a pesquisa à espera       | BAIXO      |
| D7  | Paleta de comandos: resposta de um texto anterior ainda contava                       | BAIXO      |

Confirmados e **não alterados** (decisão de negócio ou de infraestrutura): bloqueio da entrada de outra pessoa pelo
limitador por email (R1), anexos em disco local incompatíveis com várias máquinas (R2), IP do cliente atrás de um
balanceador remoto (R3, agora configurável).

Provado sem defeito: isolamento entre empresas nas 61 rotas que a matriz não cobria; as 4 tabelas de tenant sem RLS;
idempotência e ausência de duplicação financeira e fiscal entre **dois processos** do backend; CORS; CSRF nas rotas
autenticadas; logout entre instâncias; enumeração de contas no login.

## 2. Arquitectura e ambiente de teste

Arquitectura descrita no diagnóstico inicial (AdonisJS 7 + PostgreSQL 16 com RLS forçada e conta de runtime sem
BYPASSRLS; Angular 22; sessão opaca em cookie HttpOnly + CSRF de dupla submissão; filas na base com
`FOR UPDATE SKIP LOCKED`; sem Redis nem cache; comandos manuais em vez de agendador).

Bases usadas, sempre explícitas:

| Base        | Uso                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_test`  | suites Japa (`npm test`, com `DB_DATABASE` removida do ambiente para o `.env.test` mandar)                                                                            |
| `app_audit` | criada nesta auditoria: E2E, concorrência, carga, segurança, experiências destrutivas controladas                                                                     |
| `app`       | **não usada**. Totais iguais no início e no fim (1 tenant, 3 contas, 347 submissões fiscais, 11 047 eventos de auditoria) e contadores de escrita a 0 entre reinícios |

Montagem: backend **compilado** (não o servidor de desenvolvimento, que reinicia com alterações), **duas instâncias**
(3401, 3402) contra `app_audit` atrás de um balanceador round-robin (3400) que acrescenta `X-Forwarded-For`; frontend em
4300 com proxy para o balanceador. Ferramentas em `tools/audit/`.

## 3. Comandos e testes executados (resultados reais)

| Verificação                                                  | Resultado                                                                                                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrações em `app_audit`: aplicar, reverter as 70, reaplicar | sem erros; após reverter só ficam as 2 tabelas do framework                                                                                                |
| Backend lint, formatação, tipos, build                       | sem erros                                                                                                                                                  |
| Backend testes (início → fim)                                | 472 → **485 passados**                                                                                                                                     |
| Frontend lint, formatação, build                             | sem erros                                                                                                                                                  |
| Frontend testes (início → fim)                               | 232 → **236 passados**                                                                                                                                     |
| E2E (28 scripts recuperados, 2 instâncias)                   | referência 27/28 (imagem do p0909 por copiar); final **28/28, 180 passos**                                                                                 |
| Concorrência entre processos (S1–S6)                         | 6/6 sem defeito                                                                                                                                            |
| Carga controlada                                             | secção 5                                                                                                                                                   |
| `npm audit`                                                  | frontend: 0 em produção; backend: 1 crítica e 2 moderadas só via `@adonisjs/assembler` (ferramenta de build declarada em produção; a crítica é só Windows) |

## 4. Defeitos, causa, correcção e testes

**D1 — erros técnicos expostos (MÉDIO, `51538cc`).** Um erro inesperado na contabilização gravava o texto SQL completo
(`insert into posting_events (…) values ($1, …)`) no motivo do evento, devolvido pela API e mostrado no ecrã; o mesmo
padrão nas pontes de vendas, compras, inventário, na facturação recorrente e na fila fiscal. Causa: `String(error.message)`
para qualquer excepção. Correcção: `app/shared/failure_reason.ts` (recusas de negócio mantêm a mensagem; o resto vai só
para o log, com stack, e quem usa vê uma mensagem segura com a referência do pedido). Testes:
`internal_errors.spec.ts`, caso fiscal em `sales_fiscal_integration.spec.ts` (ambos falham sem a correcção, provocados
por um gatilho que falha com texto interno), `failure_reason.spec.ts`.

**D2 — carteira de títulos (MÉDIO, `f0f158c`).** Cada consulta sincronizava com `insert … on conflict do update … where`,
que bloqueia a linha mesmo sem mudanças. Correcção: ler sem bloqueio e só escrever o novo ou alterado. Teste: com outra
transacção a segurar um título, a consulta responde (antes ficava à espera). Carga antes/depois na secção 5.

**D3 — paginação com empates (MÉDIO, `89da77d`).** Linhas da mesma transacção partilham `created_at`; a ordenação com
`LIMIT/OFFSET` não é estável: 40 lotes paginados de 5 em 5 davam 2 repetidos e 2 em falta. Analisadas as 42 listagens;
as 25 com chaves não únicas ganharam o id como último critério (a ordem visível não muda). Teste:
`pagination_ties.spec.ts`.

**D4 — CSRF no login (MÉDIO, `a23223c`).** Um formulário urlencoded de outro site não passa pelo preflight e o login
respondia 200 com cookie de sessão. Correcção: login, recuperação, redefinição e aceitar convite só aceitam JSON (415).
Teste: `login_csrf.spec.ts` (200 antes, recusado depois); verificado nas instâncias reais (formulário e `text/plain` →
415, JSON → 200).

**D5–D7 — pesquisas com espera no frontend (BAIXO, `e7aa34e`).** Temporizadores e respostas em curso não eram anulados ao
sair, escolher, cancelar, encurtar o texto ou destruir o componente. Correcção: anulação do temporizador e do contador de
sequência. Testes em `components.spec.ts` e `global-search.spec.ts`, que falhavam antes.

**Também alterado (sem defeito confirmado, risco de configuração):** `TRUSTED_PROXIES` opcional (por omissão `loopback`,
o comportamento anterior; recusa "confiar em todos"). Testes em `trusted_proxies.spec.ts` e verificação em instância.

**Testes novos sem correcção de produto (protecções):** teste de arquitectura que só deixa os ficheiros auditados usar as
4 tabelas de tenant sem RLS; teste de que as excepções de funcionalidades de uma empresa nunca aparecem a outra; as 61
rotas fora da matriz de isolamento, com ids reais de A e impressão digital de todas as tabelas de A (nada muda).

## 5. Concorrência e carga (duas instâncias, `app_audit`)

| Cenário                                                                 | Resultado                                                            |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| S1 confirmar o mesmo movimento nas 2 instâncias                         | 200 + 409; saldo move uma vez                                        |
| S2 registar o mesmo pagamento (mesma chave)                             | um registo, a mesma resposta nas duas                                |
| S3 executar o mesmo pagamento                                           | 200 + 409; 1 recibo, 1 movimento, 1 evento contabilístico            |
| S4 dois pagamentos do total da mesma factura                            | 200 + 409 `OVER_PAYMENT`; sem sobrepagamento                         |
| S5 fila fiscal com 30 documentos, 8 execuções em 2 instâncias + comando | cada documento enviado uma vez (30 pedidos/30 chaves); todos aceites |
| S6 comando `fiscal:process` sobreposto às instâncias (60 documentos)    | sem envios duplicados; o comando processou os 60                     |

Carga (leituras reais misturadas; `ps` dá a CPU média desde o arranque, por isso é indicativa):

| Concorrência / 30 s | Pedidos | p50    | p95      | p99      | Sucesso | Esperas por bloqueio | Ligações à base     |
| ------------------- | ------- | ------ | -------- | -------- | ------- | -------------------- | ------------------- |
| 20, antes de D2     | 2 373   | 28 ms  | 1 173 ms | 1 350 ms | 100 %   | até 17               | 20                  |
| 20, depois de D2    | 8 896   | 52 ms  | 186 ms   | 249 ms   | 100 %   | 0                    | 20                  |
| 50, depois de D2    | 9 655   | 145 ms | 321 ms   | 409 ms   | 100 %   | 0                    | 20 (limite do pool) |

Memória por instância até ~330 MB. O gargalo seguinte é o pool de 10 ligações por instância. 30 entradas simultâneas da
mesma conta, todas com a palavra-passe certa: 20 × 200 e 10 × 429 (ver R1).

## 6. E2E

Os 28 scripts originais recuperados (9.2–11.5) estão em `e2e/`, configurados por ambiente e só locais. Corrida de
referência: 27/28; o p0909 falhou porque a imagem de evidência não tinha sido copiada (corrigido; passa 6/6). Numa
corrida posterior o contentor reiniciou durante o p0905; repetido sozinho passou 6/6. Corrida final completa (código
final, duas instâncias, `app_audit`): **28/28 scripts, 180 passos OK, 0 falhas, 0 erros de consola, 0 avisos do
Angular**; o balanceador repartiu 2 216 pedidos por cada instância.

Os scripts dos Prompts 03 a 9.1 **perderam-se** e **não foram reconstruídos** nesta auditoria.

## 7. Riscos pendentes e decisões necessárias

- **R1 — limitador por email (decisão de negócio, não alterado).** Reproduzido: 10 tentativas erradas (de 10 IPs
  diferentes) bloqueiam a entrada da vítima durante 15 min, mesmo com a palavra-passe certa; e entradas legítimas
  simultâneas da mesma conta recebem 429. Sem enumeração (mesma resposta e tempo semelhante para conta inexistente).
  Opções: (a) manter (protege contra força bruta, permite bloqueio dirigido); (b) contar só falhas por (email + IP) e
  manter um tecto alto por email com atrasos crescentes; (c) após o limite, exigir um passo extra (código por email) em
  vez de bloquear. Recomendação: (b), por preservar a protecção contra força bruta distribuída sem permitir bloquear
  alguém com 10 pedidos. Correcção técnica possível sem mudar a política: verificar o limite **depois** de contar só as
  falhas, para entradas certas e simultâneas não se bloquearem entre si.
- **R2 — anexos em disco local (infraestrutura, ALTO com várias máquinas).** Demonstrado: anexo carregado numa instância
  aparece na lista da outra mas descarrega 404. Com uma só máquina (ou um volume partilhado) não há problema. Proposta:
  armazenamento partilhado (compatível com S3 ou volume de rede) atrás da interface `local_storage`.
- **R3 — IP atrás de balanceador remoto.** Por omissão só a própria máquina é proxy de confiança; atrás de um balanceador
  noutra máquina, defina `TRUSTED_PROXIES` com o endereço dele, senão todos os clientes partilham um IP e o limite por IP
  (100/15 min) passa a ser da empresa toda. Valor de produção por decidir.
- **R4 — CI não corre neste branch** (só `main` e PR). Nada do Prompt 10 e 11 passou no CI.
- **R5 — dependências:** actualizar `typescript-eslint`/`minimatch` e mover `@adonisjs/assembler` para desenvolvimento.
- **R6 — `README.md` desactualizado** (descreve só o Prompt 03).

## 8. Não verificado (e porquê)

- Testes de browser dos Prompts 03 a 9.1 (perdidos; cobertos só por testes de backend/frontend).
- Sondagem sistemática das 827 rotas com entradas malformadas e limites (feita só nas rotas e fluxos acima).
- Reconstrução formal das máquinas de estados de todas as entidades (fase 5): confiou-se nos gatilhos da base e nos
  testes existentes; não foi documentado entidade a entidade.
- Auditoria completa da qualidade dos 485 testes (fase 8): só os testes novos foram provados por falha antes da correcção.
- Acessibilidade além do teste de contraste existente e das verificações de telemóvel dos E2E (sem axe nem leitor de ecrã).
- Instalação limpa (`npm ci`) — usadas as dependências instaladas.
- Carga com volumes de produção, várias máquinas reais e métricas de CPU por intervalo.
- Fornecedor fiscal real (só o simulador local; o adaptador oficial continua bloqueado sem especificação).
