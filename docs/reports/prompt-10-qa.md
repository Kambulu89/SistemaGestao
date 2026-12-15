# QA do Prompt 10 (vendas e facturação) — bloco 10.14

Branch `claude/pensive-clarke-5gm075`. Base verificada: blocos 10.1 a 10.13. Este documento regista o que foi executado e
os resultados reais; o que não foi executado ou não ficou resolvido está em "Limites".

A emissão continua **demonstrativa**: séries só em simulação, simulador local identificado, adaptador AGT bloqueado sem
especificação verificada. Nada neste QA valida conformidade com a AGT.

## 1. Rastreabilidade dos testes exigidos

| Exigido no 10.14               | Onde está coberto                                                                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sequência concorrente          | `sales_fiscal` (séries: sequência sem saltos e cronológica sob concorrência, protegida na base); **lifecycle** (seis emissões em paralelo: números 1…8 seguidos, um registo em `fiscal_numbers` por factura)                                                                          |
| Emissão repetida               | `sales_invoices` (emissões concorrentes), `sales_receipts` (FR: falha não gasta número); **lifecycle** (a mesma factura emitida duas vezes em paralelo: 200 + 409, um só número; emitir de novo: 409)                                                                                 |
| Impostos                       | `sales_fiscal` (taxas com fonte confirmadas por outra pessoa, isenção obrigatória a 0 %, retenção, arredondamento), `sales_invoices`; **lifecycle** (em todas as facturas emitidas: líquido + imposto = total, líquido = soma das linhas, imposto = soma do resumo)                   |
| Snapshots                      | `sales_customers` (versões imutáveis dos dados fiscais), `sales_invoices` (fotografia do cliente), `sales_pricing` (snapshot de preço); **lifecycle** (renomear o cliente não muda a factura emitida, a impressão digital nem o PDF)                                                  |
| Rectificação                   | `sales_notes` (nota sobre a factura original, linhas e imposto elegíveis, emitida por outra pessoa, imutável); **lifecycle** (a factura corrigida mantém total e impressão digital; a base recusa alterar a factura, as linhas ou o número, mesmo pela conta dona)                    |
| Notas parciais                 | `sales_notes` (resto elegível por linha, duas notas pelo mesmo resto em simultâneo); **lifecycle** (nota de 1 em 3; duas notas de 2 em paralelo: passa uma; mais uma unidade: recusada)                                                                                               |
| Cobrança parcial               | `sales_receipts` (só conta depois de confirmado por outra pessoa, afectação parcial/total, adiantamento sem duplicação), `sales_collections`; **lifecycle** (300 de 1 100 → parcial; duas confirmações em paralelo contam uma vez; pagar acima do que falta: recusado; o resto salda) |
| Entrega não duplicada          | `sales_orders` (expedições simultâneas, reserva e expedição idempotentes pelo Inventário), `sales_invoices` (só o entregue); **lifecycle** (duas expedições de 3 em 4 em paralelo: sai uma; repetir a mesma chave não mexe no stock; um lançamento de stock e um evento `ISSUE_SALE`) |
| Eventos contabilísticos únicos | `sales_integration` (um lançamento por facto, falhas repetíveis); **lifecycle** (8 facturas, 2 notas, 2 recibos → 12 eventos, um por documento, 12 lançamentos distintos; razão de clientes 7 700,00 exacto)                                                                          |
| Segurança e cross-tenant       | `isolation_matrix` (109 pedidos às rotas de vendas contra outra empresa), `routes_protection`, testes de âmbito por entidade em cada ficheiro; **lifecycle** (outra empresa: 404 em cada documento e PDF, listas vazias; `X-Tenant-Id` forjado recusado)                              |
| Regressão                      | todo o backend e todo o frontend; os 13 scripts de browser do Prompt 10                                                                                                                                                                                                               |

Contagem por ficheiro (vendas):

- funcionais (30): customers 2, pricing 3, quotes 2, orders 2, fiscal 2, invoices 2, receipts 2, notes 2,
  fiscal_integration 2, collections 2, recurring 2, integration 2, reports 3, lifecycle 2;
- unitários (48): customers 3, pricing 6, quotes 4, orders 4, fiscal 5, invoices 4, notes 3, fiscal_integration 2,
  collections 3, recurring 3, integration 2, documents_export 9.

## 2. Ciclo Order-to-Cash (novo)

`backend/tests/functional/sales_lifecycle.spec.ts`, numa só empresa, com contabilidade configurada e stock inicial:

1. **Encomenda** de 4 bombas, confirmada. Duas expedições de 3 em paralelo (chaves diferentes): 200 + 409, entregue 3.
   Repetir a expedição que passou devolve o mesmo resultado. Na base: um lançamento de stock.
2. **Factura só do entregue**: facturar 4 é recusado. Dois rascunhos de 3 emitidos em paralelo: passa um, o outro é
   recusado (o resto a facturar já não chega). A encomenda fica com 3 facturados.
3. **Sequência**: seis facturas emitidas em paralelo, todas 200; a mesma factura emitida duas vezes em paralelo dá
   200 + 409; números 1 a 8 seguidos, sem saltos, e 8 registos em `fiscal_numbers`.
4. **Impostos**: em todas as facturas emitidas, líquido + imposto = total, líquido = soma das linhas, imposto = soma do
   resumo. A da encomenda: 300,00 + 30,00 = 330,00.
5. **Snapshot**: o cliente muda de nome; a factura emitida mantém o nome, a impressão digital e o total, e o PDF continua
   com o nome antigo.
6. **Rectificação e notas parciais**: nota de 1 bomba (110,00), emitida por outra pessoa; duas notas de 2 em paralelo:
   passa uma; mais 1 é recusada. A factura fica corrigida, com o mesmo total e a mesma impressão digital. A base recusa
   `update` do total, das linhas e do número, e `delete` do número, mesmo pela conta dona.
7. **Cobrança parcial** noutra factura (1 100,00): recibo de 300 → parcial; duas confirmações em paralelo: 200 + 409,
   pago 300; um recibo de 900 é recusado; um de 800 salda (pago 1 100).
8. **Eventos**: 8 de factura, 2 de nota, 2 de recibo; nenhum documento com dois eventos; 12 lançamentos distintos; um
   evento `ISSUE_SALE` no Inventário; razão de clientes 7 700,00 (8 facturas − 330 de notas − 1 100 recebidos).
9. **Outra empresa**: 404 na encomenda, factura e PDF, nota, recibo e PDF, cliente; os eventos do documento alheio dão
   lista vazia (a mesma resposta de um id inexistente); listas vazias; com o `X-Tenant-Id` forjado, 403/404.

Executado **sete vezes seguidas** (corridas): passou sempre.

### Defeito encontrado e corrigido

O segundo teste do ficheiro manda pedidos iguais em paralelo e exige que nenhum dê 500. Cobre códigos de segmento,
tabela de preços, regra de desconto, código de imposto, isenção e série, o mesmo NIF de cliente, a mesma chave de
recebimento e a configuração fiscal da entidade.

- **Configuração fiscal da entidade** (`fiscal_integration_settings`): a gravação e a contingência bloqueavam a linha
  com `select … for update`, mas na primeira vez a linha ainda não existia e nada ficava bloqueado. Duas primeiras
  gravações em simultâneo (ou gravação + contingência) inseriam as duas; a segunda batia no índice único e chegava ao
  cliente como **500**, confirmado na primeira execução. A base já impedia o duplicado: o defeito era a resposta.
  - Correcção: a linha é criada antes do bloqueio (`insert … on conflict do nothing`) e só depois bloqueada; quem a
    criou não tem versão anterior a conferir, os outros recebem 409 de versão.
  - A linha criada continua na versão 1, como antes.
- **Na mesma resposta**, a API devolvia a linha da base inteira (`row`, com o tenant e os autores). Agora devolve só a
  vista da configuração; o frontend não usava esse campo.

Com a correcção retirada, o teste falha; com ela, passou sete vezes seguidas. As restantes unicidades testadas já
estavam protegidas, por bloqueio ou pela conversão do erro do índice em 409.

## 3. Execuções

| Verificação                             | Resultado                                                            |
| --------------------------------------- | -------------------------------------------------------------------- |
| Backend lint / formatação / tipos       | sem erros                                                            |
| Backend testes (`npm test`)             | **442 passados** (cada execução aplica as 65 migrações e reverte-as) |
| Backend build                           | concluído                                                            |
| Frontend lint / formatação              | sem erros                                                            |
| Frontend testes (`npm test`)            | **221 passados**                                                     |
| Frontend build                          | concluído                                                            |
| `sales_lifecycle` repetido              | 7 execuções seguidas, 2/2 em cada                                    |
| E2E no browser, 13 scripts (10.1–10.13) | **87 passos OK**, sem erros na consola                               |

Regressão E2E (Playwright, servidores locais, dois utilizadores): p1001 10/10, p1002 8/8, p1003 7/7, p1004 7/7,
p1005 7/7, p1006 6/6, p1007 7/7, p1008 7/7, p1009 5/5, p1010 6/6, p1011 7/7, p1012 5/5, p1013 5/5. O p1009 exercita a
gravação da configuração fiscal corrigida neste bloco.

## 4. Revisão de segurança e invariantes (módulo de vendas)

- **SQL**: as interpolações em `rawQuery` são fragmentos internos (cláusulas de âmbito com `?`, colunas de mapas
  fechados, constantes). Os valores vão sempre como parâmetros; as pesquisas usam `like ?`.
- **Âmbito**: as rotas de vendas sem `can()` têm justificação no `routes_protection` e verificação no serviço, por
  entidade legal; fora do âmbito, 404 (não revela existência). PDF e relatórios seguem a mesma regra.
- **Segregação de funções**: aprovação de tabelas de preços e regras de desconto, aprovação de orçamentos e encomendas
  por excepção, confirmação de taxas/isenções, emissão de notas de crédito, confirmação de recebimentos e reembolsos,
  versões de preço recorrentes — sempre por outra pessoa.
- **Imutabilidade na base**: gatilhos em todas as tabelas de documentos finalizados e livros (clientes e versões,
  tabelas de preços, orçamentos e versões, encomendas e entregas, facturas e linhas, números fiscais, séries, recibos e
  afectações, notas e aplicações, devoluções, reembolsos, envios fiscais e tentativas, eventos contabilísticos,
  contratos recorrentes). As correcções são rastreáveis: nota de crédito/débito, devolução, reembolso, revisão.
- **Idempotência e concorrência**: bloqueio do documento-pai nas transições; chaves de pedido (recebimentos com bloqueio
  consultivo; expedições, devoluções e reembolsos sob o bloqueio do documento); sequência fiscal bloqueada por série;
  eventos contabilísticos e envios fiscais com chave única e `on conflict do nothing`.
- **Valores**: dinheiro e quantidades em inteiros escalados no código e `numeric` na base; texto na API.
- **Fiscal**: nenhum endpoint, assinatura ou QR oficial; o PDF e a interface dizem que é simulação.

## 5. Limites e pendências

- **E2E intermitente (p1009, integração fiscal).** Na regressão do 10.13, o passo "terminar contingência → processar a
  fila → factura aceite" falhou uma vez: a factura ficou "Na fila" e outras submissões pendentes também não foram
  processadas nesse clique. Não se reproduziu em 4 repetições nem em 3 pares p1008→p1009 seguidos. As submissões foram
  aceites no processamento seguinte (nada ficou preso). O registo do servidor dessa corrida perdeu-se com o reinício do
  contentor, por isso a causa não foi confirmada. Fica em aberto.
  **Resolvido** na verificação geral (`verificacao-geral-2026-12.md`): um clique processa no máximo 20 chamadas e não
  dizia o que faltava; agora diz quanto continua vencido.
- Os scripts E2E vivem fora do repositório (scratchpad da sessão), por usarem contas de desenvolvimento.
- Não houve teste de carga: a concorrência é exercida com pedidos paralelos num processo, não com vários processos nem
  volumes reais.
- Pendências do Prompt 10 que continuam:
  - especificação oficial da AGT (assinatura/código, QR, payload, endpoints) e certificação: nada configurado para
    operação real;
  - módulo Finanças (Prompt 11) para consumir `salesSettlements`;
  - agendador para a fila fiscal e a facturação recorrente (hoje: botão e comandos `fiscal:process` e
    `sales:recurring`);
  - logótipos em formatos além de JPEG/PNG de 8 bits.
- O 6.9 (SAF-T) continua bloqueado pela especificação oficial.
