# Relatório — Prompt 11 (finanças, tesouraria, bancos, crédito e orçamentos)

Estado: **Prompt 11 em curso** — 11.1 a 11.10 feitos (11.10 em 11.10a, 11.10b e 11.10c), no branch
`claude/pensive-clarke-5gm075`. Decisões D-073 a D-077 e D-081 a D-091.

O Prompt 11 não traz sub-blocos: pede o inventário AS-IS, o TO-BE com as dependências, uma proposta de sub-blocos e o
primeiro bloco viável de ponta a ponta. Esta é essa proposta.

## AS-IS (o que já existe e onde)

| Área                         | Já existe                                                                                                                                   | Onde / decisão                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Contas bancárias             | Cadastro por entidade e moeda, com aprovação por outra pessoa; IBAN/número; uma por omissão por moeda                                       | Configurações (Prompt 05), `bank_accounts` |
| Câmbios                      | Taxas por data (`rateOn`), versionadas por `valid_on`                                                                                       | Configurações (Prompt 05)                  |
| Contas a pagar — compras     | Uma obrigação por factura validada, abatida por notas de crédito; pagamentos registados nas Compras; contrato `procurementPayables`         | 9.10, D-056                                |
| Contas a pagar — salários    | Obrigações por lote e moeda no fecho; pagamentos registados no RH; contrato `payrollObligations`                                            | 7.9, D-032                                 |
| Contas a receber — vendas    | Calculadas dos documentos (antiguidade, adiantamentos, crédito); recebimentos com confirmação por outra pessoa; contrato `salesSettlements` | 10.7, 10.10, 10.12, D-065, D-068, D-070    |
| Limite de crédito, cobranças | Limite por cliente, exposição com contas a receber, promessas e contactos de cobrança                                                       | 10.1, 10.10                                |
| Verbas                       | Verba de compras por centro de custo e ano, compromissos sem duplo bloqueio                                                                 | 9.10, D-056                                |
| Contabilidade                | Motor de contabilização por regras da empresa (idempotente), reconciliação de contas do razão, diferenças cambiais                          | Prompt 06                                  |

Não havia: contas financeiras e caixas com saldo, movimentos de tesouraria, sessões de caixa, extractos, conciliação
bancária, carteira única de títulos, lotes de pagamento, orçamento geral, previsão de tesouraria.

## TO-BE e dependências

As Finanças passam a ser a fonte de verdade das **disponibilidades** (saldos de bancos e caixas) e das **liquidações**.
Os documentos que criam obrigações continuam nos seus módulos (Vendas emite, Compras valida, RH fecha); as Finanças
recebem cada obrigação **uma vez** pelos contratos que já existem, e passam a ser elas a executar pagamentos e
recebimentos. A Contabilidade recebe os eventos (origem `FINANCE`) e nunca lança duas vezes; o Inventário nunca mexe na
caixa.

Sub-blocos propostos (cada um com migração, regras, API, ecrãs, permissões, testes, E2E e documentação):

| Bloco                                                 | Conteúdo                                                                                                                                                                                                                                     | Depende de                               |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **11.1 Tesouraria**                                   | Contas financeiras (sobre bancos aprovados) e caixas; sessões de caixa com contagem; categorias; movimentos e transferências pendentes → confirmados por outra pessoa; saldo derivado; estorno por contra-movimento; eventos contabilísticos | Configurações, Contabilidade             |
| 11.2 Carteira de títulos                              | `Payable`/`Receivable` únicos por origem (factura de venda, obrigação de compra, obrigação salarial), prestações e vencimentos, antiguidade                                                                                                  | 11.1; contratos das Vendas, Compras e RH |
| 11.3 Pagamentos e recebimentos                        | Pagamento/recebimento individual, parcial e multi-documento com afectação por moeda e câmbio, sem excesso não autorizado; executa o movimento da 11.1; os módulos de origem deixam de registar pagamentos à parte (migração dos contratos)   | 11.2                                     |
| 11.4 Instruções e lotes de pagamento                  | Lote aprovado ≠ executado, segregação, lote duplicado impedido                                                                                                                                                                               | 11.3, Aprovações                         |
| 11.5 Extractos bancários                              | Importação de ficheiros com formato documentado, linhas únicas, saldo inicial/final conferido                                                                                                                                                | 11.1                                     |
| 11.6 Conciliação                                      | Automática só por critérios explicáveis (montante, referência, data), 1:N, ambiguidades para revisão, tolerâncias; confirma os recebimentos pendentes                                                                                        | 11.3, 11.5                               |
| 11.7 Adiantamentos, reembolsos e estornos financeiros | Sobre a carteira e os pagamentos                                                                                                                                                                                                             | 11.3                                     |
| 11.8 Crédito e cobrança                               | Políticas de cobrança (prazos, juros, descontos) versionadas; acções de cobrança sobre a carteira                                                                                                                                            | 11.2, 10.10                              |
| 11.9 Orçamentos                                       | Budget/versão/linhas, draft→submitted→approved→active→closed, compromissos e realizado sem dupla contagem (a verba de compras passa a contrato), revisões com histórico                                                                      | Contabilidade, 9.10                      |
| 11.10 Previsão de tesouraria                          | Cenários; previsão separada do saldo real                                                                                                                                                                                                    | 11.1–11.3, 11.9                          |
| 11.11 Painel e relatórios                             | Caixa, bancos, vencimentos, antiguidade, fluxo de caixa; exportações                                                                                                                                                                         | todos                                    |
| 11.12 Conector bancário                               | Só com documentação e consentimento; simulador local identificado como tal                                                                                                                                                                   | 11.5, 11.3                               |
| 11.13 QA                                              | Pagamento parcial, fornecedor partilhado entre entidades, lote duplicado, conciliação 1:N, orçamento excedido, multimoeda, reversões, concorrência, segregação, isolamento, reconciliação contabilística                                     | todos                                    |

**Primeiro bloco viável: 11.1.** Todos os outros precisam de contas com saldo e de movimentos confirmados, e a 11.1 só
depende do que já existe.

## 11.1 Tesouraria: contas, caixas e movimentos

Decisão D-073.

### Modelo e migração (`0066_create_finance_treasury`)

- `treasury_categories`: código único na empresa, sentido (entradas, saídas, ambos), estado.
- `financial_accounts`: entidade, filial opcional, tipo `BANK` (sobre uma conta bancária **aprovada** da entidade, uma
  só vez, na moeda dela) ou `CASH` (moeda escolhida), código único, saldo, "permite negativo", estado. Saldo, moeda,
  entidade, tipo, código e conta bancária são fixos (gatilho): o saldo só muda pelo gatilho dos movimentos.
- `cash_sessions`: uma aberta por caixa (índice parcial); abertura e fecho com esperado, contado e motivo obrigatório
  quando diferem (verificação na base); fechada é fixa.
- `treasury_transactions`: sentido, tipo (`OPENING`, `MANUAL`, `TRANSFER`, `CASH_DIFFERENCE`, `REVERSAL`), categoria,
  montante positivo, moeda, data-valor, referência, contraparte, transferência (par de pernas), estorno (um por
  movimento), estado `PENDING`/`CONFIRMED`/`CANCELLED`, quem confirmou e quando, chave do pedido única. A base recusa
  `confirmed_by = created_by` (excepto na sessão de caixa) e só deixa passar de pendente a confirmado ou cancelado;
  confirmado e cancelado são fixos e nada se apaga. O gatilho de saldo soma/subtrai ao confirmar; o saldo não fica
  negativo salvo se a conta o permitir (verificação na base).
- `finance_accounting_events`: um evento por facto confirmado (chave única), com montantes, lançamento e erro; lançado
  é fixo.

### Regras e API (`/api/v1/finance`, funcionalidade `finance`)

- **Registo ≠ confirmação.** Movimentos manuais, saldo inicial e transferências nascem pendentes; contam quando outra
  pessoa com `finance.treasury.confirm` os confirma (`SELF_CONFIRMATION`). A transferência confirma as duas pernas.
- **Caixa.** Só se mexe com a caixa aberta (`CASH_CLOSED`). Abrir e fechar pedem a contagem; a diferença entra como
  movimento confirmado ligado à sessão, com o motivo. O operador que abriu regista na sua sessão e o movimento conta
  logo (o controlo é a contagem no fecho). Não se fecha com movimentos pendentes.
- **Saldo.** Confirmar com saldo insuficiente é recusado (`INSUFFICIENT_FUNDS`) sob bloqueio das contas (ordem fixa,
  sem impasses); a verificação da base é a segunda barreira.
- **Correcção.** Pendente cancela-se com motivo; confirmado estorna-se com motivo (contra-movimento confirmado com a
  data de hoje, um por movimento; a transferência estorna as duas pernas; um estorno não se estorna).
- **Idempotência.** Cada registo traz `requestKey`: o mesmo pedido devolve o mesmo movimento; a mesma chave com outro
  conteúdo dá `IDEMPOTENCY_MISMATCH`.
- **Transferências** só entre contas da mesma entidade; em moedas diferentes indica-se o montante recebido.
- **Contabilidade.** Cada facto confirmado grava um evento e envia-o ao motor (origem `FINANCE`) num savepoint: sem
  regra ou câmbio fica `FAILED` com o motivo, sem bloquear o movimento, e repete-se sem duplicar. Eventos:
  `OPENING_BALANCE`, `MANUAL_IN`/`MANUAL_OUT`, `TRANSFER`, `CASH_OVERAGE`/`CASH_SHORTAGE` e `<evento>_REVERSAL`.
  Montantes na moeda funcional, com o conjunto completo de chaves da entidade (as não usadas a 0): `amount`,
  `cash`/`bank`, `account_<código>`, `category_<código>`; na transferência `out_*`/`in_*` e `fx_gain`/`fx_loss`.
- **Identificadores bancários** mascarados nas respostas (só os últimos 4 caracteres).
- Contrato `financialBalances(scope, entidade)` para os próximos blocos.

Permissões (âmbito da entidade legal): `finance.accounts.read`, `finance.accounts.manage` (categorias só com âmbito de
empresa), `finance.cash.operate`, `finance.treasury.manage`, `finance.treasury.confirm`.

### Interface

No domínio "Gestão Financeira", secção "Tesouraria":

- **Contas e caixas** (`/financas/contas`): lista com saldo e estado da caixa; ficha com saldo, banco mascarado,
  pendentes, abrir/fechar caixa com contagem (a diferença aparece antes de confirmar), alteração, movimentos e
  sessões; nova conta (banco aprovado ou caixa, saldo inicial opcional).
- **Movimentos** (`/financas/movimentos`): lista com filtros (estado, tipo, sentido, datas); novo movimento (diz se
  conta logo ou fica pendente); transferência; ficha com confirmar, cancelar e estornar, a outra perna e a
  contabilização com "Repetir".
- **Categorias de tesouraria**.

### Testes e evidências

- Unitários `finance_treasury_domain.spec.ts` (6): cêntimos e câmbio sem `float`, validações, contagem, montantes
  contabilísticos com todas as chaves e diferença de câmbio equilibrada, eventos, mascaramento.
- Funcionais `finance_treasury.spec.ts` (3):
  - contas sobre bancos aprovados (pendente recusado, uma vez por banco, código único); saldo inicial confirmado só
    por outra pessoa; validações; idempotência; duas saídas em paralelo acima do saldo: passa uma; a mesma
    confirmação em paralelo: passa uma; cancelamento; a base recusa alterar, apagar e mexer no saldo; estorno uma vez
    em paralelo; saldo = soma dos confirmados; auditoria;
  - caixa: fechada não mexe (`CASH_CLOSED`), abrir em paralelo dá 200 + 409, sobra com motivo, operador regista e conta
    logo, sem saldo não sai, fecho com pendentes recusado, falta com motivo, sessão fechada fixa, desactivação;
  - transferências na mesma moeda e com câmbio (perda de 500 lançada), evento falhado repetido e lançado uma vez,
    estorno da transferência com um evento, âmbito por entidade (404), transferência entre entidades recusada, sem
    permissão 403, outra empresa 404.
- `isolation_matrix`: 14 pedidos de outra empresa (contas, sessões, categorias, movimentos, transferências, eventos)
  dão 404. `routes_protection` com as 20 rotas.
- Frontend: `treasury-model.spec.ts`; teste da navegação actualizado (secção Tesouraria).
- Browser `p1101` (7 passos).

### Pendências

- Pagamentos e recebimentos continuam nos módulos de origem até à 11.3 (que os passa para as Finanças pelos
  contratos, sem duplicar).
- Sessão de caixa sem limite de diferença nem aprovação da diferença por outra pessoa (fica com motivo e auditoria).

## 11.2 Carteira de títulos

Decisão D-074.

### Diagnóstico

As origens já publicavam contratos para as Finanças, mas estreitos: `procurementPayables` só devolve o que está por
pagar, `customerReceivables` é por cliente, e `payrollObligations` serve como está. Para um registo com um título por
origem foram precisos dois contratos novos, `salesTitleSources` e `procurementTitleSources`. Devolvem os documentos que
criam obrigação, com os factos fixos e os valores que mudam.

### Modelo e migração (`0067_create_finance_titles`)

- `finance_titles`:
  - colunas: entidade, tipo (`RECEIVABLE`/`PAYABLE`), origem e id, referência, contraparte (terceiro), etiqueta,
    emissão, vencimento, moeda, câmbio da origem, valor, ajustes, liquidado, estado, plano em vigor e data da
    sincronização;
  - único por origem;
  - os factos são fixos (gatilho) e nada se apaga.
- `finance_title_installments`: planos numerados, só de acréscimo; o motivo é obrigatório a partir do plano 2.

### Regras e API (`/api/v1/finance/titles`)

- Sincronização das origens: antes de cada consulta, a pedido (`POST titles/sync`) e pelo comando
  `finance:sync-titles`. É idempotente e não duplica títulos sob concorrência.
- `GET titles`: filtros por tipo, estado (em aberto, vencido, liquidado), origem, contraparte, entidade e texto.
- `GET titles/:id`: calendário do plano em vigor, com o abatido e o atraso por prestação, e o histórico dos planos.
- `POST titles/:id/installments`: novo plano com motivo e soma igual ao total; recusado num título liquidado
  (`TITLE_SETTLED`); versão verificada.
- `GET titles/aging`: antiguidade por entidade, tipo e moeda, com o valor funcional, e posição por contraparte.
- Contrato `openTitles(scope, entidade, tipo)`.

Permissões: `finance.titles.read`, `finance.titles.manage`.

### Interface

Secção "Contas a receber e a pagar" no domínio Gestão Financeira:

- **Carteira de títulos**: lista com filtros, em aberto e atraso; ficha com a situação, a ligação ao documento de
  origem, as prestações e os planos anteriores, e o botão "Replanear prestações" (divisão em prestações iguais mensais,
  soma visível, motivo).
- **Antiguidade**: por entidade, tipo e moeda, e posição por contraparte.

### Testes e evidências

- Unitários `finance_titles_domain.spec.ts` (4):
  - o liquidado abate as prestações mais antigas;
  - total alterado depois do plano (débito e crédito);
  - liquidado acima do total;
  - escalões de antiguidade;
  - validação do plano.
- Funcionais `finance_titles.spec.ts` (2):
  - **criação e consulta:**
    - um título por origem (venda, compra, dois salariais), com consultas em simultâneo sem duplicados;
    - factos e vencido a 45 dias;
    - filtros e antiguidade (31–60 dias);
    - posição de um terceiro que é cliente e fornecedor (1 100 − 5 000 = −3 900);
    - sincronização a mais sem efeito;
    - âmbito por entidade, sem permissão 403, outra empresa 404;
  - **liquidado e planos:**
    - validações do plano;
    - dois replaneamentos em simultâneo: 200 + 409;
    - histórico dos planos;
    - recebimento parcial copiado e abatido na 1.ª prestação; liquidação total;
    - replanear um título liquidado é recusado;
    - a base recusa alterar factos e planos;
    - auditoria.
- `isolation_matrix`: 5 pedidos de outra empresa (título, replaneamento, carteira, antiguidade e sincronização de
  uma entidade alheia) dão 404. `routes_protection` com as 5 rotas.
- Frontend: `titles-model.spec.ts`; teste da navegação actualizado.
- Browser `p1102` (6 passos).

### Pendências

- O liquidado continua a vir das origens até à 11.3 (pagamentos e recebimentos nas Finanças).
- Prazos, juros e descontos por política versionada: 11.8.

## 11.3 Pagamentos e recebimentos

Decisão D-075.

### Diagnóstico

Os pagamentos viviam em três origens, cada uma com as suas regras e o seu evento contabilístico:

- **Vendas**: o recibo é registado e confirmado por outra pessoa, afecta as facturas, é numerado em simulação e guarda
  o excedente como adiantamento;
- **Compras**: pagamento com conta bancária na moeda da factura e câmbio do dia;
- **RH**: pagamento parcial com referência.

Copiar essas regras para as Finanças duplicaria a verdade. Por isso as Finanças passam a ter o documento de pagamento e
a tesouraria, e liquidam cada título chamando a origem.

### Modelo e migração (`0068_create_finance_payments`)

- `finance_settings` (por entidade): `settlement_in_finance`.
- `finance_payments`:
  - colunas: sentido, conta, contraparte, moeda, montante, adiantamento, data, meio, referência, notas, estado
    (pendente/executado/cancelado), quem executou, movimento da conta e chave do pedido única;
  - a base recusa que quem registou execute; executado e cancelado são fixos; nada se apaga.
- `finance_payment_allocations`: montante por título e o registo criado na origem (fixo depois de ligado).
- `treasury_transactions`: tipo `SETTLEMENT` com `payment_id` (um movimento por pagamento).

### Origens

- **Vendas**: `register`/`confirm` dos recibos passaram a `registerReceiptIn`/`confirmReceiptIn`. Contratos:
  - `settleSalesReceipt`: regista como quem preparou e confirma como quem executa, na mesma transacção;
  - `customerOfPartner`.
- **Compras**: `pay` passou a `payPayableIn`; contrato `settleProcurementPayable`.
- **RH**: `pay` passou a `payObligationIn`; contrato `settlePayrollObligation`.
- **Bloqueio do registo directo** quando a entidade liquida nas Finanças (`SETTLEMENT_IN_FINANCE`), por
  `#shared/settlement_guard` registado em `start/module_hooks.ts`.

### Regras e API (`/api/v1/finance`)

- `POST payments`: regista, pendente e idempotente.
  - Recusado: sem afectações, excedente não aceite, acima do em aberto, título de outro sentido, moeda diferente da
    conta, outra contraparte.
  - Uma transferência exige conta bancária; uma factura de fornecedor também.
  - A referência é obrigatória nos pagamentos e nos recebimentos que não são em numerário.
- `POST payments/:id/confirm`: executa (outra pessoa).
  - Liquida nas origens, cria o movimento `SETTLEMENT` e sincroniza a carteira.
  - Recusado com: `SELF_CONFIRMATION`, `INSUFFICIENT_FUNDS`, `CASH_CLOSED`, `OVER_PAYMENT`.
  - É tudo ou nada.
- `POST payments/:id/cancel`: pendente, com motivo.
- `GET payments`, `GET payments/:id`.
- `GET payments/options` (entidades e contas onde regista).
- `GET payments/open-titles` (títulos em aberto por sentido e entidade).
- `GET settings`, `PUT settings/:legalEntityId`.
- Na tesouraria, o movimento `SETTLEMENT` não se estorna (`SETTLEMENT_MOVEMENT`) e não tem evento contabilístico
  próprio.

Permissões: `finance.payments.read`, `finance.payments.manage`, `finance.payments.confirm`.

### Interface

- **Pagamentos e recebimentos**:
  - lista com filtros;
  - novo pagamento ou recebimento: entidade, conta, meio, referência, contraparte, títulos com "Tudo", adiantamento
    opcional nos recebimentos e resumo afectado/adiantamento;
  - ficha com executar e cancelar, os títulos e a marca "Liquidado na origem", e a ligação ao movimento da conta.
- **Liquidações por entidade**: passar para as Finanças ou voltar às origens, com confirmação.

### Testes e evidências

- Unitários `finance_payments_domain.spec.ts` (3):
  - pagamento todo afectado e referência;
  - recebimento com adiantamento aceite;
  - excesso e data futura;
  - validações gerais e contraparte.
- Funcionais `finance_payments.spec.ts` (2):
  - **recebimento** de 2 000 em duas facturas (1 100 + 550, adiantamento de 350):
    - validações e idempotência;
    - quem registou não executa;
    - duas execuções em simultâneo: 200 + 409;
    - nas Vendas, um recibo `RC` registado por quem preparou e confirmado por quem executou;
    - facturas pagas; conta 10 000 → 12 000; títulos liquidados;
    - um só evento contabilístico (o das Vendas);
    - o movimento não se estorna;
    - duas cobranças concorrentes da mesma factura: 200 + 409 `OVER_PAYMENT`;
    - cancelamento com motivo; fixo na base;
  - **pagamentos:**
    - fornecedor só de conta bancária, tudo afectado e da mesma contraparte;
    - **atomicidade**: data anterior à factura recusada pelas Compras na execução; nada muda (saldo, pagamentos nas
      Compras);
    - pagamento parcial e depois o resto, com o registo nas Compras de quem preparou;
    - salários: IRT parcial e `INSUFFICIENT_FUNDS`;
    - **liquidações nas Finanças**: recibo directo nas Vendas e pagamento directo nas Compras recusados
      (`SETTLEMENT_IN_FINANCE`); a outra entidade continua com o registo directo; o recebimento pelas Finanças
      continua (em numerário, na caixa);
    - âmbito e outra empresa.
- **Defeito encontrado pela matriz de isolamento e corrigido**: os títulos em aberto de uma entidade de outra empresa
  davam **500**. O âmbito de empresa passava a permissão e a sincronização lia uma entidade inexistente. Agora dá 404,
  e a sincronização ignora entidades que não existem.
- `isolation_matrix`: 6 pedidos novos (pagamento, execução, cancelamento, títulos em aberto, pagamento em conta alheia,
  definições) dão 404. `routes_protection` com as 9 rotas.
- Testes das origens (recibos, pagamentos das compras e dos salários) sem alterações e a passar.
- Frontend: `payments-model.spec.ts`; navegação.
- Browser `p1103` (5 passos).

### Pendências

- ~~Lotes de pagamento (11.4)~~ (feito); ~~extractos e conciliação (11.5–11.6)~~ (feitos).
- ~~Estornos de pagamentos executados (11.7a) e reembolsos pelas Finanças (11.7b)~~ (feitos).
- Pagamento em moeda diferente da do título (conversão na liquidação).
- **E2E intermitente p1009 (integração fiscal, Prompt 10.9):** voltou a falhar uma vez na regressão deste bloco, com
  a máquina sob carga (suite do backend e outros E2E em paralelo), e passou ao repetir sem carga. Na base, um clique em
  "Processar fila" enviou três notas mais antigas e parou sem reclamar a factura libertada da contingência, que já
  estava vencida. Nada se perde (o clique seguinte envia-a), mas um clique não devia parar antes do fim. A causa não
  está confirmada; fica proposta uma investigação à parte (fila fiscal, `processFiscalQueue`/`claim`). Este bloco não
  alterou esse código. **Resolvido** na verificação geral (`verificacao-geral-2026-12.md`).

## 11.4 Instruções e lotes de pagamento

Decisão D-076.

### Diagnóstico

O pagamento individual (11.3) liquida uma contraparte de cada vez, registado por uma pessoa e executado por outra.
Faltava juntar muitos títulos a pagar numa ordem só, aprová-la antes de pagar e executá-la sem que um título entre em
dois lotes nem seja pago duas vezes. Para não duplicar regras, a execução do lote reutiliza o pagamento do 11.3:
`payments_service.ts` passou a expor `createPaymentIn` (registo) e `executePaymentIn` (execução), que os pedidos
individuais continuam a usar.

### Modelo e migração (`0069_create_finance_payment_batches`)

- `finance_payment_batches`:
  - colunas: entidade, conta, moeda, data, meio, referência (obrigatória), descrição, estado, número de linhas, total,
    quem submeteu, aprovou e executou e quando, linhas pagas e falhadas, motivo da decisão, chave do pedido (única);
  - a base recusa que quem preparou ou submeteu aprove ou execute;
  - gatilho: só as transições válidas, estados finais fixos, total e linhas fixos fora do rascunho, nada se apaga.
- `finance_payment_instructions`:
  - colunas: lote, título, contraparte, montante, activa, estado (por executar, paga, falhou), pagamento gerado e
    motivo da falha;
  - únicas por lote e título; **índice único parcial** `(tenant_id, title_id) where active`: um título num só lote
    activo;
  - gatilho: apagar ou mudar o montante só com o lote em rascunho; linhas pagas ou falhadas fixas.

### Regras e API (`/api/v1/finance/batches`)

- `POST batches`: rascunho, idempotente pela chave (`IDEMPOTENCY_MISMATCH` com outra conta ou referência);
  numerário só numa caixa (`ACCOUNT_KIND`).
- `POST batches/:id/instructions`: junta ou altera títulos no rascunho.
  - Só títulos a pagar da entidade, na moeda da conta, até ao em aberto.
  - As facturas de fornecedor não se pagam em numerário.
  - Um título noutro lote activo: 409 `TITLE_IN_BATCH`.
- `POST batches/:id/instructions/:titleId/remove`: retira, no rascunho.
- `POST batches/:id/submit`: lote não vazio (`EMPTY_BATCH`); volta a ver o em aberto.
- `POST batches/:id/approve`: outra pessoa (`SELF_APPROVAL`); volta a ver o em aberto; aprovar não paga.
- `POST batches/:id/reject` e `POST batches/:id/cancel`: com motivo; libertam os títulos.
- `POST batches/:id/execute`: outra pessoa (`SELF_EXECUTION`); o saldo cobre o lote todo (`INSUFFICIENT_FUNDS`).
  - Um pagamento das Finanças por contraparte (registado em nome de quem preparou, executado por quem executa),
    cada um num savepoint.
  - O que a origem recusar fica **falhado com o motivo**; o resto é pago.
- `GET batches` (estado, entidade, pesquisa por referência), `GET batches/:id`, `GET batches/options` (entidades e
  contas onde prepara), `GET batches/:id/candidates` (títulos a pagar em aberto; os que estão noutro lote activo vêm
  marcados com a referência desse lote).

Permissões: `finance.batches.read`, `finance.batches.manage`, `finance.batches.approve`, `finance.batches.execute`.

### Interface

- **Lotes de pagamento** (Contas a receber e a pagar): lista com estado e pesquisa.
- **Novo lote**: entidade, conta com saldo, meio, data, referência e descrição; fica em rascunho.
- **Ficha do lote**:
  - estado, total, quem preparou, submeteu, aprovou e executou;
  - instruções com o estado de cada linha, o motivo da falha e a ligação ao pagamento gerado;
  - os pagamentos que a execução vai criar (um por contraparte);
  - no rascunho: juntar títulos (por contraparte, com "Tudo"; os de outro lote aparecem bloqueados com a referência)
    e retirar linhas;
  - submeter, aprovar e executar com confirmação (`ConfirmService`); rejeitar e cancelar com motivo.

### Testes e evidências

- Funcionais `finance_batches.spec.ts` (2):
  - **ciclo completo**:
    - validações, permissão e idempotência da criação;
    - títulos candidatos (sem os a receber) e marcados quando noutro lote;
    - instruções: acima do em aberto, título a receber e título de outra entidade recusados;
    - **lote duplicado**: o mesmo título noutro lote activo dá `TITLE_IN_BATCH`; dois lotes a pedi-lo ao mesmo tempo:
      200 + 409;
    - pesquisa por referência e estado;
    - submetido fixo;
    - **segregação**: quem preparou não aprova (`SELF_APPROVAL`) nem executa (`SELF_EXECUTION`), mesmo com as
      permissões; sem permissão, 403;
    - **concorrência**: duas aprovações e duas execuções em simultâneo: 200 + 409 cada;
    - **aprovado ≠ executado**: depois de aprovar, saldo e títulos iguais;
    - execução: dois pagamentos (fornecedor e IRT) registados por quem preparou e executados por quem executou;
      saldo 10 000 → 2 000; em aberto e `paid_amount` nas Compras certos;
    - executado fixo na base (total, estado e linhas); o título fica livre para outro lote;
  - **saldo, falhas e âmbito**:
    - 300 000 de salários numa conta com 10 000: `INSUFFICIENT_FUNDS`, nada pago; cancelamento com motivo;
    - **execução parcial**: o fornecedor foi pago em parte por outro lado entre a aprovação e a execução; a sua linha
      fica falhada com o motivo e sem pagamento, a do IRT é paga;
    - rejeição com motivo liberta o título para outro lote; um rejeitado não se aprova;
    - âmbito por entidade (404), sem permissão (403), outra empresa (404 e lista vazia).
- `isolation_matrix`: 10 pedidos novos dão 404 (lote, candidatos, instruções, retirar, submeter, aprovar, rejeitar,
  executar, cancelar, lote em conta alheia) e a lista vem vazia. `routes_protection` com as 12 rotas.
- Testes do 11.3 sem alterações e a passar depois da separação de `createPaymentIn`/`executePaymentIn`.
- Frontend: `batches-model.spec.ts` (pagamentos por contraparte sem vírgula flutuante; tons).
- Browser `p1104` (6 passos), três vezes seguidas:
  - preparar duas facturas de fornecedores pela API;
  - criar o lote no ecrã, juntar uma factura toda e outra em parte, ver os dois pagamentos e submeter;
  - noutro lote o título aparece bloqueado e a API recusa juntá-lo; esse lote é cancelado com motivo;
  - outra pessoa aprova (saldo igual) e executa: duas linhas pagas, saldo 20 000 → 16 720, em aberto 1 280 na
    segunda factura, pagamento executado e liquidado na origem;
  - telemóvel sem deslocamento horizontal.

### Pendências

- Ficheiro bancário do lote (formato do banco ou ISO 20022) e envio: ficam para o conector bancário (11.12), com os
  formatos oficiais verificados.
- Recebimentos em lote (cobranças) não entram neste bloco.
- Repetir só as linhas falhadas exige juntá-las a um lote novo (não há "repetir" no mesmo lote).
- Pagamento em moeda diferente da do título continua por fazer (11.3).

## 11.5 Extractos bancários

Decisão D-077. Formato descrito em `docs/formats/extracto-sg-1.md`.

### Diagnóstico

Não havia extractos: a tesouraria só conhecia os movimentos registados por dentro. A conciliação (11.6) precisa da
versão do banco, com linhas únicas e saldos que fecham. Os formatos dos bancos e o ISO 20022 (camt.053) não foram
verificados na documentação oficial. Por isso este bloco define um formato próprio e documentado, e não alega
compatibilidade com nenhum banco.

### Modelo e migração (`0070_create_finance_bank_statements`)

- `finance_bank_statements`:
  - colunas: entidade, conta, moeda, número, período, saldos inicial e final, totais de créditos e débitos, número de
    linhas, formato, nome, SHA-256 e conteúdo do ficheiro, estado (importado ou anulado), motivo e quem anulou, chave
    do pedido (única);
  - `CHECK`: saldo inicial + créditos − débitos = saldo final;
  - índices únicos parciais sobre os importados: ficheiro por conta e número por conta;
  - gatilho: importado é fixo, só passa a anulado com motivo; nada se apaga.
- `finance_bank_statement_lines`:
  - colunas: número da linha, data, data-valor, sentido, montante, descrição, referência, contraparte, activa;
  - referência única por conta entre as linhas activas (índice único parcial);
  - gatilho: só deixa de estar activa (na anulação); nada se altera nem se apaga.

### Regras e API (`/api/v1/finance/statements`)

- `POST statements/preview`: lê e confere sem gravar. Devolve o resumo, as primeiras 200 linhas e **todos** os
  problemas, cada um apontado à linha do ficheiro.
- `POST statements`: importa inteiro ou nada, idempotente pela chave. A conta fica bloqueada durante a importação.
  Recusas:
  - `UNBALANCED`, data fora do período, `FUTURE_PERIOD`;
  - `ACCOUNT_KIND` (só contas bancárias), `CURRENCY_MISMATCH`, `ACCOUNT_MISMATCH` (fim do identificador);
  - `STATEMENT_OVERLAP`, `STATEMENT_DISCONTINUITY`;
  - `STATEMENT_DUPLICATE` (ficheiro ou número), `LINE_DUPLICATE` (referência);
  - `IDEMPOTENCY_MISMATCH`.
- `POST statements/:id/cancel`: só o último da conta (`STATEMENT_NOT_LAST`), com motivo.
- `GET statements` (conta e estado), `GET statements/:id`, `GET statements/:id/lines` (paginado, com pesquisa),
  `GET statements/:id/file` (ficheiro original), `GET statements/options` (contas onde importa, com o último período e
  o último saldo).
- O extracto não cria movimentos nem altera saldos da tesouraria.

Permissões: `finance.statements.read`, `finance.statements.import`.

### Interface

- **Extractos bancários** (Tesouraria): lista com período, conta, saldos, movimentos e estado.
- **Importar**:
  - conta, com o que o próximo extracto tem de trazer (data de início e saldo inicial);
  - ficheiro; a conferência corre logo: períodos, saldos, créditos e débitos, problemas por linha ou "os saldos
    fecham";
  - modelo do ficheiro já preenchido para a conta.
- **Ficha**: saldos, ficheiro e SHA-256, descarregar o original, movimentos com pesquisa e anular (com motivo) o último.

### Testes e evidências

- Unitários `finance_statements_domain.spec.ts` (5):
  - ficheiro certo com BOM, aspas, vírgula decimal e `DD/MM/AAAA`;
  - saldos que não fecham (com a diferença), datas fora do período, referências repetidas;
  - linhas e metadados inválidos apontados pela linha;
  - formato, cabeçalho e tamanho;
  - datas impossíveis, CSV e identificador da conta.
- Funcionais `finance_statements.spec.ts` (2):
  - **importar e anular**:
    - opções só com contas bancárias;
    - pré-visualizar sem gravar, com os problemas;
    - recusas por conta de caixa, moeda, identificador, período futuro e saldos que não fecham; leitor sem permissão;
    - idempotência e `IDEMPOTENCY_MISMATCH`;
    - **duplicados**: o mesmo ficheiro; **continuidade**: período sobreposto, saldo inicial errado; referência noutro
      extracto;
    - **concorrência**: dois extractos da mesma conta ao mesmo tempo: 201 + 422 (`STATEMENT_OVERLAP`);
    - lista, linhas com pesquisa e ficheiro original igual ao importado;
    - a conta da tesouraria não muda; auditoria de cada importação;
    - anular: não o do meio (`STATEMENT_NOT_LAST`), não o leitor, com motivo; depois o mesmo ficheiro volta a entrar;
    - fixo na base: saldo, estado, apagar, linhas e extracto que não fecha;
  - **âmbito**: só a entidade B não vê nem importa na A (404), importa na sua conta; sem permissão 403; outra empresa 404.
- `isolation_matrix`: 6 pedidos novos (extracto, linhas, ficheiro, anular, pré-visualizar e importar em conta alheia)
  dão 404 e a lista vem vazia. `routes_protection` com as 8 rotas.
- Frontend: `statements-model.spec.ts` (dia seguinte, continuidade da cadeia, modelo, linha do problema).
- Browser `p1105` (6 passos), três vezes seguidas:
  - importar no ecrã com a conferência a fechar;
  - o ficheiro descarregado é igual ao importado; a tesouraria não mexe;
  - o extracto seguinte com saldo inicial errado é apontado e recusado, e o certo entra;
  - o mesmo ficheiro outra vez é recusado;
  - o extracto anterior não se anula, o último sim, com motivo;
  - o leitor vê sem importar nem anular;
  - no telemóvel, sem deslocamento horizontal.

### Pendências

- Formatos dos bancos e ISO 20022 (camt.053): só com a especificação oficial verificada, no conector bancário (11.12).
- ~~Conciliação das linhas com os movimentos e pagamentos (11.6)~~ (feita).
- Ficheiros acima de 700 KB têm de ser divididos (o ficheiro vai no corpo JSON).

## 11.6 Conciliação bancária

Decisão D-081.

### Diagnóstico

Os extractos (11.5) traziam a prova do banco e a tesouraria tinha os movimentos confirmados, mas nada os ligava: não
se sabia que linhas do banco já estavam explicadas, que movimentos ainda não tinham passado no banco, nem se a
diferença entre os dois saldos estava explicada. Os recebimentos registados ficavam pendentes até alguém os executar à
mão, mesmo quando o dinheiro já estava no extracto.

### Modelo e migração (`0071_create_finance_reconciliation`)

- `finance_reconciliation_rules`: uma por conta. Janela de datas (0–31 dias) e tolerância de montante. Sem regra vale o
  mais estrito.
- `finance_reconciliations`:
  - colunas: conta, entidade, tipo (automática ou manual), critérios (JSON), somas do extracto e da tesouraria, número
    de linhas e de movimentos, nota, estado, motivo e quem desfez;
  - `CHECK`: somas iguais, pelo menos dois itens, nunca N:M;
  - gatilho: activa é fixa, só passa a desfeita com motivo; nada se apaga.
- `finance_reconciliation_items`:
  - uma linha do extracto ou um movimento, com o montante com sinal;
  - índices únicos parciais: uma linha e um movimento numa só conciliação activa;
  - gatilho: só deixa de estar activo (ao desfazer); nada se altera nem se apaga.
- Gatilho novo nas linhas dos extractos: uma linha conciliada não deixa de estar activa (`LINE_RECONCILED`).

### Regras e API (`/api/v1/finance/reconciliation`)

- `GET accounts`: contas bancárias visíveis com as linhas por conciliar, o último extracto e os recebimentos pendentes.
- `GET accounts/:id` (área de trabalho):
  - resumo banco × tesouraria no período dos extractos;
  - regras da conta;
  - linhas e movimentos confirmados por conciliar (as 500 mais antigas de cada lado);
  - por linha, a proposta automática com os critérios, a ambiguidade com os candidatos, ou os candidatos próximos
    (tolerância);
  - recebimentos pendentes, com quem os pode executar.
- `PUT accounts/:id/rules`: janela e tolerância, com versão.
- `POST accounts/:id/auto`: conciliação automática 1:1 só para as escolhas únicas e explicáveis; devolve conciliadas,
  ambíguas e sem candidato.
- `POST matches`: conciliação manual.
  - 1:N, tem de fechar: `UNBALANCED` com a diferença, `MANY_TO_MANY`, `TOO_FEW`.
  - Só movimentos confirmados (`TRANSACTION_NOT_CONFIRMED`) e linhas activas da conta.
  - Recebimentos pendentes executados ao conciliar, por outra pessoa com `finance.payments.confirm`
    (`SELF_CONFIRMATION`). As somas conferem antes de executar.
  - `ALREADY_RECONCILED` quando uma linha ou movimento já está noutra conciliação.
- `GET matches` (conta e estado), `GET matches/:id` (com as linhas e os movimentos), `POST matches/:id/undo` (motivo).
- Anular um extracto com linhas conciliadas: `STATEMENT_RECONCILED`.

Permissões: `finance.reconciliation.read`, `finance.reconciliation.manage`.

### Interface

- **Conciliação bancária** (Tesouraria): contas com o saldo, o último extracto, as linhas por conciliar e os
  recebimentos pendentes.
- **Área de trabalho da conta**:
  - resumo: saldo final do banco, saldo da tesouraria no fim do período, diferença, o que está por conciliar de cada
    lado e o que fica por explicar;
  - regras (modal) e "Conciliar automaticamente" (com confirmação e o resultado);
  - selecção fixa no topo com as duas somas, a diferença, o estado ("pode conciliar", "vários a vários", "explique a
    diferença") e "Conciliar", que só fica activo quando fecha;
  - linhas do extracto com a sugestão (critérios em texto e "Escolher o par", ambiguidade, candidatos próximos com a
    diferença);
  - movimentos com o filtro "só os candidatos das linhas escolhidas";
  - recebimentos pendentes (bloqueados a quem os registou; confirmação antes de executar);
  - histórico com os critérios, a nota e "Desfazer" com motivo.

### Testes e evidências

- Unitários `finance_reconciliation_domain.spec.ts` (5):
  - regras sem vírgula flutuante;
  - automática única nos dois sentidos: referência que desempata, linhas disputadas, nada escolhido pela ordem,
    referências curtas ignoradas;
  - candidatos próximos só com tolerância;
  - grupo 1:N com comissão, N:M recusado, um só lado a somar zero;
  - resumo.
- Funcionais `finance_reconciliation.spec.ts` (2):
  - **ciclo completo**:
    - permissões (sem permissão 403; leitor não concilia);
    - propostas com critérios e ambiguidade; o movimento pendente não entra;
    - resumo antes e depois (tudo conciliado: diferença 0);
    - automática 3 + 1 ambígua, e a seguinte resolve a ambígua;
    - regras validadas, com versão, e a janela de 3 dias liga a linha com 2 dias de diferença;
    - candidato próximo com a diferença; `UNBALANCED`; comissão registada e 1:N fechado;
    - recusas: já conciliada, N:M, pendente, linha de outra conta;
    - **recebimento pendente**: quem o registou não o executa (`SELF_CONFIRMATION`); somas erradas não executam
      nada; conciliar executa-o, move a conta e a factura fica paga;
    - extracto conciliado não se anula (serviço e base); conciliação e itens fixos na base;
    - desfazer com motivo (leitor 403); o recebimento continua executado;
    - **concorrência**: a mesma linha e movimento ao mesmo tempo dá 201 + 409; automática em paralelo com a manual
      não duplica;
    - auditoria;
  - **âmbito**: só a entidade B não vê a conta da A (404); conta de caixa `ACCOUNT_KIND`; outra empresa 404 e listas
    vazias.
- `isolation_matrix`: 6 pedidos novos dão 404 (área de trabalho, regras, automática, conciliar, conciliação, desfazer)
  e as listas vêm vazias. `routes_protection` com as 8 rotas.
- Frontend: `reconciliation-model.spec.ts` (somas sem vírgula flutuante e estados da selecção; critérios em texto).
- Browser `p1106` (6 passos):
  - preparar pela API;
  - resumo e propostas; automática liga as duas únicas;
  - regras; diferença de 3 bloqueia; comissão e 1:N;
  - o recebimento pendente está bloqueado a quem o registou; outra pessoa concilia e executa, a factura fica paga e
    nada fica por explicar;
  - desfazer com motivo;
  - telemóvel sem deslocamento horizontal.

### Pendências

- **Decisão de negócio:** conciliar com diferença dentro da tolerância, e com que conta e categoria se lança a
  diferença. Por agora, regista-se o movimento que falta.
- Confirmar movimentos manuais pendentes ao conciliar (hoje confirmam-se primeiro na tesouraria).
- Executar pagamentos (saídas) pendentes ao conciliar com o débito do banco.
- Conciliação automática 1:N (soma de vários movimentos) não é feita: não é explicável sem regra.
- O movimento de saldo inicial (anterior ao primeiro extracto) fica na lista de movimentos por conciliar; o resumo
  compara-o com o saldo inicial do primeiro extracto ("diferença inicial"). Marcá-lo como coberto pelo saldo inicial
  do banco fica por decidir.

## 11.7 Adiantamentos, reembolsos e estornos

O bloco é grande e mexe nas três origens; segue o Contrato Universal ("decompor em subetapas e executar as
prioritárias"). Decisões do utilizador para todo o 11.7:

- estorno em todas as origens, incluindo os recibos de vendas;
- pedido e execução por pessoas diferentes;
- adiantamentos a fornecedores incluídos;
- reembolsos ao cliente pagos pelas Finanças nas entidades que já liquidam lá.

| Subetapa                                   | Estado        |
| ------------------------------------------ | ------------- |
| 11.7a Estorno de pagamentos executados     | feito (D-082) |
| 11.7b Reembolsos ao cliente pelas Finanças | por fazer     |
| 11.7c Adiantamentos a fornecedores         | por fazer     |

## 11.7a Estorno de pagamentos executados

Decisão D-082.

### Diagnóstico

Um pagamento executado pelas Finanças era final e as origens não desfaziam liquidações:

- um recibo de vendas confirmado não voltava atrás e o recebido da factura só subia (gatilho);
- os pagamentos de compras e de salários eram só de acréscimo e o pago só subia.

Uma transferência devolvida pelo banco ou um pagamento em duplicado não tinham correcção.

### Modelo e migração (`0072_create_finance_payment_reversals`)

- `finance_payment_reversals`:
  - colunas: pagamento, entidade, motivo, estado (pendente, executado, recusado, anulado), quem decidiu e quando,
    motivo da decisão, contra-movimento, chave do pedido (única);
  - `CHECK`: quem executa ou recusa ≠ quem pediu; só quem pediu anula; executado tem o contra-movimento;
  - índice único parcial: um pedido pendente ou executado por pagamento;
  - gatilho: decidido é fixo; nada se apaga.
- `finance_payments`: novo estado `REVERSED`; o gatilho só deixa passar de executado a estornado, sem mexer em mais
  nada.
- `procurement_payments` e `payroll_obligation_payments`: `reversal_of_id` (uma linha de estorno por pagamento, com
  montante negativo; `CHECK` do sinal).
- `sales_receipts`: novo estado `REVERSED` com motivo, quem e quando; o gatilho só deixa passar de confirmado a
  anulado.
- O recebido da factura e o pago da obrigação de compra só descem dentro da operação de estorno
  (`app.settlement_reversal`, local à transacção); fora dela a base recusa como antes.

### Regras e API

- `POST /finance/payments/:id/reversal` (`finance.payments.manage`): pede com motivo e chave idempotente.
  - Só executados (`INVALID_STATE`).
  - Um pedido activo por pagamento (`REVERSAL_EXISTS`).
  - Recibo com adiantamento já usado: recusado logo (`ADVANCE_USED`).
- `POST /finance/payment-reversals/:id/execute` (`finance.payments.reverse`, outra pessoa; `SELF_REVERSAL`):
  - desfaz cada liquidação na origem pelos contratos `reverseSalesReceipt`, `reverseProcurementPayment` e
    `reversePayrollPayment`, com o evento de estorno de cada origem;
  - contra-movimento do `SETTLEMENT` na conta (confirmado; em caixa, na sessão aberta);
  - estornar um recebimento exige saldo (`INSUFFICIENT_FUNDS`);
  - pagamento estornado e carteira sincronizada;
  - tudo ou nada; bloqueio pagamento → pedido → conta.
- `POST .../reject` (outra pessoa, com motivo) e `POST .../cancel` (quem pediu, com motivo).
- `GET /finance/payment-reversals` (estado) e `GET /finance/payment-reversals/:id`.
- A ficha do pagamento traz o último pedido de estorno e se se pode pedir.

Permissão nova: `finance.payments.reverse`.

### Interface

Na ficha do pagamento:

- secção "Estorno" com o estado, o motivo, quem pediu e quem decidiu, e a ligação ao contra-movimento;
- "Pedir estorno" (motivo), "Executar estorno" (confirmação com o efeito nas origens), "Recusar" e "Anular o
  pedido";
- o estado "Estornado" e, nos títulos, "Estornado na origem".

### Testes e evidências

- Funcionais `finance_reversals.spec.ts` (2):
  - **recebimento de vendas**:
    - pendente não se estorna;
    - motivo, permissão, idempotência, um pedido activo;
    - pedir não mexe em nada;
    - quem pediu não executa; duas execuções em simultâneo: 200 + 409;
    - conta devolvida, recibo anulado, facturas em dívida, títulos em aberto, contra-movimento, evento
      `RECEIPT_REVERSAL`;
    - fixo na base: pagamento, pedido, recibo e recebido da factura fora do estorno;
    - adiantamento usado: `ADVANCE_USED`;
    - auditoria;
  - **compras e salários**:
    - quem pede não recusa nem executa o seu; outra pessoa recusa; só quem pediu anula;
    - estorno do pagamento ao fornecedor: linha −3 000, obrigação em aberto, evento `PAYMENT_REVERSAL`, uma linha de
      estorno por pagamento (base);
    - estorno do IRT: obrigação por pagar outra vez;
    - saldo insuficiente: `INSUFFICIENT_FUNDS` e nada muda;
    - lista; outra empresa 404.
- `isolation_matrix`: 5 pedidos novos dão 404 (pedir, ver, executar, recusar e anular estorno alheio) e a lista vem
  vazia. `routes_protection` com as 6 rotas.
- Testes das origens (recibos, pagamentos de compras e de salários, lotes, conciliação) sem alterações e a passar.
- Frontend: `payments-model.spec.ts` (estados e tons do estorno).
- Browser `p1107` (5 passos), três vezes seguidas:
  - pedir no ecrã com motivo; quem pediu não executa;
  - outra pessoa executa: pagamento estornado, recibo anulado, factura em dívida, conta devolvida, "Estornado na
    origem";
  - recusa com motivo; o estorno pode voltar a ser pedido;
  - telemóvel sem deslocamento horizontal.
- Regressão E2E sem falhas: `p1103`–`p1106`, `p1007` e `p1010`.

### Pendências

- ~~11.7b (reembolsos ao cliente pelas Finanças) e 11.7c (adiantamentos a fornecedores)~~ (feitos).
- A anulação de recibos é em simulação; a comunicação real depende da especificação AGT.
- Lista própria de estornos no menu (hoje vê-se na ficha de cada pagamento e pela API).

## 11.7b Reembolsos ao cliente pelas Finanças

Decisão D-083.

### Diagnóstico

O reembolso do crédito de uma nota era registado e confirmado nas Vendas, mas não mexia em nenhuma conta: o dinheiro
devolvido não aparecia na tesouraria nem na conciliação. Não havia forma de devolver um adiantamento por usar.

### Modelo e migração (`0073_create_finance_refunds`)

- `sales_refunds`: `note_id` deixa de ser obrigatório e entra `receipt_id`. `CHECK`: exactamente uma das duas origens;
  chave do pedido única por recibo.
- `sales_receipts.advance_refunded`:
  - `CHECK`: usado + reembolsado ≤ adiantamento;
  - gatilho: o reembolsado só sobe.
- `finance_payments.sales_refund_id`: único (um pagamento por reembolso); só saídas (`CHECK`).
- A reversão da migração não apaga reembolsos de adiantamento: repõe a regra da nota obrigatória como `NOT VALID`.

### Regras e API

- `POST /sales/receipts/:id/refunds` (`sales.receipts.manage`): regista o reembolso de adiantamento.
  - Valor até ao disponível menos os pendentes (`OVER_REFUND`); meio, data e referência obrigatória para
    transferência, cartão ou cheque; chave idempotente.
  - O pendente reserva o adiantamento: aplicá-lo a outra factura dá `OVER_ADVANCE`.
- `POST /sales/refunds/:id/confirm|reject|cancel`: serve as duas origens. A confirmação directa é recusada nas
  entidades que liquidam nas Finanças (`SETTLEMENT_IN_FINANCE`).
- `GET /finance/refunds`: reembolsos pendentes visíveis, com a origem, quem registou e as contas onde quem pede os pode
  pagar.
- `POST /finance/refunds/:id/execute` (`finance.payments.confirm`, nunca quem registou: `SELF_CONFIRMATION`):
  - conta da entidade e da moeda: caixa para numerário, banco para os outros meios (`ACCOUNT_KIND`);
  - saldo (`INSUFFICIENT_FUNDS`) e, em caixa, sessão aberta;
  - na mesma transacção: confirmação nas Vendas pelo contrato `settleSalesRefund` (evento `REFUND`), pagamento das
    Finanças de saída ligado ao reembolso e `SETTLEMENT` na conta.
- O pagamento de um reembolso não se estorna (`REFUND_PAYMENT`). Um recebimento com adiantamento reembolsado ou com
  reembolso pendente também não (`ADVANCE_USED`).

### Interface

- **Reembolsos a clientes** (Finanças, contas a receber e a pagar): lista dos pendentes com a origem e quem registou;
  conta (só as com saldo suficiente) e "Pagar" com confirmação; "Outra pessoa paga" para quem registou.
- **Ficha do recibo** (Vendas): "Reembolsar adiantamento" (valor, meio, referência e data); lista dos reembolsos com o
  estado, "Confirmar" e "Anular"; o saldo mostra o reembolsado.

### Testes e evidências

- Funcionais `finance_refunds.spec.ts`:
  - recebimento com adiantamento e nota de crédito emitida; entidade a liquidar nas Finanças;
  - registo do reembolso da nota e do adiantamento: `OVER_REFUND`, idempotência, o pendente reserva
    (`OVER_ADVANCE`);
  - confirmação directa nas Vendas: `SETTLEMENT_IN_FINANCE`;
  - lista nas Finanças com as contas; sem permissão 403; quem não confirma não executa; caixa para transferência
    `ACCOUNT_KIND`;
  - pagamento da nota: conta −220, nota reembolsada, pagamento de saída, `SETTLEMENT`, estorno recusado
    (`REFUND_PAYMENT`);
  - adiantamento: duas execuções em simultâneo dão 200 + 409; conta −450; dois eventos `REFUND`;
  - recebimento com adiantamento reembolsado não se estorna;
  - fixo na base; quem registou não paga (`SELF_CONFIRMATION`) e anula nas Vendas; outra empresa 404.
- `isolation_matrix`: reembolso de adiantamento e pagamento de reembolso alheios dão 404; a lista vem vazia.
  `routes_protection` com as 3 rotas.
- **Teste intermitente corrigido na matriz de isolamento:** a "transferência de conta alheia" trocava o último carácter
  do id por `0`. Quando o id já acabava em `0`, a origem e o destino eram a mesma conta e dava 422 (1 em 16).
- Testes das notas (10.8), recibos, integração e estornos sem alterações e a passar.
- Frontend: `refunds-model.spec.ts` (origem e contas com saldo em cêntimos).
- Browser `p1108` (5 passos), três vezes seguidas:
  - reembolsar 300 do adiantamento no ecrã do recibo;
  - quem registou não paga; outra pessoa escolhe a conta e paga (conta 13 000 → 12 700);
  - o recibo mostra o reembolso pago e 500 disponíveis;
  - telemóvel sem deslocamento horizontal.
- Regressão E2E sem falhas: `p1107`, `p1103`, `p1007`, `p1008` e `p1010`.

### Pendências

- ~~11.7c (adiantamentos a fornecedores)~~ (feito).
- Ecrã de reembolsos já pagos (vêem-se em cada recibo ou nota e nos pagamentos).

## 11.7c Adiantamentos a fornecedores

Decisão D-084.

### Diagnóstico

Os adiantamentos de clientes existiam nas Vendas, mas não havia forma de pagar um fornecedor antes da factura nem de
usar esse dinheiro quando a factura chegasse.

### Modelo e migração (`0074_create_finance_supplier_advances`)

- `finance_payments.supplier_id`: pagamento de saída sem factura a um fornecedor; nunca é recebimento nem reembolso
  (`CHECK`).
- `finance_supplier_advances`:
  - um por pagamento; valor, câmbio do dia e aplicado;
  - `CHECK`: aplicado ≤ valor; estornado só sem aplicações;
  - gatilho: o aplicado só sobe; estornado é fixo; nada mais muda; nada se apaga.
- `finance_supplier_advance_applications`: factura, valor e o pagamento criado nas Compras; só de acréscimo.
- `procurement_payments`: `bank_account_id` passa a opcional e entra `advance_ref`; exactamente um dos dois (`CHECK`).
  A reversão da migração repõe o banco obrigatório como `NOT VALID`, sem apagar pagamentos por adiantamento.

### Regras e API (`/api/v1/finance/supplier-advances`)

- `GET options`: fornecedores homologados (pelo contrato das Compras).
- `POST /` (`finance.payments.manage`): regista o pagamento do adiantamento, que fica pendente.
  - Conta, fornecedor homologado (`SUPPLIER_NOT_APPROVED`), valor, data, meio e referência obrigatória; numa caixa, o
    meio é numerário.
  - Chave idempotente.
- **Execução:** `POST /finance/payments/:id/confirm`, por outra pessoa. A conta move-se, nasce o adiantamento e grava-se
  o evento `SUPPLIER_ADVANCE`.
- `GET /` (com saldo ou estornados) e `GET /:id`: aplicações e facturas em aberto do fornecedor nesta entidade e moeda.
- `POST /:id/apply` (`finance.payments.manage`):
  - até ao saldo (`OVER_ADVANCE`) e ao em aberto (`OVER_PAYMENT`);
  - só facturas deste fornecedor nesta entidade e moeda;
  - nas Compras, pagamento sem banco com o evento `ADVANCE_APPLIED`;
  - a conta não mexe.
- **Estorno (11.7a):** só sem aplicações (`ADVANCE_USED`). O saldo é anulado e grava-se o evento
  `SUPPLIER_ADVANCE_REVERSAL`.

### Interface

- **Adiantamentos a fornecedores** (contas a receber e a pagar):
  - lista com saldo e estado;
  - "Novo adiantamento" (conta, fornecedor homologado, valor, meio, referência e data), que abre o pagamento por
    executar.
- **Ficha do adiantamento:**
  - pago, aplicado e saldo;
  - facturas em aberto com o valor a aplicar (o menor entre o saldo e o em aberto) e "Aplicar" com confirmação;
  - aplicações e histórico.
- **Ficha do pagamento:** indica que é um adiantamento e liga ao saldo.

### Testes e evidências

- Funcionais `finance_supplier_advances.spec.ts`:
  - validações, permissão, fornecedor não homologado, opções e idempotência;
  - pendente sem mexer na conta; quem registou não executa; outra pessoa executa (conta −2 000, evento
    `SUPPLIER_ADVANCE`);
  - aplicação:
    - leitor 403; acima do saldo `OVER_ADVANCE`; factura de outra entidade recusada;
    - 1 500 à factura: nas Compras pago 1 500 sem banco, com a referência do adiantamento, evento `ADVANCE_APPLIED`;
      a conta não mexe; em aberto 3 500;
  - duas aplicações de 300 com 500 de saldo: 200 + 409;
  - estorno: com aplicações `ADVANCE_USED`; outro adiantamento sem aplicações estorna-se, o saldo é anulado e grava-se
    `SUPPLIER_ADVANCE_REVERSAL`; aplicar um estornado dá `INVALID_STATE`;
  - lista dos com saldo; fixo na base; outra empresa 404.
- `isolation_matrix`: ver e aplicar o adiantamento alheio e registar em conta alheia dão 404; a lista vem vazia.
  `routes_protection` com as 5 rotas.
- Testes de pagamentos, estornos, compras e conciliação sem alterações e a passar.
- Frontend: `supplier-advances-model.spec.ts` (valor aplicável sem vírgula flutuante; tons).
- Browser `p1109` (5 passos), três vezes seguidas:
  - preparar pela API (fornecedor homologado e factura de 2 280 validada);
  - registar no ecrã: fica por executar;
  - outra pessoa executa: conta 20 000 → 19 000, saldo 1 000;
  - aplicar 600: saldo 400, em aberto 1 680, a conta não mexe;
  - telemóvel sem deslocamento horizontal.
- Regressão E2E sem falhas: `p1103`, `p1104`, `p1107` e `p1108`.

### Pendências

- Devolução de um adiantamento pelo fornecedor (dinheiro que volta).
- Desfazer uma aplicação (hoje corrige-se com o fornecedor).
- Regras de contabilização dos eventos novos na empresa.

## 11.8 Crédito e cobrança

Decisão D-085.

### Diagnóstico

As Vendas já tinham a lista de devedores, as promessas e os contactos de cobrança (10.10), e o limite de crédito
existia no cliente (10.1). Faltavam as condições de cobrança configuradas e versionadas (juros de mora, tolerância,
descontos de pronto pagamento, níveis) e uma fila de acções gerada pela carteira.

### Modelo e migração (`0075_create_finance_collections`)

- `finance_collection_policy_versions`:
  - por entidade legal: data de início, juro anual (4 casas), base (360/365), tolerância, desconto (taxa e dias, sempre
    os dois ou nenhum), níveis (JSON), fonte, estado, quem submeteu e quem decidiu;
  - `CHECK`: valores, quem decide ≠ quem submeteu, motivo na recusa;
  - índice único parcial: uma aprovada por entidade e data;
  - gatilho: o rascunho altera-se ou apaga-se; submetida só passa a aprovada ou recusada sem mudar mais nada;
    aprovada e recusada são fixas.
- `finance_collection_actions`:
  - título, versão, nível, dias, acção, instruções, data, estado (por fazer, feita, cancelada), resultado e quem
    fechou;
  - índice único: uma por título e nível;
  - gatilho: fechada é fixa; nada se apaga.

### Regras e API (`/api/v1/finance`)

- `collection-policies`: `GET` (com "em vigor"), `POST`, `GET/PATCH :id` (só rascunho), `POST :id/submit`,
  `POST :id/approve` (outra pessoa; `SELF_APPROVAL`, `VERSION_EXISTS`) e `POST :id/reject` (motivo).
- `GET collections?legalEntityId&asOf&overdue`: títulos a receber em aberto com os dias de atraso, os juros
  calculados por prestação, o desconto possível e o nível atingido, pela versão aprovada em vigor à data. Sem versão,
  os juros vêm a `null`. Nada é cobrado.
- `POST collections/generate`: cria as acções em falta (uma por título e nível; idempotente, sob bloqueio da entidade)
  e cancela as abertas de títulos liquidados.
- `GET collection-actions` (entidade, estado), `POST collection-actions/:id/done` (resultado) e
  `POST collection-actions/:id/cancel` (motivo).
- Uma entidade de outra empresa indicada no pedido dá 404 (como no resto da API).

Permissões: `finance.collections.read`, `finance.collections.manage`, `finance.collections.approve`.

### Interface

- **Políticas de cobrança:**
  - versões com as condições, os níveis, a fonte e o estado ("em vigor");
  - "Nova versão" e "Alterar" (rascunho), com o editor de níveis que aponta os dias que não crescem;
  - "Submeter", e "Aprovar" ou "Recusar" (com motivo) para outra pessoa.
- **Cobrança:**
  - por entidade, os títulos com atraso, juros calculados, desconto possível e nível ("Sem política" quando não há
    versão em vigor);
  - "Gerar acções";
  - fila de acções com "Feita" (resultado) e "Cancelar" (motivo).

### Testes e evidências

- Unitários `finance_collections_domain.spec.ts` (4):
  - taxas com 4 casas sem vírgula flutuante;
  - validação da versão: níveis crescentes, desconto aos pares, fonte, base;
  - juro simples depois da tolerância, ao cêntimo, nas duas bases;
  - desconto dentro dos dias, versão em vigor e níveis atingidos.
- Funcionais `finance_collections.spec.ts`:
  - validações e permissões; rascunho alterável;
  - sem versão aprovada, sem juros;
  - submetida fixa; quem submeteu não aprova (`SELF_APPROVAL`); recusa com motivo; aprovação;
  - outra aprovada na mesma data `VERSION_EXISTS`; aprovada fixa na base; "em vigor";
  - carteira: juros 6,33 numa factura com 40 dias de atraso (12 %, tolerância 5, base 365), nível 2, desconto de
    11,00 na factura de hoje, filtro "só vencidos", em aberto inalterado;
  - acções:
    - geração em paralelo dá 2 + 0, e a repetição 0;
    - registar com resultado; fechada é fixa;
    - depois de a factura ser paga, a acção aberta é cancelada;
  - outra empresa 404 e listas vazias.
- `isolation_matrix`: ver, alterar e decidir a política, criá-la em entidade alheia, carteira e geração em entidade
  alheia, e fechar a acção alheia dão 404; as listas vêm vazias. `routes_protection` com as 12 rotas.
- **Defeito apanhado pelos testes de isolamento e corrigido:** a geração e a criação da política numa entidade de outra
  empresa davam 200 ou 422 em vez de 404. A RLS impedia que alguma coisa fosse lida ou criada, mas a resposta não era
  a da API.
- Frontend: `collections-model.spec.ts` (níveis crescentes, tons e rótulos).
- Browser `p1110` (5 passos), três vezes seguidas:
  - preparar pela API;
  - política no ecrã com dois níveis, submetida, sem "Aprovar" para quem submeteu;
  - outra pessoa aprova: em vigor;
  - cobrança: juros 6,33 só calculados; gerar as duas acções e registar a primeira;
  - telemóvel sem deslocamento horizontal.
- Regressão E2E sem falhas: `p1102`, `p1103` e `p1010`.

### Pendências

- Os juros cobrados e os descontos concedidos continuam a ser notas emitidas à mão nas Vendas.
- O atraso não se reparte entre versões da política: usa-se a versão em vigor na data pedida.
- Ligar as acções das Finanças aos contactos de cobrança das Vendas (10.10), se for preciso um só histórico.

## 11.9 Orçamentos

Decisão D-086. Antes de codificar fez-se uma auditoria de validação só de leitura (514 testes do backend e 244 do
frontend a passar, lint, formatação, tipos e builds sem erros; sem P0). Pendências da auditoria: P1-1 ano civil nas
Compras, P1-2 centro de custo que depende de `use_event_cost_center`, P1-3 bens de stock em inventário, P1-4 sem
`FinancialPeriod`; P2 `ReconciliationSession`, câmbio editável, `ApprovalPolicy` fixa. Decisões do utilizador: 1a 2a
3a 4a e D1a a D5a. Sub-blocos: **11.9a** modelo e ciclo, **11.9b** comprometido, realizado e relatórios, **11.9c**
controlo das Compras.

## 11.9a Orçamentos: modelo, ciclo e activação contra o consumido

### Modelo e migração (`0076_create_finance_budgets`)

- `finance_budgets`: um por entidade e exercício (`finance_budgets_year_unique`), código único na entidade, aberto ou
  fechado (com quem, quando e motivo), versão activa. Gatilho: a entidade e o exercício não mudam; fechado é fixo;
  nada se apaga.
- `finance_budget_versions`: número, versão de origem e motivo (obrigatório a partir da 2), moeda funcional, controlo
  BLOCK/WARN, estados DRAFT, SUBMITTED, APPROVED, REJECTED, ACTIVE, SUPERSEDED e CLOSED com quem e quando de cada passo,
  lista do que ficou abaixo do consumido na activação. CHECK: quem decide ≠ quem submeteu e ≠ quem criou. Índices
  parciais: uma ACTIVE e uma em curso por orçamento. Gatilho: só as transições do ciclo; fora do rascunho o conteúdo
  não muda; só um rascunho se apaga.
- `finance_budget_lines`: conta × centro de custo (opcional) × período, `numeric(20,2)` ≥ 0; única por versão com
  `NULLS NOT DISTINCT`. Gatilho: só se mexe enquanto a versão é rascunho.

### Regras e API (`/api/v1/finance`)

- `GET budgets`, `GET budgets/options` (exercícios com períodos NORMAL, contas orçamentáveis, centros de custo activos),
  `POST budgets` (cria com a versão 1 em rascunho), `GET budgets/:id`, `POST budgets/:id/revisions` (motivo),
  `POST budgets/:id/close` (motivo).
- `GET budget-versions/:id`, `PUT budget-versions/:id/lines` (substitui as linhas e o controlo de um rascunho),
  `POST budget-versions/:id/discard`, `GET budget-versions/:id/check` (aviso), `POST budget-versions/:id/submit|approve|
  reject|activate`.
- Contratos novos: `budgetableAccounts`, `fiscalYearsForBudget` e `budgetActuals` (Contabilidade);
  `procurementBudgetConsumption` (Compras: comprometido e realizado em trânsito por centro de custo).
- Erros: `BUDGET_EXISTS`, `CODE_TAKEN`, `SELF_APPROVAL`, `REVISION_IN_PROGRESS`, `NO_ACTIVE_VERSION`,
  `BUDGET_BELOW_CONSUMPTION`, `VERSION_IN_PROGRESS`, `BUDGET_CLOSED`, `INVALID_STATE`; validação `ACCOUNT`,
  `COST_CENTER`, `REQUIRED`, `PERIOD`, `AMOUNT`, `DUPLICATE`, `TOO_MANY`, `EMPTY`.

### Interface

- **Orçamentos** (`/financas/orcamentos`, secção "Orçamento" da Gestão Financeira): lista com a versão activa (gastos,
  rendimentos, controlo) e a versão em curso; criação com entidade, exercício aberto, código, nome e controlo.
- **Orçamento** (`/financas/orcamentos/:id`): versões; grelha conta × centro de custo × mês com total por linha,
  editável no rascunho; guardar, submeter, descartar, aprovar (com a lista do que fica abaixo do consumido), recusar com
  motivo, activar (se a API responde `BUDGET_BELOW_CONSUMPTION`, mostra a lista e pede uma segunda confirmação
  explícita), abrir revisão e fechar com motivo; histórico de auditoria.

### Testes e evidências

- Unitários `finance_budgets_domain.spec.ts` (3): cabeçalho; linhas (conta, centro exigido, período, valor exacto,
  duplicados sem centro, zeros); totais e o que fica abaixo do consumido (anual por centro, por conta sem centro,
  rendimentos sem teto, centro retirado pela revisão).
- Funcionais `finance_budgets.spec.ts` (4):
  - estrutura: 12 períodos, só contas de gastos/rendimentos movimentáveis, `BUDGET_EXISTS`, validações das linhas,
    unicidade com centro nulo na base, leitor sem alterar;
  - ciclo: quem prepara não aprova; aprovar, activar; linhas e versão fixas na base; revisão exige motivo; uma só em
    curso (`REVISION_IN_PROGRESS`); quem criou a revisão não a aprova nem recusa mesmo que outro a submeta
    (`SELF_APPROVAL`, e CHECK na base); v2 activa e v1 substituída; recusa com motivo; descartar só revisões; uma
    activa;
  - activação (D2a): CC1 com compromisso 1 500 + razão 200 = 1 700 > 1 000; CC2 só o trânsito 300 (o facturado já
    contabilizado não conta pelas Compras); conta 621 sem centro 700 > 500; aviso no `check`; activação recusada com
    os 3 casos e a versão continua aprovada; com confirmação fica activa com a lista na versão e na auditoria; revisão
    que retira o CC1 também é acusada;
  - fecho: recusado com versão em curso; sem permissão 403; sem motivo 422; fechado e fixo na base; revisão depois do
    fecho `BUDGET_CLOSED`; pessoa com âmbito noutra entidade recebe 404 e listas vazias.
- `isolation_matrix`: lista, opções, criação, detalhe, revisão, fecho, versão, verificação, linhas e as 5 transições
  noutra empresa dão 404. `routes_protection` com as 14 rotas.
- Frontend: `budgets-model.spec.ts` (valores sem float, grelha ida e volta, linhas repetidas/sem conta/inválidas);
  `navigation.spec.ts` actualizado com a secção nova "Orçamento".
- Browser `p1111` (6 passos), três vezes seguidas sem erros na consola: preparar pela API (plano, exercício, centro de
  custo); criar e preparar no ecrã (1 500,00), submeter, sem "Aprovar" para quem preparou; outra pessoa aprova e
  activa; lançamento contabilizado de 2 000 na oficina; revisão com motivo, aviso "falta 1 000,00" na aprovação,
  activação com segunda confirmação e a lista gravada; telemóvel sem deslocamento horizontal.
- Regressão E2E sem falhas: `p1110`, `p0910` (verbas de compras) e `p1102`.

### Pendências

- **11.9b:** relatório orçado / comprometido / realizado / disponível / desvio por conta, centro de custo e mês, com
  exportação; data do documento nos compromissos das Compras (fim do ano civil, P1-1); vista de reconciliação Compras ×
  razão com alerta para regras de gastos sem `use_event_cost_center` (P1-2); testes explícitos dos dois fluxos de D1a —
  (a) factura de serviço contabilizada directamente em gasto com centro de custo e (b) factura de stock contabilizada
  em inventário seguida de saída do armazém para o centro de custo; teste do realizado com o encerramento do exercício
  (abertura e apuramento fora).
- **11.9c:** porta `BudgetGate` em `#shared` registada pelas Finanças; precedência orçamento activo > verba do 9.10 >
  política da entidade sem orçamento (ALLOW/WARN/BLOCK, por omissão ALLOW); `BUDGET_CLOSED` nas Compras; ecrã de
  verbas do 9.10 só de leitura; adaptação justificada do teste do 9.10.
- **Bloco de fecho do Prompt 11 (pedido pelo utilizador, depois de 11.9a → 11.9b → 11.9c):** P1-4 `FinancialPeriod`,
  `ReconciliationSession` (11.6) e a suite E2E (Playwright) completa antes do Prompt 12. O utilizador chamou-lhe 11.10;
  no plano acima o 11.10 era a previsão de tesouraria (e seguiam-se 11.11 painel, 11.12 conector e 11.13 QA) — falta
  decidir a numeração e se esses blocos ficam, mudam de lugar ou saem.

## 11.9b Orçamentos: comprometido, realizado, trânsito, relatórios e reconciliação

Decisão D-087. Branch recomeçado do `main` (`66de280`). O controlo das Compras (9.10) não foi alterado: fica para o
11.9c.

### Modelo e migração (`0077_add_procurement_commitments_document_date`)

- `procurement_commitments.document_date` (data), preenchida em todas as linhas novas; `CHECK … NOT VALID` obriga as
  novas sem validar as antigas; índice por entidade e data. O livro continua só de acréscimo; as linhas antigas contam
  em 1 de Janeiro do seu ano.

### Contratos (só leitura, sem ciclos)

- Contabilidade: `budgetActuals` com a origem; `expenseRulesWithoutCostCenter`; `entryExpenseSplit`.
- Compras: `procurementBudgetCommitments` (comprometido por centro de custo e data), `procurementBudgetDocuments`
  (facturas e notas com a parte de gastos e de stock tiradas dos montantes do evento, estado contabilístico e
  trânsito), `procurementBudgetConsumption` (por datas).
- As Finanças só lêem por estes contratos (`budget_execution_inputs.ts`); as regras de agregação são puras
  (`finance/domain/budget_execution.ts`) e a activação do 11.9a passou a usá-las.

### Regras e API (`/api/v1/finance/budgets/:id`)

- `GET report?versionId`, `GET reconciliation`, `GET report/export?versionId` (CSV auditado).
- Trânsito enquanto o lançamento não está no razão (sem evento, PENDING, FAILED, DRAFTED ou estornado); o que decide
  é o lançamento POSTED, não o estado do evento — apanhado antes dos testes: um rascunho contabilizado na
  Contabilidade ficava com o evento DRAFTED e contaria duas vezes.

### Interface

- **Execução do orçamento** (`/financas/orcamentos/:id/execucao`, a partir do detalhe): versão, exportar CSV;
  separador Execução (resumo, centros de custo com o disponível, grelha conta × centro × mês com realizado / orçado,
  gastos sem centro); separador Reconciliação (regras de gastos sem centro de custo, documentos com alertas, bens em
  stock por centro); estados a carregar / vazio / erro.

### Testes e evidências

- Unitários `finance_budget_execution_domain.spec.ts` (2): período pela data; agregação por conta, centro e sem
  centro, trânsito negativo de nota de crédito, documento já no razão não conta duas vezes, rendimentos; consumo da
  activação.
- Funcionais `finance_budget_execution.spec.ts` (4), com os fluxos reais das Compras, do Inventário e da Contabilidade:
  - **serviço:** requisição (comprometido 2 000) → ordem (2 000, sem duplicar) → recepção → factura sem regra
    (FAILED, trânsito 2 000) → regra sem lançamento automático (DRAFTED, trânsito) → rascunho contabilizado por outra
    pessoa (trânsito 0, realizado 2 000, disponível sempre 13 000) → nota de crédito de 500 (realizado 1 500) →
    estorno do lançamento da factura (REVERSED, volta ao trânsito, disponível igual); compromissos novos com data;
  - **bem em stock (D1a):** requisição e ordem (comprometido 4 000) → recepção (stock, não gasto) → factura (salda as
    recepções: comprometido 0, nem trânsito nem gasto) → requisição interna aprovada por outra pessoa e saída de 3
    para o centro de custo (realizado 3 000 em consumos); reconciliação: comprado 4 000, saído 3 000;
  - **moeda estrangeira** (USD a 912,3456: 10,55 → 9 625,25 comprometido e depois realizado); lançamentos nos
    períodos de abertura e de encerramento (origem YEAR_CLOSE) ignorados; linha antiga sem data em Janeiro; linha nova
    sem data recusada; alerta P1-2;
  - **exportação CSV:** cabeçalho, nome malicioso `=HYPERLINK(...)` neutralizado, negativo `-250,00` como número,
    auditoria; outra entidade 404 no relatório, na reconciliação e na exportação; sem permissão recusado; versão de
    outro orçamento 404 e inválida 422.
- `finance_budgets.spec.ts` (11.9a) ajustado ao trânsito novo: o documento "já contabilizado" passa a estar ligado a
  um lançamento contabilizado a sério (antes era só o estado do evento).
- `isolation_matrix` com relatório, exportação e reconciliação de outra empresa (404); `routes_protection` com as 3
  rotas.
- Frontend: `budgets-model.spec.ts` (rótulos e tons dos alertas, negativos).
- Browser `p1112` (5 passos), três vezes seguidas sem erros na consola: preparar pela API; execução no ecrã
  (realizado 1 200, disponível 3 800); exportar CSV (BOM, cabeçalho, valores); reconciliação com o alerta da regra;
  telemóvel sem deslocamento horizontal. Regressão E2E sem falhas: `p1111`, `p0910`, `p1110`.

### Pendências

- **11.9c:** porta `BudgetGate`, precedência orçamento activo > verba do 9.10 > política da entidade, `BUDGET_CLOSED`
  nas Compras, ecrã de verbas do 9.10 só de leitura.
- **Bloco de fecho do Prompt 11:** `FinancialPeriod` (P1-4), `ReconciliationSession` (11.6) e a suite E2E completa;
  falta decidir a numeração face ao plano (11.10 previsão, 11.11 painel, 11.12 conector, 11.13 QA).
- **Limite conhecido (decisão de negócio):** depois de estornar o lançamento de uma factura, a factura volta ao trânsito;
  se o mesmo gasto for lançado de novo à mão (sem ligação à factura), conta duas vezes até a factura ser tratada. A
  reconciliação mostra a factura como "Lançamento estornado / em trânsito". Falta decidir como se volta a contabilizar
  uma factura estornada (novo evento ligado à factura, ou nota de crédito nas Compras).

## 11.9c Orçamentos: controlo das Compras

Decisão D-088. Base: o commit do 11.9b (`3664a74`; o PR #9 ainda estava aberto quando o bloco começou).

### Decisões do utilizador sobre as pendências do 11.9b

- **Factura com o lançamento estornado:** nunca um lançamento manual avulso. Erro só contabilístico (conta, centro de
  custo, período) → novo evento ligado à factura; factura anulada ou corrigida comercialmente → nota de crédito nas
  Compras. A reconciliação já mostra estas facturas como "Lançamento estornado" e "Em trânsito"; falta o fluxo de novo
  evento ligado à factura (registado para o bloco de fecho 11.11).
- **Numeração:** 11.10 continua a ser a previsão de tesouraria (`CashForecast`, `ForecastScenario`); 11.11 é o bloco de
  fecho das Finanças (`FinancialPeriod`, `ReconciliationSession` do 11.6, re-contabilização ligada à factura e a suite
  E2E completa) antes do Prompt 12. O painel, o conector bancário e o QA do plano original ficam para esse fecho ou
  para decidir nessa altura.
- **CSV:** confirmado e coberto por teste (`export_csv_injection.spec.ts`): os textos começados por `=`, `+`, `-`, `@`,
  tabulação ou retorno saem com apóstrofo; os números (também negativos) saem como números.

### Modelo e migração (`0078_create_finance_budget_settings`)

- `finance_budget_settings`: política por entidade para compras sem orçamento (ALLOW, WARN, BLOCK; sem linha = ALLOW).

### Regras e API

- Porta `#shared/budget_gate` registada pelas Finanças; as Compras consultam-na em `syncCommitments` (só nos aumentos
  por decisão) com a precedência orçamento das Finanças (fechado/activo) > verba do 9.10 > política da entidade, pelo
  aumento líquido do centro de custo na transacção.
- Erros: `BUDGET_CLOSED`, `BUDGET_EXCEEDED` (com o código do orçamento), `NO_BUDGET`, `BUDGET_MOVED_TO_FINANCE`.
- `GET/PUT /api/v1/finance/budget-settings`.

### Interface

- Orçamentos (Finanças): "Compras sem orçamento" — escolher a entidade, ver e (com `finance.budgets.approve`) mudar a
  política.
- Orçamento de compras (Compras): só de leitura, com o aviso e a ligação para os orçamentos das Finanças.

### Testes e evidências

- Funcionais `finance_budget_control.spec.ts` (5): orçamento activo manda sobre a verba antiga (BLOCK recusa com o
  código do orçamento e deixa a requisição por aprovar; revisão WARN deixa passar e regista); orçamento fechado
  (recusa com WARN, a ordem que converte uma requisição aprovada passa, a ordem acima do aprovado é recusada, cancelar
  liberta); sem orçamento (ALLOW por omissão, política com RBAC e validação, BLOCK → `NO_BUDGET`, verba antiga decide
  quando existe, orçamento em rascunho não conta, WARN regista; outra entidade 404); concorrência (duas aprovações de
  2 000 em paralelo com 3 000 de orçamento: 200 + 409, comprometido 2 000); verbas antigas 409 sem mexer nos dados.
- Unitário `export_csv_injection.spec.ts`; `architecture` com a regra "Compras não importam Finanças".
- `procurement_finance.spec.ts` (9.10) adaptado com justificação: criar/alterar verbas dá 409; a verba passa a ser
  dado histórico inserido directamente; o resto do fluxo (compromisso sem duplo bloqueio, BLOCK, WARN, realizado)
  fica igual e prova o recurso D5a.
- `procurement_lifecycle.spec.ts` (QA 9.12) adaptado: a verba do ciclo completo é dado histórico; a corrida
  "verbas duplicadas em simultâneo" passou a ser sobre os orçamentos das Finanças (mesma entidade e exercício em
  paralelo: 201 + 409 `BUDGET_EXISTS`, nunca 500), que os substituem.
- `isolation_matrix` com a política de outra empresa (ver e alterar: 404); a verba alheia continua 404.
- **Defeito apanhado pela matriz de isolamento e corrigido:** alterar uma verba de outra empresa passou a dar 409 em
  vez de 404 (revelava que existia); agora verifica a visibilidade antes de recusar.
- Browser `p1113` (5 passos), três vezes sem erros na consola: requisição de 1 500 recusada no ecrã pelo orçamento de
  1 000 (passa em 500) e continua por aprovar; política mudada para "avisar"; verbas das Compras só de leitura com a
  ligação; telemóvel sem deslocamento horizontal.
- `p0910` adaptado ao orçamento das Finanças (entidade própria, orçamento activo, recusa "Passa o orçamento",
  valores pela execução; a factura de bens em stock deixa o disponível em 11 000 — D1a). Regressão sem falhas:
  `p0910`, `p0902`, `p1111`, `p1112`.

### Pendências (bloco de fecho 11.11)

- Re-contabilização de uma factura com o lançamento estornado por um novo evento ligado à factura.
- `FinancialPeriod` (P1-4), `ReconciliationSession` (11.6) e a suite E2E completa.

## 11.10 Previsão de tesouraria

Decisões do utilizador: P1a, P2a, P3a, P4a, P5a, com cinco salvaguardas (D-089). Sub-blocos: **11.10a** previsão base
(só leitura), **11.10b** cenários e versões publicadas, **11.10c** previsto vs real.

## 11.10a Previsão de tesouraria base

Decisão D-089. Branch recomeçado do `main` (`5e5e897`).

### Modelo e migração (`0079_create_finance_forecast_settings`)

- `finance_forecast_excluded_accounts`: contas do orçamento sem efeito em caixa, por entidade (única por conta).
  Nenhum dado da previsão é gravado.

### Contratos (só leitura, sem ciclos)

- Vendas: `salesForecastPromises`, `salesForecastItems` (encomendas por facturar, recorrência e os contratos sem preço
  fixo).
- Compras: `procurementForecastOrders`.
- Finanças: `titleSchedules` (prestações em aberto dos títulos a receber e a pagar).
- Regras puras em `finance/domain/forecast.ts` (períodos, cobertura, vencidos, residual, agregação).

### API (`/api/v1/finance/forecast`)

- `GET forecast/entities`, `GET forecast?legalEntityId`, `GET forecast/items?legalEntityId&period&category` (detalhe,
  até 500), `GET/PUT forecast/settings` (contas sem efeito em caixa, auditado).

### Interface

- **Previsão de tesouraria** (`/financas/previsao`, secção Tesouraria): entidade; resumo (saldo real, saldo previsto
  mais baixo e quando, vencidos); grelha categoria × período com saldo inicial e final; cada valor abre o detalhe
  (documento, valor e moeda originais, taxa e data, vencido, promessa, sem imposto); "Fora da previsão" (sem taxa,
  recorrência sem preço fixo, depois do horizonte); "Contas sem efeito em caixa" para quem gere; estados a carregar,
  vazio e erro.

### Testes e evidências

- Unitários `finance_forecast_domain.spec.ts` (5): semanas de segunda a domingo; fronteira semana 13 → meses a meio do
  mês com mudança de ano e a acabar no fim do mês; períodos contíguos; cobertura do nível 1 (parcial, nula, excessiva);
  vencidos com e sem promessa válida; residual nunca negativo; agregação com saldos encadeados e saldo mais baixo.
- Funcionais `finance_forecast.spec.ts` (3):
  - cinco níveis: lote aprovado de 500 sobre a FT-1 de 2 000 → nível 1 500 + nível 2 1 500 (mais a FT-2 de 1 000);
    salários; vencido sem promessa (hoje) e com promessa futura (na data); ordem de 4 com 1 facturada → 3 000 na data
    prevista + prazo; recorrência líquida e contrato sem preço à parte; orçamento residual de Fevereiro só com os
    serviços (consumos marcados sem efeito em caixa); saldos encadeados; caixa em USD sem taxa listada e, com taxa,
    convertida (100 × 912,3456) com o original e a taxa no detalhe; a previsão não grava nada;
  - encomenda de venda de 3 com 1 facturada → 2/3 do total com imposto na data pedida + prazo; cancelada sai;
  - permissões e âmbito: leitor vê e não gere; contas inválidas 422; outra entidade 404; sem permissão 403/404.
- `isolation_matrix` com a previsão, o detalhe e as contas sem efeito em caixa de outra empresa (404);
  `routes_protection` com as 5 rotas; `architecture` sem ciclos.
- Frontend: `forecast-model.spec.ts`.
- Browser `p1114` (5 passos), três vezes sem erros na consola: preparar pela API (banco AOA com 10 000, banco CHF sem
  taxa, orçamento do ano seguinte); previsão no ecrã (saldo real, orçamento 5 800, CHF listada); marcar as
  amortizações sem efeito em caixa (5 000); detalhe do orçamento "sem imposto"; telemóvel sem deslocamento horizontal.
  Regressão sem falhas: `p1101`, `p1112`, `p1113`.

### Pendências

- **11.10b:** cenários (atrasos, taxa de cobrança, exclusões, linhas manuais), versões publicadas fixas e comparação.
- **11.10c:** previsto vs real, alerta de saldo mínimo, exportação CSV.

## 11.10b Cenários da previsão e versões publicadas

Decisão D-090. Branch recomeçado do `main` (`9d51791`, merge do PR #11).

### Modelo e migração (`0080_create_finance_forecast_scenarios`)

- `finance_forecast_scenarios` (ForecastScenario): código único por entidade, atraso dos recebimentos (0–365 dias),
  percentagem de cobrança (`numeric(7,4)`, 0–100), fontes excluídas (lista fechada na base), notas, activo/arquivado.
- `finance_forecast_scenario_lines`: linhas manuais (data, entrada/saída, moeda, valor > 0, descrição).
- `finance_cash_forecasts` (CashForecast): versão fixa com a fotografia em `jsonb`, saldo real, saldo mais baixo,
  `published_by`/`published_at`; número único por entidade e cenário (`NULLS NOT DISTINCT`); gatilho que recusa
  alterar ou apagar.

### Backend

- Domínio puro (`finance/domain/forecast.ts`): `parseRate`, `collected`, `applyScenario` (exclusões, atraso e cobrança
  só nos recebimentos de clientes, linhas manuais intactas, "depois do horizonte" e "não cobrado" contados).
- `FinanceForecastScenarioService`: cenários (criar, alterar com linhas, arquivar), previsão do cenário, publicação
  (bloqueio + chave única, auditoria), versões, comparação. Reutiliza o cálculo da base sem o duplicar.
- Permissão nova `finance.forecast.publish`.

### API (`/api/v1/finance/forecast`)

- `GET/POST scenarios`, `GET/PUT scenarios/:id`, `POST scenarios/:id/archive`, `GET scenarios/:id/evaluate`,
  `GET compare?legalEntityId&scenarioIds&versionIds`, `GET/POST versions`, `GET versions/:id`.

### Interface

- **Cenários da previsão** (`/financas/previsao/cenarios`, ligação também no ecrã da previsão base): cenários com
  pressupostos resumidos; formulário com atraso, cobrança, fontes excluídas e linhas manuais em qualquer moeda;
  previsão do cenário (saldo real, saldo previsto mais baixo, não cobrado, depois do horizonte, fontes excluídas, grelha
  e sem taxa); publicar a base ou um cenário com confirmação; versões publicadas; comparação lado a lado com o saldo
  real de cada coluna e a data à parte dos saldos previstos; estados a carregar, vazio e erro.

### Testes e evidências

- Unitários `finance_forecast_scenario_domain.spec.ts` (3): percentagem 0–100 com 4 casas e arredondamento; atraso
  que muda de semana e de mês (S13 → resto de Janeiro) e que sai do horizonte (contado); cobrança só nos recebimentos
  de clientes, exclusão de fontes e linhas manuais intactas.
- Funcionais `finance_forecast_scenarios.spec.ts` (3):
  - pressupostos inválidos 422; atraso de 30 dias com cobrança 87,5 % (875,00 noutra semana; 291,66 depois do
    horizonte; não cobrado 166,67); salários sem atraso nem corte; exclusão de fontes contada; linha em USD sem taxa
    listada e, com taxa, convertida sem corte; nada real é gravado;
  - publicação: fotografia com pressupostos, linhas, taxa do EUR e auditoria; depois de liquidar parte do título,
    criar outro, abrir outra caixa e editar o cenário, a versão continua igual; `UPDATE`/`DELETE` directos recusados
    pela base; 4 publicações da base e 3 do cenário em paralelo → 1..4 sem colisões; comparação com o saldo real de
    cada coluna; arquivado não se altera nem se publica;
  - permissões: leitor consulta e compara; gestor prepara e não publica; publicador publica (P5a) e não prepara;
    outra entidade 404; cenário de outra entidade recusado na publicação e na comparação.
- `isolation_matrix` com as 10 operações; `routes_protection` com as 10 rotas.
- Frontend: `forecast-scenarios-model.spec.ts`.
- Browser `p1115` (6 passos), três vezes sem erros na consola: criar o cenário no ecrã com linhas em AOA e CHF, ver a
  previsão (CHF sem taxa listado), publicar o cenário e a base, editar depois e comparar (versão com 5 000, cenário com
  7 000), telemóvel. Regressão: `p1114` (11.10a), `p1112`, `p1101`, `p0910` sem falhas.
- `p1113` (11.9c) falha num passo por um limite que já existia: a lista de entidades do orçamento sem filtro pára em
  50 e a base `app_audit` tem 58. Não é deste bloco; ficou como tarefa à parte.

### Pendências

- **11.10c:** previsto vs real, alerta de saldo mínimo, exportação CSV.
- Lista de entidades do orçamento limitada a 50 (tarefa sugerida).

## 11.10c Previsto vs real, saldo mínimo e exportação CSV

Decisão D-091. Branch recomeçado do `main` (`8defb0c`, merge do PR #12).

### Modelo e migração (`0081_create_finance_forecast_thresholds`)

- `finance_forecast_thresholds`: saldo mínimo por entidade (único, `≥ 0`).

### Backend

- Domínio puro (`finance/domain/forecast.ts`): `deviationPct` (previsto 0 → `null`), `compareActuals` (fechado / em
  curso / futuro, real anterior no 1.º período, câmbio separado do valor, totais), `balanceAlerts`.
- `FinanceForecastActualsService`: real da tesouraria confirmado depois da publicação, transferências e aberturas à
  parte, sem taxa listado; exportação CSV auditada das quatro origens.
- Saldo mínimo no serviço da previsão (`minimumOf`, `updateMinimum`); alertas na base, nos cenários e nas versões.

### API (`/api/v1/finance/forecast`)

- `PUT minimum-balance`, `GET versions/:id/actuals`, `GET export?legalEntityId&source&id`; `GET settings` e a previsão
  passam a trazer `minimumBalance` e `alerts`.

### Interface

- Previsão base: secção "Alertas de saldo" (abaixo do mínimo / negativo, montante em falta), saldo mínimo no diálogo
  "Saldo mínimo e contas", "Exportar CSV".
- Cenários: alertas e CSV na previsão do cenário; nas versões, "Previsto vs real" e "CSV"; secção de previsto vs real
  por período (estado, previsto, real, desvio, desvio % com "n/a", dos quais câmbio), transferências internas,
  aberturas, data-valor anterior e sem taxa; "Exportar CSV".

### Testes e evidências

- Unitários `finance_forecast_actuals_domain.spec.ts` (4): desvio % exacto, arredondado, previsto negativo e 0 → nulo;
  fechado/em curso/futuro com real anterior no 1.º período e câmbio separado do valor; sem taxa na versão → nulos;
  alertas abaixo do mínimo, negativos, acima sem alerta, sem mínimo só negativos.
- Funcionais `finance_forecast_actuals.spec.ts` (4):
  - versão vs real: o confirmado antes da publicação não conta; recebimento 1 100 vs 1 000 (+10 %), pagamento 250 com
    previsto 0 (sem %), transferência de 5 000 entre caixas fora das entradas e saídas, saldo real final = soma das
    contas (11 927,00); futuro sem real; nenhum NaN/Infinity;
  - versão de há 15 dias: S1 e S2 fechadas, S3 em curso, S4 futura; real com data-valor anterior contado na S1; 10 USD
    a 910 vs 900 na versão → desvio 100,00 todo de câmbio, valor 0,00; precisão (333,33; 11,11 %);
  - saldo mínimo: leitor recusado, valores inválidos 422, 20 000,50 alerta em todos os períodos com falta 10 000,50,
    5 000 sem alertas; cenário abaixo do mínimo e negativo; alertas gravados na versão e intactos ao retirar o mínimo;
    3 auditorias;
  - CSV: `=HYPERLINK`, `-2+3`, `@SUM`, `+cmd` neutralizados, saldo negativo como número; as quatro origens; `id` em
    falta 422; 5 auditorias; outra entidade e sem permissão 404.
- `isolation_matrix` com previsto vs real, saldo mínimo e duas exportações de outra empresa (404); `routes_protection`
  com as 3 rotas.
- Frontend: `forecast-model.spec.ts` (n/a e rótulos de estado).
- Browser `p1116` (6 passos), três vezes sem erros na consola: saldo mínimo 12 000 com alerta (faltam 2 000) e 5 000
  sem alerta; CSV da base; publicar e registar real pela API (recebimento 1 500 e transferência interna de 3 000
  confirmados por outra pessoa); previsto vs real no ecrã (em curso, 1 500 real, n/a, saldo 11 500, transferência à
  parte, futuro "—") com o CSV; telemóvel. Regressão: `p1114` (11.10a), `p1115` (11.10b), `p1112`, `p1101`.

### Pendências

- Bloco de fecho **11.11**, que inclui corrigir a lista de entidades do orçamento limitada a 50 (`budgets_service.ts`,
  ver 11.10b).
