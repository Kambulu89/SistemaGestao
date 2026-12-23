# Máquinas de estados das entidades críticas (auditoria 2026-12)

Reconstruídas do código dos serviços, das restrições `CHECK` e dos gatilhos da base (`app_audit`, 70 migrações) e dos
testes. "Base" quer dizer que o PostgreSQL recusa a transição mesmo que o código erre; "serviço" que só a aplicação a
impõe. Nada aqui foi alterado: as ambiguidades estão na secção final como decisões pendentes.

Convenções comuns a todas: concorrência optimista por `version` (`expectedVersion`; divergência → 409), bloqueio da linha
(`for update`) nas transições, idempotência por chave de pedido onde há criação, auditoria na mesma transacção,
segregação de funções na base (quem prepara não aprova/executa) onde indicado.

## Finanças

| Entidade | Estados | Transições permitidas (permissão) | Proibidas / irreversível | Efeitos | Repetição e concorrência |
| --- | --- | --- | --- | --- | --- |
| Movimento de tesouraria (`treasury_transactions`) | PENDING, CONFIRMED, CANCELLED | PENDING → CONFIRMED por outra pessoa (`finance.treasury.confirm`); PENDING → CANCELLED com motivo; CONFIRMED → estorno por contra-movimento | CONFIRMED não se altera nem apaga (base); estorno uma vez; `SETTLEMENT` não se estorna na tesouraria | saldo da conta por gatilho (base), nunca negativo salvo permissão; evento contabilístico `FINANCE` único | chave idempotente; duas confirmações: 200 + 409 (provado entre 2 instâncias) |
| Título (`finance_titles`) | OPEN, SETTLED | calculado da origem a cada sincronização (ajustes, liquidado) | factos (valor, origem, contraparte) fixos (base); prestações só de acréscimo | carteira, antiguidade | um título por origem (índice único); sincronização sem bloqueio quando nada muda |
| Pagamento/recebimento (`finance_payments`) | PENDING, CONFIRMED, CANCELLED, REVERSED | registar (`finance.payments.manage`); executar por outra pessoa (`confirm`); cancelar pendente com motivo | executado só passa a estornado, pelo pedido de estorno executado por outra pessoa (11.7a, D-082) | liquida nas origens (recibo de vendas, pagamento de compras, salários) e cria um movimento `SETTLEMENT`, tudo ou nada | sem sobrepagamento (`OVER_PAYMENT`, títulos bloqueados); execução dupla 200 + 409 (2 instâncias) |
| Lote (`finance_payment_batches`) | DRAFT → SUBMITTED → APPROVED → EXECUTED; REJECTED; CANCELLED | submeter/cancelar (`manage`); aprovar/rejeitar (`approve`, não quem preparou/submeteu); executar (`execute`, idem) | transições válidas e estados finais fixos (base); aprovado ≠ executado | um pagamento por contraparte, cada um num savepoint; recusas da origem → linha FAILED com motivo; erro técnico → nada feito | um título num só lote activo (índice parcial); saldo para o lote todo; execução dupla 200 + 409 |
| Instrução (`finance_payment_instructions`) | PENDING, EXECUTED, FAILED | resultado da execução | executada/falhada fixa (base) | liga ao pagamento gerado | repetir uma falhada = novo lote |
| Extracto (`finance_bank_statements`) | IMPORTED, CANCELLED | importar inteiro (`finance.statements.import`); anular só o último, com motivo | importado fixo; saldos que fecham (base) | não mexe na tesouraria | ficheiro/número/referência únicos; importações simultâneas da mesma conta: 201 + 422 |
| Versão do orçamento (`finance_budget_versions`) | DRAFT → SUBMITTED → APPROVED → ACTIVE → SUPERSEDED ou CLOSED; REJECTED | preparar/submeter/rever (`finance.budgets.manage`); aprovar/recusar (`approve`, não quem submeteu nem criou); activar e fechar o orçamento (`approve`) | fora do rascunho fixa (base); linhas só no rascunho; uma activa e uma em curso (índices) | activar substitui a anterior na mesma transacção; abaixo do consumido só com confirmação explícita, gravada (11.9a, D-086) | activação sob o bloqueio do orçamento |
| Evento contabilístico (finanças, vendas, compras, inventário) | PENDING, POSTED, DRAFTED, FAILED | enviado ao motor na transacção do facto; FAILED → repetir (permissão do módulo) | um por facto (chave idempotente); POSTED fixo | lançamento no razão | falha não bloqueia o facto; motivo seguro (D1 da auditoria) |

## Vendas e fiscal

| Entidade | Estados | Transições | Proibidas / irreversível | Efeitos | Repetição e concorrência |
| --- | --- | --- | --- | --- | --- |
| Orçamento | DRAFT, PENDING_APPROVAL, APPROVED, SENT, ACCEPTED, DECLINED, CANCELLED, CONVERTED | envio numerado com versão fotografada; aprovação só por excepção e por outra pessoa; aceitação da versão em vigor; conversão única | convertido/aceite fixo | encomenda (uma) | conversão única por contrato |
| Encomenda | ciclo DRAFT…CANCELLED; aprovação NOT_REQUIRED/APPROVED; reserva, entrega e facturação NONE/PARTIAL/FULL | confirmar (crédito; aprovação de outra pessoa se excede), reservar/expedir pelo Inventário, facturar o entregue | facturação nunca acima do entregue | stock, factura | reserva e expedição idempotentes |
| Factura (`sales_invoices`) | negócio ISSUED/CORRECTED; fiscal PENDING/ACCEPTED/REJECTED/CONTINGENCY; cobrança UNPAID/PARTIAL/PAID | emitir (numera pela série em simulação, fixa câmbio, cliente e vencimento); corrigir só por nota | emitida imutável (base); sequência sem saltos (base) | título, submissão fiscal, evento contabilístico | — |
| Recibo (`sales_receipts`) | PENDING, CONFIRMED, REJECTED, CANCELLED, REVERSED | confirmar por outra pessoa (abate as facturas); confirmado → anulado só pelo estorno das Finanças (11.7a) | confirmado fixo salvo o estorno; anulado é final | adiantamentos, título liquidado | afectação sem sobrepagamento |
| Nota de crédito/débito | DRAFT, ISSUED, DISCARDED (+ estado fiscal) | emitir por outra pessoa | emitida imutável | abate/aumenta a factura | — |
| Reembolso | PENDING, CONFIRMED, REJECTED, CANCELLED | confirmar por outra pessoa nas Vendas ou, nas entidades que liquidam nas Finanças, pagar nas Finanças (11.7b) | confirmado fixo | sai o crédito da nota ou o adiantamento do recibo; nas Finanças, a conta move-se | um pagamento por reembolso (base) |
| Submissão fiscal (`fiscal_submissions`) | QUEUED, SENDING, AWAITING, ACCEPTED, REJECTED, FAILED, INVALID, CONTINGENCY | fila: envio → consulta → decisão; falha transitória → nova tentativa com espera; esgotadas → FAILED; repetir com motivo; contingência retém e devolve à fila | ACCEPTED/REJECTED fixos; uma por documento | estado fiscal do documento | `FOR UPDATE SKIP LOCKED` com prazo de 5 min; 2 instâncias + comando sem envios duplicados; cada clique ≤ 20 chamadas e diz quanto falta |

## Compras

| Entidade | Estados | Transições | Proibidas / irreversível | Efeitos |
| --- | --- | --- | --- | --- |
| Ordem de compra | aprovação DRAFT/PENDING_APPROVAL/APPROVED/REJECTED/CANCELLED; recepção e facturação NOT/PARTIALLY/FULLY | aprovação por rondas; emissão numerada; revisão com fotografia; fecho do resto | emitida só muda por revisão | afecta requisições e contratos |
| Contrato | DRAFT, PENDING_APPROVAL, ACTIVE…, REJECTED, CANCELLED | aprovação segregada; adendas/renovações só depois de aprovadas | — | consumo do máximo pelas ordens |
| Recepção | rascunho → confirmada; estorno | confirmar (entrada única e idempotente no Inventário) | confirmada fixa; estorno uma vez | stock ao custo líquido |
| Factura de fornecedor | DRAFT, PENDING_EXCEPTION, VALIDATED, REJECTED, CANCELLED | conferência a três; excepção autorizada por outra pessoa | número externo único por fornecedor (base) | obrigação a pagar |
| Obrigação (`procurement_payables`) | OPEN, PARTIALLY_PAID, SETTLED | pagamentos (directos, ou pelas Finanças quando a entidade liquida nas Finanças) | — | título, contabilização |

## Decisões pendentes (regras ambíguas, não alteradas)

1. **Data dos pagamentos de um lote**: a execução usa a data do dia, não a data prevista do lote (`value_date`). É
   intencional (D-076), mas pode não corresponder ao que a tesouraria espera.
2. ~~**Estorno de pagamentos executados pelas Finanças** (11.7)~~: decidido e feito (D-082).
3. **Submissões fiscais FAILED/INVALID**: ficam até alguém repetir; não há alerta automático (não há agendador).
4. **Anexos removidos noutra instância sem volume partilhado**: o registo é anulado, o ficheiro fica órfão no disco da
   instância que o guardou (D-080).
