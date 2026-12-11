# Relatório — Prompt 11 (finanças, tesouraria, bancos, crédito e orçamentos)

Estado: **Prompt 11 em curso** — 11.1 e 11.2 feitos, no branch `claude/pensive-clarke-5gm075`. Decisões D-073 e D-074.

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
