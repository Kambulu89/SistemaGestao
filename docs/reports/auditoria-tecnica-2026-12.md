# Auditoria técnica independente (2026-12)

Base: `7fb4c05` (branch `claude/pensive-clarke-5gm075`). Commits locais da auditoria: `29bb9cc`, `51538cc`, `e7aa34e`,
`f0f158c`, `89da77d`, `a23223c` (e o deste relatório). **Nenhum push, PR ou deploy.**

Conclusão (actualizada na segunda fase, secção 9): **auditoria parcialmente concluída**, com os riscos e as decisões
pendentes da secção 9.8.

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

- **R1 — limitador por email.** Corrigido na segunda fase (D-079, secção 9.1).
- **R2 — anexos em disco local (infraestrutura, ALTO com várias máquinas).** Demonstrado: anexo carregado numa instância
  aparece na lista da outra mas descarrega 404. Com uma só máquina (ou um volume partilhado) não há problema. Proposta:
  armazenamento partilhado (compatível com S3 ou volume de rede) atrás da interface `local_storage`.
- **R3 — IP atrás de balanceador remoto.** Por omissão só a própria máquina é proxy de confiança; atrás de um balanceador
  noutra máquina, defina `TRUSTED_PROXIES` com o endereço dele, senão todos os clientes partilham um IP e o limite por IP
  (100/15 min) passa a ser da empresa toda. Valor de produção por decidir.
- **R4 — CI não corre neste branch** (só `main` e PR). Nada do Prompt 10 e 11 passou no CI.
- **R5 — dependências:** actualizar `typescript-eslint`/`minimatch`. **Correcção da segunda fase:** o `@adonisjs/assembler`
  já está em `devDependencies`; entra em produção como dependência do próprio `@adonisjs/core` (secção 9.4).
- **R6 — `README.md` desactualizado.** Corrigido na segunda fase.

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

## 9. Segunda fase: revisão final e correcção dos riscos pendentes

Sem push, PR, deploy nem alteração da `app` (totais iguais do princípio ao fim; contadores de escrita a 0 em todos os
controlos). Commits locais da segunda fase: `987db8b`, `1df8dc7`, `08451e9`, `229906d`, `fd96125`, `e28c08a`, `f32d25c`,
`dd13947` e o deste relatório.

### 9.1 Limitador de entradas (D-079) — corrigido

Defeito reproduzido antes da correcção: 7 de 9 testes novos falham na versão anterior (vítima bloqueada por 10 falhas
de terceiros; 25 entradas certas simultâneas recebiam 429). Política nova: só falhas contam; IP 100, email+IP 5, email 20
por 15 min; o limite por email não se aplica ao browser com marca de dispositivo conhecido (cookie HttpOnly assinado e
ligado ao email); atrasos progressivos de 200 ms a 2 s nas falhas do mesmo par; respostas iguais para conta inexistente;
registo só com hashes. Testes: `login_rate_limit.spec.ts` (9), `login_policy.spec.ts` (3, incluindo IP com proxy de
confiança e sem ele). Entre duas instâncias (`tools/audit/ratelimit-probe.mjs`): vítima entra (200) depois de 10 falhas
de terceiros; 25 entradas certas simultâneas → 25 × 200; par bloqueado ao 6.º pedido com contadores partilhados; ataque
distribuído: browser novo 429, dispositivo conhecido (cookie emitido pela outra instância) 200; sem enumeração.

### 9.2 Anexos com várias instâncias (D-080) — parcialmente resolvido; implantação pendente

A arquitectura de produção não está definida no repositório (não há Dockerfile da aplicação, orquestração, balanceador
nem armazenamento de objectos). Opções e impacto em D-080. Feito: anexo registado sem ficheiro → `503
ATTACHMENT_UNAVAILABLE` (antes 404 enganador); armazenamento ilegível → `503 ATTACHMENT_STORAGE_UNAVAILABLE`; conteúdo
alterado → `500 INTEGRITY_ERROR`; todos registados no log (teste que falhava antes). Entre instâncias:

| Cenário                                                    | Volume partilhado (3401/3402) | Pastas separadas (3405/3406) |
| ---------------------------------------------------------- | ----------------------------- | ---------------------------- |
| Carregar em A, descarregar em B / carregar em B, em A      | 200 / 200                     | 503 / 503 (registado)        |
| Depois de reiniciar as instâncias                          | 200 nas duas                  | —                            |
| Apagar em B, descarregar em A                              | 404                           | 404 (ficheiro órfão em A)    |
| Anexo inexistente                                          | 404                           | 404                          |

Acesso de outra empresa: 404 (matriz de isolamento). S3 não implementado (dependência nova e serviço inexistente aqui).

### 9.3 Proxies de confiança — documentado; valor de produção pendente

`README.md` e `.env.example` com exemplos (desenvolvimento: vazio; proxy local: `loopback`; sub-rede interna:
`loopback, 10.0.4.0/24`) e o alerta contra `*`, `0.0.0.0/0`, `::/0` e `true` (a API recusa arrancar). Só se aceita
`X-Forwarded-For` de proxies da lista; o cabeçalho enviado directamente por um cliente é ignorado; com o balanceador
fora da lista todos os clientes partilham o IP dele (testes unitários e instância real). **Informação que o
administrador tem de fornecer:** o endereço ou a sub-rede de onde o proxy/balanceador de produção liga à API e se ele
acrescenta o IP do cliente ao `X-Forwarded-For`.

### 9.4 Revisão dos commits e instalação limpa

- Sem segredos (a palavra-passe da auditoria não aparece no histórico), sem `.env` versionado, sem caminhos locais, sem
  migrações nem lockfiles alterados; nova dependência só `e2e/package.json` (Playwright 1.63.0, desenvolvimento).
- Corrigido na revisão (`08451e9`): esperas fixas frágeis nos E2E (séries e medições no telemóvel); as ferramentas de
  auditoria passam a recusar correr com qualquer ligação da aplicação à base `app`; `tools/audit/.gitignore`. Na
  verificação final (`f32d25c`): 18 scripts usavam "a primeira entidade" da empresa e falhavam com dados acumulados.
- `npm ci` numa cópia limpa do `HEAD` (`git archive`, sem tocar no repositório): backend e frontend instalam sem erros;
  lint, formatação, tipos, builds, testes unitários do backend (220) e testes do frontend (236) passam.
- `npm audit --omit=dev`: frontend 0; backend 1 crítica (cross-spawn, só Windows) e 2 moderadas, todas trazidas pelo
  `@adonisjs/assembler` **como dependência do `@adonisjs/core`** (o projecto já o tem só em `devDependencies`; a
  conclusão contrária da primeira fase estava errada).

- **Defeito do produto desmascarado pela correcção dos E2E (`dd13947`, BAIXO/UX):** ao registar uma promessa ou um
  contacto de cobrança, a entidade vinha pré-escolhida como a primeira da lista; com várias entidades podia não ter
  nenhuma factura do cliente e o diálogo mostrava a lista vazia. Agora pré-escolhe a primeira entidade gerida onde o
  cliente tem dívida. Reproduzido pelo p1010 (falhava) e coberto por teste unitário; p1010 6/6 depois.

### 9.5 Auditoria automatizada das rotas (`tools/audit/routes-fuzz.mjs`)

827 rotas, 7 762 pedidos à `app_audit`. Sem sessão: as 822 rotas não públicas dão 401. Payloads vazios, com campos
extra, tipos errados, nulos, negativos, datas impossíveis, textos de 5 000 caracteres, poluição de protótipo, listas e
JSON malformado, ids e parâmetros de consulta inválidos, administrador e utilizador sem permissões: **um** 500 encontrado
e corrigido (`fd96125`: classe de activos sem entidade válida → 422) e nenhuma resposta com stack ou SQL. Limitação: com
ids aleatórios, as rotas de actualização respondem 404 antes de validar o corpo; a validação foi exercida a fundo nas
rotas de criação.

### 9.6 Máquinas de estados

`docs/reports/maquinas-de-estado.md`: finanças, vendas e fiscal, compras; estados e transições confirmados nas
restrições da base e nos gatilhos. Decisões pendentes: data dos pagamentos de um lote, estorno de pagamentos executados
(11.7), alerta para submissões fiscais falhadas, ficheiros órfãos sem volume partilhado.

### 9.7 Acessibilidade (`tools/audit/a11y.mjs`)

axe-core 4.10.3, regras WCAG 2.0/2.1 A e AA: **0 violações** em 12 ecrãs (entrar, entrar com erro, painel, pagamentos,
facturas, obrigações, carteira, novo pagamento, extractos, colaboradores, novo lote com erros de validação, paleta de
comandos). Teclado no login: email → palavra-passe → "Esqueci-me" com foco visível (o botão desactivado não recebe foco);
o foco entra no diálogo da paleta. Não testado: leitores de ecrã reais, todas as telas, zoom a 200 %, tabelas extensas
e mensagens anunciadas (`aria-live`) — as verificações automáticas cobrem só parte dos critérios WCAG.

### 9.8 Verificação final e riscos pendentes

| Verificação (código final)                              | Resultado                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------ |
| Backend lint, formatação, tipos, build                  | sem erros                                                    |
| Backend testes (`app_test`)                             | **498 passados**; sem aviso de consultas em paralelo         |
| Frontend lint, formatação, testes, build                | sem erros; **237 passados**                                  |
| Migrações (base descartável, depois apagada)            | aplicar 70, reverter 70 (ficam 2 tabelas), reaplicar 70, repetir sem alterações |
| Concorrência S1–S6 (2 instâncias + comando fiscal)      | 6/6; o comando repartiu a fila com as instâncias (97 chamadas) sem envios duplicados |
| Limitador entre instâncias / anexos entre instâncias    | secções 9.1 e 9.2                                            |
| Carga 20 / 50 (30 s)                                    | 100 % sucesso; p95 415 / 644 ms; p99 573 / 890 ms            |
| E2E (28 scripts, 2 instâncias, código final)            | **28/28, 180 passos, 0 falhas, 0 erros de consola**          |

**Riscos e decisões pendentes:**

1. **Desempenho da carteira de títulos (MÉDIO).** Cada consulta sincroniza todas as entidades visíveis; com a base de
   auditoria a crescer (34 entidades, 292 títulos) o p95 de `finance/titles` subiu para 628 ms (20 em simultâneo) e
   956 ms (50), contra 130–210 ms das outras rotas; os bloqueios aparecem só na primeira sincronização de títulos novos.
   Recomendação: sincronizar quando as origens mudam (ou só as alteradas), o que muda a frescura dos dados mostrados —
   decisão de desenho.
2. **Anexos com várias máquinas:** escolher volume partilhado ou S3 (D-080) antes de mais de uma instância.
3. **`TRUSTED_PROXIES` de produção:** endereço/sub-rede do balanceador (9.3).
4. **CI** só corre em `main` e PR: nada desta auditoria passou no CI.
5. **Pool de ligações** (10 por instância) é o gargalo seguinte sob carga.
6. Regras ambíguas listadas em `maquinas-de-estado.md`.

**Não verificado:** testes de browser dos Prompts 03 a 9.1 (perdidos; não reconstruídos); leitores de ecrã; carga com
volumes de produção e várias máquinas reais; fornecedor fiscal real; validação do corpo nas rotas de actualização com
registos reais; métricas de CPU por intervalo.
