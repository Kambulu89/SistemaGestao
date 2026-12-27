# Arquitectura

Monólito modular: `frontend/` (Angular 22 + Tailwind CSS 4) e `backend/` (AdonisJS 7 + PostgreSQL 16). Sem Redis nem
serviços externos nesta fase.

## Módulos do backend

`backend/app/modules/<módulo>/` com `domain/` (regras puras), `application/` (casos de uso), `infrastructure/` (SQL,
serviços técnicos) e `http/` (controllers e middleware, só transporte). Cada módulo expõe a sua API pública em
`index.ts`; os outros importam **só** daí (`tests/unit/architecture.spec.ts` falha caso contrário). `app/shared/` é código
técnico partilhado e não depende de módulos.

| Módulo                                                        | Responsabilidade                                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `health`                                                      | `GET /api/v1/health`                                                                        |
| `identity`                                                    | Utilizador global, sessão em cookie, CSRF, convites, recuperação, sessões                   |
| `tenancy`, `members`                                          | Tenant, contexto, `runInTenant`, memberships e convites                                     |
| `rbac`                                                        | Perfis, permissões e atribuições com âmbito                                                 |
| `organization`                                                | Entidades legais, filiais, departamentos, cargos, centros de custo, dependências, árvores   |
| `settings`                                                    | Perfil e configurações da empresa, câmbios, séries, calendários, contas bancárias           |
| `subscription`, `platform`                                    | Funcionalidades, planos, subscrições, limites; administração da plataforma                  |
| `audit`, `approvals`, `attachments`, `notifications`, `tasks` | Auditoria, aprovações e delegações, anexos, notificações, centro de tarefas                 |
| `dashboard`                                                   | Painel e pesquisa global                                                                    |
| `preferences`                                                 | Preferências de interface do membro (favoritos, disposição do painel)                       |
| `hr`                                                          | Colaboradores, recrutamento, contratos, ausências, compensação e empréstimos; âmbitos de RH |

## Multi-tenancy

- **Tenant** é a fronteira de isolamento. Tabelas globais enumeradas em `PLATFORM_TABLES`
  (`tenants`, `users`, `auth_sessions`, `rate_limit_counters`); todas as outras têm `tenant_id`.
- Tabelas de tenant criam-se com `createTenantTable` (`database/support/tables.ts`): UUID, `tenant_id`, `version`,
  auditoria, chave `(tenant_id, id)` para FKs compostas (`tenantForeignKey`) e **RLS `ENABLE` + `FORCE`** com política
  sobre `app_current_tenant_id()`. `tests/functional/schema_conformance.spec.ts` falha para qualquer tabela fora do padrão.
- **Duas contas PostgreSQL**: `app_owner` (dona do esquema, migrações, `BYPASSRLS` para manutenção) e `app` (runtime: só
  DML, sem superuser nem `BYPASSRLS`). A aplicação usa sempre `app`.
- **Contexto de tenant**: o middleware `tenant` lê `X-Tenant-Id` (só um selector), confirma a membership **activa** do
  utilizador autenticado e o estado do tenant, e cria o `TenantContext`. O acesso a dados de tenant passa por
  `runInTenant(context, fn)`, que abre uma transacção e define `app.tenant_id` com `set_config(..., true)` (local à
  transacção, nunca fica no pool). Sem contexto: erro, nunca «tenant por omissão».
- A lista das empresas de um utilizador (antes de escolher uma) usa a função `app_user_tenants(user_id)` (SECURITY DEFINER),
  chamada só com o utilizador autenticado.

## Autenticação

- Sessão opaca: token aleatório de 256 bits no cookie HttpOnly `sg_session` (`__Host-` em produção, SameSite=Lax); a base
  guarda só o SHA-256. Inactividade 8 h, máximo 7 dias, revogação no logout.
- CSRF de dupla submissão: cookie `XSRF-TOKEN` (HMAC da sessão com a `APP_KEY`), enviado pelo Angular em `X-XSRF-TOKEN`;
  obrigatório em todos os métodos que alteram dados atrás do middleware `auth`.
- Login: mensagens genéricas, tempo constante quando o email não existe, limite de tentativas por email (10/15 min) e por
  IP (100/15 min) em PostgreSQL (`rate_limit_counters`). Não há registo público: as contas vêm de convites (por fazer) ou da
  administração.

## Respostas e erros

Sucesso `{ data, meta: { requestId } }`; erro `{ error: { code, message, details[], requestId } }` (400, 401, 403, 404,
409, 422, 429, 5xx genérico). Nunca stack, SQL nem segredos. O registo de SQL está desligado.

## Autorização (RBAC)

- Permissões definidas em `app/modules/rbac/domain/permissions.ts` e sincronizadas para `permissions` com
  `node ace catalog:sync` (também actualiza o perfil de sistema `tenant_admin` de todas as empresas).
- Perfis (`roles`) por empresa; atribuições (`membership_roles`) com âmbito `TENANT`, `OWN`, `LEGAL_ENTITY`, `BRANCH`
  ou `DEPARTMENT` (este inclui os subdepartamentos). O alvo fica numa coluna própria com FK composta e um CHECK exige a
  coluna certa para cada âmbito. `permissionScope(scope, permissão)` devolve onde a permissão vale; as rotas de gestão
  continuam a exigir âmbito `TENANT`. Equipas: quando existir o cadastro de equipas.
- Rotas protegidas com `middleware.can({ permission })`; negar por omissão. Só contam membership **activa** e perfis
  **activos**.
- Anti-escalada: um perfil só leva permissões que o actor tem com âmbito de empresa; só se atribui um perfil cujas
  permissões o actor tem; ninguém altera os próprios perfis nem o próprio estado; o último administrador activo não é
  suspenso nem perde o perfil (verificado sob `FOR UPDATE`).

## Convites e email

- Convidar cria (ou reutiliza) a conta global e uma membership `INVITED`; o token de uso único (validade configurável
  por empresa, 1–30 dias, 7 por omissão) só é emitido depois de gravada a membership. Reenviar invalida os tokens
  anteriores e emite outro; revogar invalida-os e põe a membership `REVOKED`; o detalhe mostra a validade. Aceitar consome o token e activa a membership na **mesma** transacção.
- Sem fornecedor de email escolhido: `MAIL_DRIVER=none` não envia e a API responde `delivery: NOT_CONFIGURED` (nunca finge
  envio); `dev-memory` guarda a mensagem em memória para testes/desenvolvimento (proibido em produção).

## Estrutura organizacional

- `legal_entities` (código e NIF+país únicos, moeda funcional), `branches` (tipo, entidade legal), `departments` (árvore,
  entidade legal, filial opcional), `positions` (família, categoria, nível 1–20, departamento opcional) e `cost_centers`
  (árvore, código único por entidade legal, departamento opcional). Todos com estado `ACTIVE`/`INACTIVE` e vigência
  `valid_from`/`valid_to` coerente; o código e a entidade legal não mudam depois de criados.
- Filial, pai, departamento e centro de custo referenciados têm de pertencer à **mesma entidade legal**.
- Ciclos impedidos com CTE recursiva sob um bloqueio por empresa e árvore (`pg_advisory_xact_lock`), pedido **antes** de
  bloquear a linha (evita o deadlock com a FK do pai; coberto por teste de concorrência).
- API única `/api/v1/organization/:kind` (`legal-entities`, `branches`, `departments`, `positions`, `cost-centers`) com
  `organization.read` / `organization.manage`; o domínio só aceita os campos declarados (sem mass assignment).
- Prompt 05: regime fiscal, IVA, início do exercício, contactos, morada (província, município, comuna, bairro) e
  representante nas entidades legais; contactos, morada, responsável (membership activa) e centro de custo (da mesma
  entidade legal) nas filiais; responsável e centro de custo nos departamentos; responsável nos centros de custo;
  função, requisitos e responsabilidades nos cargos. Inactivar com dependentes activos é recusado (409
  `HAS_ACTIVE_DEPENDENTS`, com a contagem por tipo); `GET …/:id/dependents` e `GET …/tree` (organograma de
  departamentos e centros de custo) alimentam a interface.
- Repositório genérico de tabelas de tenant em `app/shared/db/tenant_crud.ts` (listagem paginada, filtros por igualdade,
  pesquisa, versão, conflitos de unicidade → 409).

## Subscrições e entitlements

- Tabelas globais (plano de controlo, fora do RLS e só alteradas pela administração da plataforma): `features`
  (catálogo em código, `BOOLEAN` ou `LIMIT`), `plans` (`DRAFT` → `ACTIVE` → `RETIRED`; um plano publicado não muda, por
  trigger), `plan_features`, `subscriptions` (uma corrente por tenant, índice único parcial), `subscription_events`
  (só acrescentar, por trigger) e `tenant_entitlement_overrides` (excepção por funcionalidade, com motivo e validade).
- Estados: `TRIALING` → `ACTIVE` → `SUSPENDED` ↔ `ACTIVE`, qualquer um → `CANCELLED`. `EXPIRED` é derivado (período
  experimental ou período terminado), não gravado. Só `TRIALING` e `ACTIVE` dão funcionalidades.
- Entitlement ≠ autorização: `middleware.entitled({ feature })` responde 403 `NOT_ENTITLED` quando a empresa não
  tem a funcionalidade; a permissão RBAC continua a ser exigida à parte (`can`). Limites com `assertWithinLimit`, que
  conta sob `pg_advisory_xact_lock` por tenant e funcionalidade (409 `LIMIT_REACHED`); hoje `members.max` (convites) e
  `legal_entities.max`.
- Sem plano comercial semeado: preços, faturação e pagamentos ficam para quando houver decisão comercial (D-008).

## Auditoria

- `audit_events` por tenant (RLS), escrito com `audit(scope, { action, entityType, entityId, changes, metadata })` na
  **mesma** transacção da operação: se a operação falha, o evento não fica; se o evento falha, a operação também não.
- Só de acrescentar: a conta de runtime não tem `UPDATE`/`DELETE`/`TRUNCATE` e um trigger recusa alterações a qualquer
  conta. O actor vem do contexto do servidor; `changes` guarda só os campos alterados; chaves com aspecto de segredo
  (`password`, `token`, `hash`, …) ficam `[REDACTED]`.
- Auditado hoje: criação do tenant, convites e aceitação, suspensão/reactivação, atribuição e remoção de perfis,
  perfis, estrutura organizacional, workflows, pedidos e decisões de aprovação, delegações, anexos (carregar,
  descarregar, eliminar). Consulta com `audit.read`.

## Aprovações

- `approval_workflows` (DRAFT → ACTIVE → RETIRED; publicado é imutável, também por trigger nas etapas) com etapas
  ordenadas; aprovador por **perfil** (qualquer membro activo com o perfil activo, em qualquer âmbito) ou por **membro**;
  `requiredApprovals` por etapa. Publicar exige perfis activos com titulares suficientes e membros activos.
- Pedidos (`approval_requests`) sobre um assunto: `manual` ou um tipo registado por um módulo (`bank_account`). O módulo
  dono submete com `submitForSubject` na sua transacção e regista o efeito com `registerSubjectHandler` (em
  `start/module_hooks.ts`, para não criar importações circulares); o efeito corre na transacção da decisão final
  (aprovado, rejeitado ou cancelado).
- Decidir não depende de uma permissão: depende de ser aprovador da etapa corrente ou delegado activo de um. O pedido
  é bloqueado (`FOR UPDATE`) durante a decisão; `approval_decisions` é só de acrescentar e tem dois índices únicos: um
  voto por aprovador elegível e um voto por pessoa em cada etapa (um delegado que também é aprovador não vota duas vezes).
- Segregação de funções: o requerente (e quem lhe delegou) não decide o próprio pedido. Rejeitar exige motivo.
- Delegações: cada membro delega as suas aprovações (período, motivo, opcionalmente só um workflow); o delegado decide
  "em nome de" e fica registado quem decidiu e por quem. Sem cadeias: só se delega o que se tem directamente.
- Visibilidade: `approvals.read` vê tudo; os restantes vêem os pedidos que fizeram, em que decidiram ou que podem
  decidir agora (os outros respondem 404).

## Configurações da empresa (módulo `settings`)

- `tenant_profiles` (um por empresa): nome a apresentar, referências, contactos, morada, logótipo (imagem anexada ao
  perfil). Idioma, fuso e moeda por omissão continuam no tenant (dono: `tenancy`) e são validados pelas regras dele. A
  identidade fiscal é de cada entidade legal, não do perfil.
- `tenant_settings`: casas decimais de valores (0–6), quantidades (0–6) e preços (0–8), arredondamento `HALF_UP` ou
  `HALF_EVEN`, validade dos convites, notificações de aprovação desligáveis (a tarefa existe sempre), workflow de
  aprovação de contas bancárias. Sem linha, valem os valores por omissão; `tenantSettings(scope)` é o contrato.
- `exchange_rates`: taxa `numeric(24,10)` em texto decimal na API (nunca `float`), um por par e data; a taxa em vigor
  numa data é a mais recente com `valid_on` ≤ data (`rateOn`).
- `document_series`: por entidade legal (filial opcional) e tipo de documento; a numeração só avança e uma série fechada
  não reabre. `reserveDocumentNumber(scope, seriesId, on)` bloqueia a série (`FOR UPDATE`) e devolve o número formatado
  na transacção de quem emite (sem lacunas se a emissão falhar, porque tudo volta atrás).
- `calendars` e `calendar_holidays`: dias de descanso (ISO 1–7) e feriados nacionais/regionais/da empresa; `GET
…/working-days` conta dias úteis (até 366 dias; `workingDaysBetween` para os módulos).
- `bank_accounts`: IBAN validado (mod 97) e SWIFT/BIC; dados bancários imutáveis (para mudar, cria-se outra conta);
  uma conta por omissão por entidade legal e moeda; com workflow configurado nasce `PENDING_APPROVAL` e só fica
  `ACTIVE` quando aprovada (rejeitada → `REJECTED`); sem aprovações contratadas e com workflow configurado recusa-se
  (409 `APPROVAL_UNAVAILABLE`). As listas mostram o IBAN mascarado.
- Permissões: `settings.read`/`settings.manage` e `bank_accounts.read`/`bank_accounts.manage`. Depois de acrescentar
  permissões, `node ace catalog:sync` dá-as ao perfil `tenant_admin` das empresas existentes.
- Fora deste módulo, de propósito: cálculo fiscal, tesouraria, movimentos bancários.

## Contabilidade (módulo `accounting`, Prompt 06)

Blocos 6.1 a 6.8 e 6.10 feitos; 6.9 (SAF-T) bloqueado até haver a especificação oficial verificada (ver `docs/reports/prompt-06.md`).

- **Plano de contas** por entidade legal (um activo, índice parcial único). Contas em árvore: classe → conta →
  subconta; o código do filho começa pelo do pai; só contas sem subcontas são movimentáveis; natureza, saldo normal,
  exigência de centro de custo/terceiro e linha das demonstrações (código livre para 6.8). Uma conta com movimentos
  não muda de natureza nem deixa de ser movimentável. **Nenhum plano oficial é pré-carregado** (D-014).
- **Exercícios** sem sobreposição (restrição de exclusão `daterange`), 1 a 24 meses, com períodos gerados: abertura
  (0), mensais e regularizações. Fechar um período exige não haver lançamentos submetidos/aprovados; reabrir exige
  motivo; ambos auditados (`accounting.close` / `accounting.reopen`).
- **Diários** numerados por uma série documental do tipo `JOURNAL` da mesma entidade legal
  (`reserveDocumentNumber`, sem lacunas, no momento da contabilização).
- **Lançamentos**: rascunho → submetido → aprovado → contabilizado. Submeter e contabilizar validam ≥ 2 linhas, um
  só lado por linha, valores > 0, contas movimentáveis e activas do plano da entidade, centros de custo da mesma
  entidade, período e exercício abertos e débito = crédito **na moeda do lançamento e na funcional** (conversão
  linha a linha com o arredondamento da empresa, decimais exactos em BigInt). Quem criou ou submeteu não aprova nem
  rejeita. Contabilizado é imutável (trigger `journal_entries_guard`/`journal_lines_guard`, também para a conta dona);
  corrige-se por estorno (lados trocados, mesmo diário, numerado, uma única vez, nunca de um estorno).
  `idempotencyKey` devolve o lançamento já criado (bloqueio consultivo + índice único). Montantes guardados em
  `numeric(24,6)` e devolvidos na precisão da empresa. Anexos (`journal_entry`) até à contabilização.
- **Motor de contabilização (6.3)**: `posting_rules` por entidade legal, origem (`SALES_INVOICE`, …) e evento
  (`ISSUED`, …), com diário e vigência; duas regras activas da mesma origem/evento não se sobrepõem (restrição de
  exclusão). As linhas da regra indicam lado, **conta configurada pela empresa** (nunca códigos no código) e a chave do
  montante no evento (`total`, `net`, `tax`, …); montante zero omite a linha, montante em falta é erro. Uma regra que
  já contabilizou eventos não muda (só nome, data fim, descrição, automático e estado): fecha-se a vigência e cria-se
  outra. `postAccountingEvent(scope, evento)` é o contrato para os módulos: corre na transacção de quem chama, cria o
  lançamento com as mesmas validações dos manuais e, se a regra o pedir, contabiliza-o (numerado); senão fica em
  rascunho para o fluxo normal. Idempotente pela chave (por omissão `origem:evento:referência`, bloqueio consultivo +
  índice único). Pela API (`POST /accounting/posting-events`) uma falha fica registada em `posting_events` como
  `FAILED` com a mensagem (numa transacção à parte) e pode ser reprocessada; `…/simulate` mostra as linhas e os
  problemas sem gravar.
- **Abertura, razão e balancete (6.4)**: a importação de saldos recebe linhas por **código** de conta (CSV colado
  ou carregado e lido no browser), valida-as todas (conta existente e movimentável, um só lado, centro de custo e
  terceiro quando exigidos, duplicados, equilíbrio) e cria um rascunho no período de abertura com origem
  `OPENING_BALANCE`; uma importação activa por exercício (bloqueio consultivo), nova só depois de estornada a anterior.
  O razão (`GET /accounting/ledger`) é por exercício: conta (com subcontas, por CTE recursiva), datas, terceiro e
  centro de custo; saldo anterior = movimentos do exercício antes da data inicial; totais calculados no SQL, linhas
  limitadas a 5000. O balancete (`GET /accounting/trial-balance`) usa intervalos de períodos (0 = abertura) com
  saldo anterior, débitos, créditos e saldos devedor/credor; analítico ou sintético até um nível. As contas-mãe são
  somas da subárvore e **não entram nos totais** (só as folhas), por isso nada é contado duas vezes. Ambos só contam
  lançamentos contabilizados, na moeda funcional, com somas em BigInt; testes garantem balancete = razão.
- **Analítica (6.5)**: dimensões (projecto, região, …) com valores, chaves de repartição por entidade legal e
  imputações de linhas por (lançamento, n.º de linha), cada destino com percentagem (4 casas), centro de custo da
  entidade e no máximo um valor por dimensão (FK composta valor+dimensão). As percentagens somam exactamente 100; a
  repartição de um valor usa o maior resto, para que a soma das partes seja sempre o valor da linha. As imputações
  são uma camada sobre o razão: não criam nem alteram movimentos, por isso podem ser corrigidas depois de
  contabilizar (auditadas). Sem imputação, a linha conta 100% para o seu centro de custo. Mudar as linhas de um
  rascunho apaga as imputações antigas. O relatório (`GET /accounting/analytics`) reparte os movimentos
  contabilizados por centro de custo ou por valor de uma dimensão, mostra "Sem imputação" e confirma que os totais
  coincidem com o razão filtrado.
- **Activos fixos (6.6)**: classes por entidade (diário, conta do activo, amortizações acumuladas, gasto, ganho e
  perda; vida útil, método e coeficiente por omissão) e fichas (n.º de inventário, n.º de série, fornecedor,
  documento, data e custo de aquisição, residual, vida útil em meses, método, início da depreciação, localização e
  centro de custo). Estados `DRAFT` → `ACTIVE` (aquisição contabilizada) → `DISPOSED` (abate contabilizado). O mapa
  de depreciação é calculado (puro, BigInt): linha recta com acumulado arredondado mês a mês (soma exacta) ou
  degressivo por blocos de 12 meses com passagem à linha recta; mês inteiro no início, nada no mês do abate. O
  processamento mensal gera um lançamento contabilizado por mês e diário (gasto por conta e centro de custo em vigor
  no fim do mês, crédito das amortizações acumuladas) e uma linha por activo e mês em `fixed_asset_depreciations`
  (UNIQUE activo+mês). Bloqueio de duplicados: n.º de inventário e n.º de série (sem maiúsculas) únicos por
  entidade, depreciação única por mês, aquisição e abate só uma vez (estado + chave de idempotência). Concorrência:
  advisory lock por entidade e fichas `FOR UPDATE`. Transferências (localização/centro de custo) ficam no histórico
  de movimentos e não podem cair num mês já depreciado. O abate exige as depreciações até ao mês anterior e lança
  custo, acumulado, valor de venda e ganho/perda. Os lançamentos têm origem `FIXED_ASSETS` e só se estornam pela
  ficha (anular aquisição sem depreciações, anular abate, anular o último mês de depreciação); o estorno genérico
  recusa-os (409). Mapa por exercício: custo, acumulado inicial, do exercício, final, valor líquido e previsto.
  Permissões `fixed_assets.read|manage|post`. Vidas úteis e taxas são as que a empresa configura — não se assumem
  taxas fiscais.
- **Regularizações (6.7)**: tudo o que mexe no razão é um **rascunho** que segue a aprovação normal (quem gera não
  aprova); as tabelas do bloco só o referenciam e apagar o rascunho liberta a ocorrência (FK `ON DELETE CASCADE`).
  Planos (`adjustment_schedules`): recorrências com linhas fixas (mensal/trimestral/anual, com ou sem fim) e
  acréscimos/diferimentos com um total repartido exactamente por N meses (acumulado arredondado mês a mês); geração
  até um mês com simulação, advisory lock por entidade e UNIQUE plano+mês. Com meses gerados, o
  acréscimo/diferimento já não muda total, meses, início nem contas. Provisões: constituição/reforço (gasto →
  provisão), reversão (provisão → rendimento) e utilização (provisão → conta indicada); a provisão fica bloqueada e
  reversões/utilizações nunca excedem o saldo (que conta rascunhos e exclui estornados). Diferenças cambiais: para as
  contas escolhidas, saldos contabilizados por conta+moeda+terceiro; saldo em moeda ≠ 0 → não realizada (moeda ×
  câmbio de fecho de `rateOn`), saldo em moeda = 0 com resíduo funcional → realizada; o rascunho é em moeda funcional
  e cada diferença fica em `fx_revaluation_lines`, somada às seguintes quando contabilizada e não estornada. Uma por
  entidade e data, nunca com outra por contabilizar, nunca sem câmbio. Reconciliação de contas: grupos de linhas
  contabilizadas da mesma conta, entidade e terceiro cujos débitos igualam os créditos (funcional); UNIQUE por
  linha do razão e FK para `journal_lines`; desfazer é auditado.
- **Demonstrações financeiras (6.8)**: modelos por plano de contas, versionados (`DRAFT` → `PUBLISHED` → `RETIRED`;
  um publicado e um rascunho por código; publicar retira o anterior; o publicado não muda). Linhas: títulos, contas
  (prefixos de código com regra de saldo qualquer/devedor/credor), totais por fórmula (`A1+A2-A3`, sem ciclos) e
  resultado líquido (só no balanço). Cada conta vai para a linha do **prefixo mais longo** que aceita o sinal do seu
  saldo — nunca duas linhas — e o mesmo prefixo com regras sobrepostas em duas linhas é recusado. A demonstração é
  calculada a pedido dos lançamentos contabilizados (balanço: períodos até ao indicado, abertura incluída;
  resultados: só períodos normais), com coluna comparativa opcional e detalhe por conta; confere quando não há contas
  com saldo sem linha e as linhas de controlo coincidem (activo = capital próprio + passivo; resultado = resultado do
  razão). Notas numeradas por exercício. Exportação Excel (.xlsx gerado no browser, sem dependências) e
  impressão/PDF pelo browser (a moldura da aplicação não é impressa). Não há modelos pré-definidos nem alegação de
  conformidade com o PGC: os mapas são configurados pela empresa. Fluxos de caixa ficam para quando houver
  classificação de fluxos (Finanças).
- **Fecho (6.10)**: checklist por período, calculada a pedido — bloqueios (lançamentos submetidos/aprovados por
  contabilizar, débitos ≠ créditos) e avisos (rascunhos, eventos de integração falhados, depreciações e regularizações
  por gerar, actualizações cambiais em rascunho, períodos anteriores abertos, tarefas manuais por concluir) — e tarefas
  manuais (`close_tasks`, copiáveis do período anterior). Fechar um período com bloqueios é recusado
  (`CLOSE_BLOCKED`); com avisos exige `acknowledgeWarnings` (`CLOSE_WARNINGS`), que fica na auditoria. Concorrência:
  contabilizar bloqueia o período `FOR SHARE` e fechar bloqueia-o `FOR UPDATE`, por isso nunca entra um lançamento num
  período que outra transacção acabou de fechar. Encerramento do exercício (`fiscal_year_closings`, um em vigor por
  exercício): exige todos os períodos fechados menos o de regularizações; gera e contabiliza no período de
  regularizações o apuramento (contas de resultados por conta e centro de custo saldadas contra uma conta de capital
  próprio) e, se pedido, o transporte dos saldos de balanço (por conta, terceiro e centro de custo) para o período de
  abertura do exercício seguinte (vazio de lançamentos em vigor); fecha o período de regularizações e o exercício. A
  reabertura (motivo obrigatório, `accounting.reopen`) estorna o transporte na abertura seguinte (que tem de estar
  aberta) e o apuramento no período de regularizações; os lançamentos `YEAR_CLOSE`/`YEAR_OPENING` só se estornam assim.
- Permissões: `accounting.read|create|approve|post|reverse|close|reopen|settings|reports|analytics|adjustments|reconcile|statements` e `fixed_assets.read|manage|post`; funcionalidade `accounting`. Regras:
  `accounting.settings`; enviar/reprocessar eventos: `accounting.post`; simular e consultar: `accounting.read`.

## Anexos

- Metadados em `attachments` (RLS) e ficheiro no armazenamento local (`ATTACHMENTS_DIR`), numa chave gerada pelo
  servidor `<tenant>/<prefixo>/<id>`; nunca o nome enviado. Nome apresentável limpo de caminho e caracteres de controlo.
- Tipo decidido pela extensão (lista fechada: pdf, png, jpg/jpeg, webp, txt, csv, docx, xlsx, odt, ods) e confirmado pela
  assinatura do conteúdo; até 10 MB; SHA-256 gravado e verificado na descarga. Descarga com `attachment`, `nosniff`,
  `no-store` e CSP `sandbox`.
- Acesso herdado: cada `subject_type` tem uma política (funcionalidade contratada + permissões do registo). Ler exige
  ver o registo; escrever exige poder alterá-lo. Quota `attachments.storage_mb` (soma dos activos, sob advisory lock).
- Eliminação lógica (`DELETED`): ficheiro e metadados ficam para a auditoria; purga física por política de retenção
  fica pendente.

## Notificações e centro de tarefas

- `notifications` por destinatário (membership), criadas na transacção do evento (pedido pendente, decisão,
  cancelamento, delegação recebida); o actor não se notifica a si próprio. A leitura filtra sempre pela membership em
  contexto. Só in-app: o email espera fornecedor (D-009).
- `GET /me/tasks` deriva as tarefas das fontes de verdade (hoje: etapas de aprovação que o membro pode decidir, por si ou
  por delegação); não há tabela de tarefas duplicada.

## Preferências do membro

- `member_preferences` (tenant, membership, chave, valor JSON), uma linha por chave. `GET/PUT /me/preferences/:key`
  só lê e escreve a membership em contexto; chaves conhecidas (`favorites`, `dashboard`) com validação própria
  (caminhos internos, ids de widgets, limites de tamanho); chave desconhecida é 404. Sem dados de negócio, por isso
  sem auditoria (D-021).

## Frontend

- Angular 22 standalone, sinais e detecção de alterações sem zone; Tailwind 4 com primitivas mínimas em `styles.css`
  (`btn-*`, `input`, `card`, `table`, `badge`) até ao design system do Prompt 04.
- `core/api.ts`: único cliente HTTP; desembrulha `data`/`meta.total` e converte erros em `ApiError` (código, mensagem,
  detalhes por campo, `requestId`). `core/http.ts`: interceptor que envia `X-Tenant-Id` e, num 401, limpa a sessão e
  volta ao login. CSRF pelo mecanismo do Angular (`XSRF-TOKEN` → `X-XSRF-TOKEN`); a sessão é só o cookie HttpOnly.
- `core/session.ts` (`/auth/me`) e `core/workspace.ts` (`/context` + `/me/permissions`): a empresa escolhida fica em
  `localStorage` apenas como preferência; o servidor valida-a em cada pedido.
- Guards: `authGuard`, `tenantGuard` (escolha automática quando há uma só empresa), `accessGuard` (permissão e
  funcionalidade em `data`) e `platformGuard`. Esconder um ecrã nunca substitui a verificação da API.
- Formulários mostram os erros de validação do servidor junto do campo; alterações enviam `expectedVersion` e só os
  campos alterados (os imutáveis nunca se reenviam).
- O painel só mostra dados reais (tarefas, notificações, subscrição); módulos de negócio ausentes não aparecem.

## Painel e pesquisa global

- `GET /api/v1/dashboard` e `GET /api/v1/search?q=` (módulo `dashboard`) só compõem funções públicas dos módulos donos
  (`organizationCounts`, `countsByStatus`, `approvalStats`, `storageUsedBytes`, `searchOrganization`,
  `searchApprovals`, …), na empresa em contexto, com a mesma permissão e funcionalidade de cada módulo. Secção sem
  acesso vem `null`; fonte sem acesso não entra na pesquisa. Cobertos por `dashboard.spec.ts` e pela matriz de
  isolamento.
- Listas com ordenação no servidor: só campos declarados (organização: os da especificação e as datas; membros:
  `fullName`, `email`, `status`, `joinedAt`); outro campo dá 422. Os nomes de colunas nunca vêm do pedido.

## Recursos humanos (módulo `hr`, Prompt 07)

Prompt 07 concluído, 7.1 a 7.13 (ver `docs/reports/prompt-07.md` e `prompt-07-qa.md`, D-024 a D-035).

- **Colaborador** (`employees`): código único, nome, contactos profissionais, entidade legal, filial, departamento,
  cargo, superior, centro de custo, membership opcional, admissão e estado (`ACTIVE`/`SUSPENDED`/`TERMINATED`). Dados
  pessoais em colunas próprias: nascimento, nacionalidade, documento e validade, NIF, INSS, contactos e morada pessoais,
  emergência, formação e banco (IBAN validado e normalizado). NIF, INSS e membership únicos por empresa (índices
  parciais); nascimento antes da admissão; não pode ser o próprio superior; ciclos recusados (CTE recursiva).
- **Âmbito**: `hr.read`, `hr.manage`, `hr.sensitive` com âmbito empresa, entidade legal, filial, departamento (com
  subárvore) ou o próprio; verificado em `EmployeeService` (`scopeClause`/`covers`). Fora do âmbito → 404; gerir sem
  âmbito → 403 `OUT_OF_SCOPE`; dados pessoais sem permissão → 403 `SENSITIVE_FORBIDDEN`.
- **Concorrência**: `expectedVersion` obrigatório em alterações (409 `VERSION_CONFLICT`).
- **Auditoria**: `hr.employee.created|updated|status_changed`, com os campos pessoais como `[RESERVADO]`.
- **Anexos**: tipo `employee` (funcionalidade `hr`), só com acesso aos dados pessoais do colaborador.
- Funcionalidade `hr` (plano); sem ela as rotas dão 403 `NOT_ENTITLED`.
- **Recrutamento** (7.2): `job_requisitions` (vaga com cargo, requisitos, quantidade, prazo e remuneração autorizada em
  `numeric`; DRAFT → PENDING_APPROVAL → OPEN → FILLED/CLOSED/CANCELLED), `candidates` (contactos mínimos, email único
  sem maiúsculas), `job_applications` (uma por vaga e candidato; etapas APPLIED → SCREENING → INTERVIEW → OFFER → HIRED,
  ou REJECTED/WITHDRAWN), `job_interviews`, `job_evaluations` (só de acréscimo, uma por avaliador e entrevista),
  `job_offers` (salário dentro da remuneração autorizada; uma em curso por candidatura) e `onboarding_tasks`.
- **Aprovações do recrutamento**: `hr_settings` aponta para workflows publicados (`job_requisition`, `job_offer`); sem
  workflow, decisão directa com `hr.recruitment.approve` no âmbito e segregação (403 `SEGREGATION`); com workflow, a
  decisão directa dá 409 `USE_APPROVAL_WORKFLOW` e o efeito chega por `onRequisitionDecided`/`onOfferDecided`
  (registados em `start/module_hooks.ts`).
- **Contratação** (`POST /hr/offers/:id/hire`): numa transacção, com a vaga bloqueada, cria o colaborador
  (`EmployeeService.createIn`, mesmas regras de 7.1), a checklist de onboarding e marca a vaga FILLED ao atingir a
  quantidade; repetir dá 409.
- **Validação**: os controllers do RH validam só o corpo JSON (`{ data: ctx.request.body() }`), para que parâmetros,
  cabeçalhos e cookies nunca cheguem aos serviços nem à auditoria.
- **Contratos** (7.3): `employment_contracts` (tipo, início/termo, período experimental, horas semanais e remuneração em
  `numeric`, DRAFT → ACTIVE ⇄ SUSPENDED → ENDED, ou CANCELLED em rascunho; um em vigor por colaborador),
  `employment_contract_amendments` (CHANGE/RENEWAL só de acréscimo, com data de efeito sem retroactividade),
  `employment_contract_events`. Condições numa data: `contractTermsAt(scope, employeeId, date)` em `#modules/hr/index`.
  Permissões `hr.contracts.read|manage` no âmbito do colaborador; remuneração como `[RESERVADO]` na auditoria.
- **Carreira** (7.3): `employment_assignments` com vigência `[valid_from, valid_to]`, um período em aberto por colaborador;
  `POST /hr/employees/:id/assignments` (TRANSFER/PROMOTION/CHANGE, data até hoje, versão da ficha) fecha o período na
  véspera, abre o novo e actualiza a ficha; a criação do colaborador abre o período HIRE e os colaboradores anteriores
  ganham-no no primeiro movimento. A ficha recusa mudanças de colocação (`USE_MOVEMENT`).
- **Férias e ausências** (7.4): `leave_types` (categoria, remunerada, desconta saldo, dias úteis/calendário, justificativo,
  confidencial), `leave_policies` (código + versão, fonte legal, calendário, dias anuais, regra do primeiro ano,
  arredondamento, transporte; publicada não muda), `leave_ledger` (conta-corrente só de acréscimo; índices parciais
  únicos para direito/transporte/expiração por ano e gozo/reversão por pedido) e `leave_requests`. Ver: o próprio, a
  chefia directa ou `hr.leave.read`; pedir: o próprio com `hr.leave.request` ou `hr.leave.manage`; decidir: chefia ou
  `hr.leave.approve`, nunca o próprio nem quem registou; configurar: `hr.leave.settings`. Contagem com
  `workingDaysBetween` (calendários das configurações). Para assiduidade e salários: `approvedAbsences(scope,
employeeId, from, to)` em `#modules/hr/index`.
- **Compensação** (7.5): `pay_components` (categoria, natureza, cálculo fixo / % do base / variável),
  `pay_component_incidences` (IRT/INSS e parte isenta por data de início, com fonte; só de acréscimo),
  `compensation_proposals` + `_lines` (SET/REMOVE) e `employee_pay_items` (vigência; um período em aberto por
  componente). Permissões `hr.compensation.read|manage|approve|settings`; workflow opcional em `hr_settings`
  (`compensation_proposal`). Para o processamento: `compensationAt(scope, employeeId, date)` em `#modules/hr/index` (base
  do contrato + componentes com incidência resolvida; percentagens já em montante).
- **Adiantamentos e empréstimos** (7.6): `employee_loans` e `employee_loan_installments` (plano criado na aprovação;
  cada prestação liquida-se uma vez, com referência e data). Limites opcionais em `hr_settings` com fonte obrigatória.
  Permissões `hr.loans.read|manage|approve`. Para o processamento: `dueLoanInstallments` e `recordLoanDeduction`
  (idempotente pela referência) em `#modules/hr/index`.
- **Processamento salarial** (7.7): cálculo puro em `hr/domain/payroll.ts` (cêntimos); regras versionadas
  `payroll_rule_sets`/`payroll_irt_brackets` (fonte obrigatória, imutáveis publicadas); `payroll_periods` e
  `payroll_runs` por entidade legal (regular, extra, retroactivo); `payroll_results`/`_lines` com instantâneo e hash do
  lote (aprovar/fechar recusam dados mudados); triggers impedem alterar resultados submetidos/fechados. Permissões
  `hr.payroll.read|manage|approve|settings` (âmbito empresa ou entidade legal).
- **IRT/INSS** (7.8): regras com validade, `payroll_rule_test_cases` (casos oficiais com fonte) e confirmação das normas
  vigentes; confirmar e publicar exigem os casos a passar ao cêntimo; simulador sem gravação.
- **Recibos e pagamento** (7.9): `payroll_obligations` criadas no fecho, `payroll_obligation_payments` (só de
  acréscimo; `hr.payroll.pay`), `payroll_postings` (eventos `PAYROLL/*` do motor de contabilização, uma vez cada).
  Recibos PDF por `app/shared/pdf/simple_pdf.ts`, só para o próprio ou quem processa. Contrato para Finanças:
  `payrollObligations` em `#modules/hr/index`.
- **Formação e processos** (7.10): catálogo (`competencies`, `training_courses`), sessões e inscrições (fixas depois de
  concluídas), `employee_competencies` (só de acréscimo) e `employee_certificates`; `disciplinary_cases`/`_events` com
  permissões próprias `hr.discipline.*`, nunca sobre o próprio, consulta auditada e cronologia só de acréscimo.
- **Cessação** (7.11): `employee_terminations` com aprovação segregada que termina contrato, colocação, estado e saldo
  de férias numa transacção; `termination_settlement_lines` (com componente; pagas por um lote EXTRA que não se altera)
  e `termination_tasks` (acesso e empréstimos verificados); sem valores legais no código.
- **Portais e relatórios** (7.12): `/hr/me` (a própria ficha; só contactos editáveis), `/hr/team` (pela hierarquia
  `manager_id`, sem salários nem dados pessoais) e `/hr/reports/*` (`hr.reports.read` no âmbito; folha com
  `hr.payroll.read` por entidade legal, só lotes fechados); contas puras em `hr/domain/reports.ts`.

## Inventário (módulo `inventory`, Prompt 08)

8.1 a 8.12 feitos (ver `docs/reports/prompt-08.md`, D-036 a D-046; QA em `docs/reports/prompt-08-qa.md`). Catálogo: `uoms`, `product_categories` (hierarquia, classe
contabilística), `brands`, `products` (armazenável/serviço/kit; serviços e kits sem dados de stock por `CHECK`),
`product_variants`, `product_uom_conversions` (por produto, 6 casas) e `product_kit_components`. SKU e código de barras
únicos entre produtos e variantes. Permissões `inventory.read|products.manage|settings` nas rotas; funcionalidade
`inventory`. O Inventário será o dono único dos movimentos físicos (Compras e Vendas pedem operações por contrato).
Armazéns (8.2): `warehouses` (entidade legal e código fixos, filial da mesma entidade, modo aberto/restrito),
`warehouse_locations` (zona → corredor → estante → posição; caminho único e imutável por gatilho, nada se apaga) e
`warehouse_access` (`VIEW`/`OPERATE`). Ver/gerir = `inventory.read`/`inventory.warehouses.manage` no âmbito da
entidade ou filial; restritos só com a lista. Os outros blocos usam `warehouseAccessFor(scope, id)` de `index.ts`.
Stock (8.3): `stock_postings` + `stock_movements` só de acréscimo; `stock_balances` derivado por gatilho (escrita
directa recusada; baldes ≥ 0; reservado ≤ livre por armazém no fim da transacção). **Todo o stock entra pelo contrato
`postStock`/`reverseStockPosting`** (idempotência por chave, advisory locks por armazém/produto/variante, auditoria);
nenhum módulo escreve nestas tabelas.
Entradas/saídas (8.4): `stock_documents` + linhas (factor de conversão congelado) + confirmações (só acréscimo, cada
uma com o seu lançamento e estorno). Rascunho → conferido → confirmado (parcial/total); o stock só muda na confirmação,
por `postStock`; número reservado na primeira confirmação pela série `STOCK_RECEIPT`/`STOCK_ISSUE` da entidade legal.
Transferências (8.5): aprovação reserva na origem, expedição põe em trânsito no destino, recepção parcial/total ou
perda; eventos só de acréscimo, cada um com o seu lançamento. Intragrupo (entidades diferentes): aceitação do destino e
referência comercial; lançamentos `INTERCOMPANY_TRANSFER`. Autorização por passo no armazém respectivo; `postStock`
com `checkAccess: false` deixa a autorização ao módulo que chama.
Requisições internas (8.6): departamento + centro de custo, aprovação reserva (`RESERVATION`), entrega consome
(`ISSUE` livre + reservado), libertação/anulação (`RELEASE`); origem `INTERNAL_REQUISITION`. Reservas activas derivadas
dos movimentos por origem. Rotas/navegação aceitam `anyOf` (basta uma das permissões).
Contagens (8.7): snapshot do físico no início, contagem cega (sistema só para quem aprova), recontagem renova o
snapshot da linha, diferenças com motivo e justificação; a aprovação (quem contou não aprova) lança `ADJUSTMENT`
(origem `STOCK_COUNT`) = contado − snapshot sobre o saldo actual. Registos e lançamentos só de acréscimo; contagem
fixa depois de aprovada/anulada (gatilhos).
Lotes e séries (8.8): `lot_id` é dimensão de movimentos e saldos (físico e trânsito); `stock_serials` guarda onde está
cada unidade. O motor resolve lotes e séries em `stock_tracking.ts` (depois dos advisory locks): FEFO nas saídas sem
lote (bloqueados/recolhidos/expirados não saem do livre), séries indicadas ou as mais antigas, e as entradas do mesmo
lançamento herdam os lotes/séries que saíram. Bloquear/recolher um lote é um `STATUS_CHANGE` livre → bloqueado.
Valorização (8.9): `valuation_engine.ts` corre dentro de cada lançamento e escreve o livro de custo
(`stock_valuation_entries`, só acréscimo) por entidade legal; saldos de custo e camadas derivam do livro por gatilho.
Médio, FIFO e específico por lote; devoluções ao custo do original; estornos anulam as entradas do original; correcções
são ajustes de custo. A contabilidade expõe `accountBalancesAt`/`accountsOfLegalEntity` para a reconciliação.
Integrações (8.10): cada lançamento com valor e cada ajuste de custo cria um evento em `inventory_accounting_events`
(por entidade e sentido, montantes por classe) e envia-o ao Posting Engine (`INVENTORY`) num savepoint — sem regra fica
`FAILED` e repete-se depois, sem bloquear o stock. Compras/Vendas usam os contratos de `inventory/index.ts`
(`receivePurchase`, `reserveForSale`, `releaseSaleReservation`, `deliverSale`, `returnFromSale`) ou a API
`/inventory/integrations/*`, idempotentes por chave e hash (`inventory_integration_events`, só acréscimo).
Alertas e relatórios (8.11): `report_service.ts` só lê (saldos, movimentos, livro de custo) — reposição/ruptura,
validade, rotação e cobertura, movimentos por classe, perdas, consumo por centro de custo e inventário valorizado; as
regras estão em `domain/reports.ts`. Quantidades pelos armazéns consultáveis; valores só com `inventory.valuation.read`.

## Compras (módulo `procurement`, Prompt 09) e terceiros (módulo `partners`)

Prompt 09 concluído: 9.1 a 9.11 feitos e QA no 9.12 (ver `docs/reports/prompt-09.md` e `docs/reports/prompt-09-qa.md`, D-047 a D-058). O terceiro (`business_partners`, contactos) é do módulo `partners`,
sem rotas: os papéis de negócio usam o seu `index.ts`. O fornecedor (`suppliers`) é o papel de compra de um terceiro,
com condições comerciais e homologação: critérios e tipos de documento configuráveis, documentos com validade (fixos,
desactiváveis), pedidos de homologação fixos depois de decididos, dados bancários que só ficam activos com a aprovação
de outra pessoa e não se reescrevem (gatilhos e `CHECK` de segregação na base), histórico só de acréscimo. A validade
da homologação deriva dos documentos obrigatórios na leitura; `supplierStanding` é o contrato para os documentos de
compra. Permissões `procurement.suppliers.read|manage|approve|bank` e `procurement.settings` no âmbito da empresa.
Requisições de compra (9.2): cabeçalho e linhas com totais exactos conferidos pela base; ao pedir aprovação recebem
número e ficam fixas, com as etapas exigidas pelo valor em moeda funcional (configuráveis); decisões por etapa só de
acréscimo e segregadas; cotações e ordens consomem quantidade pelo contrato `allocateRequisition` (idempotente);
necessidades consolidadas para os compradores.
Pedidos de cotação (9.3): emitidos com número para fornecedores homologados, com prazo; propostas registadas pelo
comprador em versões (a anterior fica substituída e imutável) com alternativas; envelope fechado — a API, a auditoria e a
cronologia não mostram valores até à abertura (depois do prazo, ou antes com todos os convidados respondidos); revisões
com motivo assinalam as propostas desactualizadas; nada consome a requisição antes da ordem de compra.
Comparação e adjudicação (9.4): mapa calculado na hora com preços na moeda funcional ao câmbio da data da abertura e
pontuação ponderada (pesos que somam 100); adjudicação por linha e fornecedor com fotografia dos valores, motivo quando
não é a melhor e justificação, aprovada por outra pessoa (`procurement.rfqs.approve`); fixa na base depois de submetida.
Ordens de compra (9.5): três estados independentes (aprovação, recepção, facturação); aprovação pelas etapas das
compras em rondas; emissão que reserva o número uma vez e afecta as requisições (`allocateRequisition`); revisões com
fotografia da versão emitida, nova aprovação e reemissão; anulação e fecho do resto devolvem às requisições.
Contratos de fornecedor (9.6): aprovação segregada numerada; depois de aprovado só muda por adenda aprovada por outra
pessoa (a base só o deixa mudar dentro da transacção que aplica a adenda); renovação como adenda; as ordens com
contrato respeitam a tabela de preços e consomem o máximo líquido na emissão (`consumeContract`, idempotente, com o
contrato bloqueado), devolvendo no fecho do resto e na anulação.
Recepções (9.7): conferência por linha (aceite, recusada com motivo, lote/validade/séries); a confirmação, com a ordem
bloqueada, faz uma única entrada no Inventário (`receivePurchase`, idempotente pela recepção) na unidade base e ao custo
líquido em moeda funcional; serviços só aceites; corrige-se por estorno (`reverseStockPosting`), nunca editando.
Facturas de fornecedor (9.8): número externo único por fornecedor (sem anuladas); conferência a três por linha da
ordem (quantidade contra o recebido, preço líquido, imposto, encargos, total) com tolerâncias da empresa; divergências
exigem excepção autorizada por outra pessoa, com a conferência repetida na decisão; validar fixa o câmbio da data da
factura, numera e soma a quantidade facturada à ordem; validada é imutável (correcção por nota de crédito no 9.9).
Devoluções e notas de crédito (9.9): a não conformidade parte de uma recepção confirmada (aceite que sai do stock ou
recusado que só se regista), exige evidência e, confirmada, faz uma única saída no Inventário (`returnToSupplier`,
idempotente, valorizada pela recepção de origem) e acerta a ordem (substituição volta a esperar; crédito deixa de
esperar e o facturado fica por creditar); a nota de crédito do fornecedor, sobre uma factura validada e ao seu câmbio,
credita quantidade ao preço da factura ou valor, nunca acima do facturado, e abate a facturação da ordem e o pendente.
Orçamento, obrigação e contabilidade (9.10): livro de compromissos por centro de custo e ano em que cada documento grava
só a diferença para o seu valor em aberto (a ordem tira à requisição, a factura à ordem — sem duplo bloqueio), verba com
bloqueio ou aviso; uma obrigação a pagar por factura validada, abatida por notas de crédito, com pagamentos da tesouraria
(`procurement.payables.pay`, até haver o módulo de Tesouraria); eventos `PROCUREMENT` idempotentes e repetíveis em que a
factura salda as recepções por facturar lançadas pelo Inventário e só lança diferenças (o stock nunca é lançado duas vezes).
Avaliação de fornecedores (9.11): indicadores calculados na hora das provas (recepções, devoluções, facturas e
propostas), com nota ponderada pelos pesos da empresa, em que os critérios sem provas não contam, e classe A–D; mapa
por período no âmbito do membro; publicação no âmbito da empresa como fotografia imutável, substituível por período.

## Vendas e facturação (módulo `sales`, Prompt 10)

Prompt 10 concluído em modo demonstrativo (ver `docs/reports/prompt-10.md` e o QA em `docs/reports/prompt-10-qa.md`, D-059 a D-072). Clientes (10.1): o cliente é o papel de venda de um
terceiro do módulo `partners` (um por terceiro, partilhado com o fornecedor), com moeda, prazo, segmento, limite de
crédito (permissão própria, com motivo) e estado (activo, bloqueado ou inactivo com motivo); moradas de facturação e
entrega (uma por omissão de cada tipo, índice único parcial); contactos no terceiro; versões só de acréscimo da
identidade fiscal e da morada de facturação, criadas quando a impressão digital muda, e o contrato `customerSnapshot`
para os documentos de venda guardarem a versão usada; segmentos configuráveis (`sales.settings`). Permissões
`sales.customers.read|manage|credit` e `sales.settings` no âmbito da empresa; funcionalidade `sales`; anexos com o
assunto `customer`. Preços e descontos (10.2): tabelas de preços (geral, segmento ou cliente; moeda, entidade, período, prioridade) com
preços por produto/variante e escalão, e regras de desconto automático; ambas activas só com a aprovação de outra
pessoa, imutáveis depois (gatilhos), copiadas para mudar preços; sobreposição com a mesma prioridade recusada na
aprovação; limites do desconto manual (cliente > segmento > geral, 0 % sem nenhum; a linha da tabela pode reduzir). O
contrato `resolvePrices` devolve o snapshot de preço por linha com impressão digital, sem gravar; permissões
`sales.prices.read|manage|approve`. Orçamentos (10.3): por entidade legal e comercial (âmbitos empresa, entidade ou
OWN); linhas com preço do motor e imposto por linha (até ao 10.5); aprovação só por excepção (descontos acima do limite
ou preço manual) e por outra pessoa; envio numerado pela série `SALES_QUOTE` (escolha explícita com várias), com cada
versão enviada fotografada e imutável; aceitação/recusa sobre a versão em vigor e dentro da validade; revisões com
versão nova e o mesmo número; conversão única em encomenda pelo contrato `acceptedQuote`/`markQuoteConverted`. Encomendas (10.4): estados separados
de ciclo, aprovação, reserva, entrega e facturação; quantidades por linha (encomendada, reservada, entregue, facturada,
fechada); confirmação com preços e limite de crédito (excepções aprovadas por outra pessoa) e número `SALES_ORDER`;
reserva, libertação e expedição só pelos contratos idempotentes do Inventário (`reserveForSale`,
`releaseSaleReservation`, `deliverSale`); serviços sem stock; expedições idempotentes e só de acréscimo; fecho do resto
e anulação que libertam reservas; permissões `sales.orders.read|manage|approve|fulfil`. Motor fiscal e séries (10.5):
impostos e retenções por país com taxas por vigência (do país ou da entidade) e motivos de isenção, todos com fonte legal
e confirmados por outra pessoa (nenhum valor pré-carregado); arredondamento por linha ou documento por entidade;
`resolveTaxes` usa só valores confirmados em vigor; séries fiscais por entidade, tipo e ano, só em modo SIMULAÇÃO, com
`allocateFiscalNumber` sem saltos, cronológico e protegido na base; permissões `sales.fiscal.read|manage|confirm`.
Facturas (10.6), emissão demonstrativa: estados de negócio, fiscal e de cobrança distintos; emissão que recalcula preços
e impostos, fotografa o cliente, fixa câmbio e vencimento, regista o facturado na encomenda (`recordInvoiced`, nunca
acima do entregue) e numera pela série fiscal em simulação, com impressão digital interna; emitida imutável na base;
stock só a partir de encomenda expedida, serviços sem encomenda; permissões `sales.invoices.read|manage|issue`. O
módulo não escreve em Inventário, Finanças nem Contabilidade: os blocos seguintes
usam os contratos desses módulos (`index.ts`). Recibos e factura-recibo (10.7): o registo de um recebimento fica pendente e só abate facturas
quando outra pessoa com `sales.receipts.confirm` o confirma (o contrato que a Tesouraria do Prompt 11 vai usar);
afectações só a facturas emitidas do mesmo cliente, entidade e moeda, nunca acima do valor por receber; o excedente é
adiantamento com saldo protegido (`advance_used ≤ advance_total`, aplicações só de acréscimo sob bloqueio); a
factura-recibo é um rascunho emitido na confirmação do seu recebimento (valor exacto, um só activo); registo
idempotente por chave e impressão digital; recibos numerados pela série `RECEIPT` em simulação; permissões
`sales.receipts.read|manage|confirm`. Notas e devoluções (10.8), três documentos distintos: a devolução física (`sales_returns`, só linhas
de stock, idempotente, pelo `returnFromSale` do Inventário; o devolvido deixa de ser facturável); a nota de crédito ou
débito sobre a factura original (linhas da factura por quantidade ou valor dentro do que resta, impostos da linha
original, série `CREDIT_NOTE`/`DEBIT_NOTE` em simulação, a de crédito emitida por outra pessoa, imutável); e o
reembolso do crédito restante, confirmado por outra pessoa. A factura emitida nunca muda: passa a corrigida e ganha
`credited_total`/`debited_total` (nunca descem); em dívida = a pagar + débitos − créditos − recebido. Permissões
`sales.notes.read|manage|issue`. Integração fiscal electrónica (10.9), só simulação: contrato `FiscalIntegrationProvider` (envio
idempotente → identificador de pedido → consulta assíncrona); disponível só o simulador local, com o adaptador AGT
registado e bloqueado; a emissão põe o documento na fila (`fiscal_submissions`, outbox na mesma transacção, um por
documento) com payload interno `SG-SIM-1` fotografado e validado; o processamento reclama com `SKIP LOCKED`, chama o
fornecedor fora da transacção e grava o resultado; falhas transitórias com espera crescente até ao máximo; decisão
final imutável que actualiza o estado fiscal do documento; contingência por entidade retém e depois liberta; comando
`fiscal:process` para o agendador. Cobranças (10.10): sem Finanças, as contas a receber são o contrato de leitura
`customerReceivables`/`creditExposure` calculado dos documentos (em dívida por factura com antiguidade, adiantamentos e
crédito de notas por usar, exposição na moeda do cliente), que o limite de crédito das encomendas passa a usar;
promessas de pagamento (nunca são pagamentos; estado cumprida/falhada calculado dos recebimentos confirmados) e
contactos de cobrança só de acréscimo; permissões `sales.collections.read|manage`. Facturação recorrente (10.11): contratos com periodicidade e versões de
preço/linhas datadas, aprovadas por outra pessoa e imutáveis; períodos calculados do início (sem deriva); geração por
período numa transacção própria com o contrato bloqueado (`SKIP LOCKED`), um só período gerado por índice, falhas
registadas; cria só rascunhos de factura (origem de preço `CONTRACT`), a emissão é sempre manual; comando
`sales:recurring`. Integração (10.12): cada facto de vendas que mexe em valores (emissão de factura/FR,
nota, recebimento e reembolso confirmados, uso de adiantamento) grava um evento com chave única em
`sales_accounting_events` na transacção do documento e envia-o ao motor de contabilização (origem `SALES`) num
savepoint; montantes na moeda funcional calculados do documento, equilibrados por construção; falhados repetem-se sem
duplicar e sem bloquear o documento; o custo das vendas é sempre do Inventário; `salesSettlements` é o contrato para o
futuro módulo Finanças; permissões `sales.integration.read|manage`. Documentos e relatórios (10.13): PDF
da factura/FR, da nota e do recibo só depois de finalizados, com a permissão de leitura do documento, gerado por
`SimplePdf` (agora com imagens JPEG/PNG para o logótipo da empresa) a partir do que ficou gravado (fotografia do cliente,
linhas, resumo de impostos, isenções com fonte, impressão digital interna); série em simulação diz-o em cada página e
os elementos fiscais oficiais (assinatura/código AGT, QR, menções de certificação) não são incluídos nem imitados.
Relatórios calculados na hora (`sales.reports.read` por entidade legal): vendas, dívidas, impostos por código à moeda
funcional (facturas e notas de débito menos notas de crédito), notas, recebimentos e reembolsos, comunicação fiscal;
exportação CSV (`;`, vírgula decimal, fórmulas neutralizadas) e Excel (XLSX escrito sem dependências) auditada sem o
conteúdo; `sendFile` é a resposta comum dos ficheiros privados. Configurações que nascem na primeira gravação são criadas com
`on conflict do nothing` antes de serem bloqueadas (D-072).

Prompt 11 em curso (ver `docs/reports/prompt-11.md`, D-073 a D-077). Módulo `finance`, funcionalidade `finance`. Tesouraria
(11.1): `financial_accounts` sobre `bank_accounts` aprovadas (uma vez) ou caixas; `cash_sessions` (uma aberta por
caixa, contagem com motivo na diferença); `treasury_categories`; `treasury_transactions` pendentes → confirmados por
outra pessoa (excepção: operador na sua sessão de caixa e diferenças de contagem), confirmado fixo e corrigido por
estorno (um por movimento), chave de pedido idempotente; saldo derivado por gatilho e não negativo salvo permissão;
`finance_accounting_events` (origem `FINANCE`, um por facto, falhados repetíveis, chaves completas a 0 quando não se
aplicam); identificadores bancários mascarados; permissões `finance.accounts.read|manage`, `finance.cash.operate`,
`finance.treasury.manage|confirm`; contrato `financialBalances`. Os pagamentos das Vendas, Compras e RH passam para as
Finanças na 11.3. Carteira de títulos (11.2): `finance_titles` um por origem validada (factura de venda emitida,
obrigação de compra, obrigação salarial; índice único por origem), copiado pelos contratos `salesTitleSources`,
`procurementTitleSources` e `payrollObligations` (as origens não dependem das Finanças); factos fixos, ajustes e
liquidado copiados em cada sincronização (antes de cada consulta, a pedido e pelo comando `finance:sync-titles`);
`finance_title_installments` em planos só de acréscimo (novo plano com motivo e soma igual ao total); antiguidade pelas
prestações e posição por contraparte; permissões `finance.titles.read|manage`; contrato `openTitles`. Pagamentos e recebimentos (11.3): `finance_payments` com afectações a títulos (mesmo sentido, moeda e
contraparte; ≤ em aberto; excedente só como adiantamento de cliente), registados e executados por outra pessoa; a
execução liquida cada título na origem pelos contratos `settleSalesReceipt`, `settleProcurementPayable` e
`settlePayrollObligation` (funções das origens no âmbito da transacção, as mesmas do pedido directo) e move a conta com
um movimento `SETTLEMENT` (sem evento próprio: a origem contabiliza), tudo ou nada; `finance_settings` por entidade
passa as liquidações para as Finanças e as origens recusam então o registo directo (`#shared/settlement_guard`,
registado em `start/module_hooks.ts`); permissões `finance.payments.read|manage|confirm`. Lotes de pagamento (11.4):
`finance_payment_batches` (rascunho → submetido → aprovado → executado, ou rejeitado/cancelado; transições e
segregação na base: quem preparou ou submeteu não aprova nem executa) com `finance_payment_instructions` (título a pagar
e montante ≤ em aberto; índice único parcial: um título num só lote activo); aprovado não paga; a execução exige saldo
para o lote todo e cria um pagamento das Finanças por contraparte (`createPaymentIn`/`executePaymentIn`, os mesmos do
pagamento individual), cada um num savepoint, com as linhas recusadas pela origem falhadas com o motivo; permissões
`finance.batches.read|manage|approve|execute`. Extractos bancários (11.5): formato do sistema `SG-EXTRACTO-1`
(`docs/formats/extracto-sg-1.md`, leitura pura em `finance/domain/statements.ts`); `finance_bank_statements` com o
ficheiro original (texto e SHA-256) e `CHECK` de saldos que fecham, únicos por ficheiro e número por conta; linhas com
referência única por conta; importação inteira ou nada, contínua com o último extracto da conta (sob bloqueio da conta),
fixa por gatilhos; só o último se anula; não mexe nos saldos da tesouraria; permissões `finance.statements.read|import`. Conciliação
bancária (11.6): `finance_reconciliations` (grupo de linhas e movimentos confirmados da mesma conta; `CHECK` de somas
iguais e nunca N:M; activa é fixa e só se desfaz com motivo) com `finance_reconciliation_items` (índices únicos
parciais: uma linha e um movimento numa só conciliação activa) e `finance_reconciliation_rules` por conta (janela de
datas e tolerância; sem regra, o estrito); a automática (pura, `finance/domain/reconciliation.ts`) só liga 1:1 quando
a escolha é única nos dois sentidos e guarda os critérios; a manual 1:N tem de fechar e pode executar recebimentos
pendentes (`executePaymentIn`, outra pessoa com `finance.payments.confirm`); tudo sob o bloqueio da conta; o extracto
com linhas conciliadas não se anula (serviço e gatilho); não mexe em saldos nem lança; permissões
`finance.reconciliation.read|manage`. Estornos (11.7a, D-082): `finance_payment_reversals` (pedido com motivo → executado ou
recusado por outra pessoa, anulado por quem pediu; um activo por pagamento); a execução desfaz nas origens pelos
contratos `reverseSalesReceipt` (recibo `REVERSED`, facturas em dívida), `reverseProcurementPayment` e
`reversePayrollPayment` (linhas negativas ligadas à original), contra-movimento do `SETTLEMENT` e pagamento `REVERSED`,
tudo ou nada; o recebido e o pago só descem dentro do estorno (`app.settlement_reversal` na transacção); permissão
`finance.payments.reverse`. Reembolsos (11.7b, D-083): `sales_refunds` do crédito de uma nota ou do adiantamento
de um recibo (`advance_refunded`, reservado pelos pendentes); as Finanças pagam-nos (`finance.payments.confirm`, outra
pessoa) pelo contrato `settleSalesRefund`, com um pagamento de saída ligado ao reembolso (`sales_refund_id`, único) e o
`SETTLEMENT` na conta; nas entidades que liquidam nas Finanças as Vendas recusam a confirmação directa. Adiantamentos a
fornecedores (11.7c, D-084): pagamento de saída sem títulos com `supplier_id` (fornecedor homologado), executado por
outra pessoa, que cria `finance_supplier_advances` (câmbio do dia; aplicado só sobe e ≤ valor) e o evento
`SUPPLIER_ADVANCE`; a aplicação a uma factura do mesmo fornecedor, entidade e moeda paga a obrigação nas Compras pelo
contrato `settleProcurementPayableByAdvance` (pagamento sem banco com `advance_ref`, evento `ADVANCE_APPLIED`) e fica em
`finance_supplier_advance_applications` (só de acréscimo); o estorno do pagamento só sem aplicações. Crédito e
cobrança (11.8, D-085): `finance_collection_policy_versions` por entidade (rascunho → submetida → aprovada por outra
pessoa; fixas na base; uma aprovada por data) com juro, base, tolerância, desconto e níveis; juros, desconto e nível
calculados na hora (`finance/domain/collections.ts`) sobre o calendário das prestações (`receivableSchedules`), nunca
cobrados; `finance_collection_actions` uma por título e nível (gerada de forma idempotente), feita ou cancelada com
resultado; permissões `finance.collections.read|manage|approve`. Orçamentos (11.9a, D-086):
`finance_budgets` um por entidade e exercício contabilístico; `finance_budget_versions` (rascunho → submetida →
aprovada por quem não submeteu nem criou → activa → substituída ou fechada; uma activa e uma em curso por orçamento,
garantido por índices parciais; fixas na base); `finance_budget_lines` conta de gastos/rendimentos × centro de custo
(opcional, `NULLS NOT DISTINCT`) × período NORMAL. A activação recalcula o consumo sob o bloqueio do orçamento
(compromissos e realizado em trânsito pelo contrato `procurementBudgetConsumption`, realizado contabilizado pelo
contrato `budgetActuals`, que exclui abertura e apuramento) e exige confirmação explícita se fica abaixo dele;
permissões `finance.budgets.read|manage|approve`. Execução (11.9b, D-087): o livro de compromissos das Compras grava a
data do documento (as linhas antigas contam em 1 de Janeiro do seu ano) e o orçamento lê-o pelas datas do exercício;
o realizado em trânsito de cada factura/nota é a parte de gastos dos montantes do seu evento contabilístico enquanto o
lançamento não estiver contabilizado (ou se foi estornado); o relatório, a reconciliação (regras de gastos sem centro de
custo, documentos, stock) e a exportação CSV são só de leitura pelos contratos da Contabilidade e das Compras. Controlo
das Compras (11.9c, D-088): as Compras consultam a porta `#shared/budget_gate` (registada pelas Finanças em
`start/module_hooks.ts`, sem importar as Finanças) nos aumentos por decisão; precedência orçamento das Finanças
(fechado → recusa; activo → disponível anual do centro de custo) > verba antiga do 9.10 (só de leitura) > política da
entidade (`finance_budget_settings`), pelo aumento líquido do centro de custo na transacção. Previsão de tesouraria
(11.10a, D-089): só leitura, calculada na hora pelos contratos das Vendas, Compras e Contabilidade e pela carteira;
13 semanas e meses até ao fim do exercício seguinte; cinco níveis de precedência sem dupla contagem; moeda funcional
à taxa mais recente, com os itens sem taxa listados; `finance_forecast_excluded_accounts` guarda só as contas do
orçamento sem efeito em caixa; permissões `finance.forecast.read|manage`. Cenários e versões (11.10b, D-090): pressupostos e linhas manuais por cima
da base calculada na hora (`finance_forecast_scenarios`, `finance_forecast_scenario_lines`); versões publicadas fixas
em `finance_cash_forecasts` (fotografia `jsonb`, gatilho que recusa alterar/apagar, número único por entidade e
cenário sob bloqueio); `finance.forecast.publish` sem aprovação de outra pessoa. Previsto vs real (11.10c, D-091): real = movimentos confirmados
depois da publicação, pela data-valor, com as transferências internas e as aberturas à parte; desvio % nulo com
previsto 0; câmbio separado do valor pela taxa gravada na versão; saldo mínimo por entidade
(`finance_forecast_thresholds`) com alertas na base, cenários e versões; CSV auditado pelo `toCsv` partilhado.

