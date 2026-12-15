# Verificação geral do que está implementado (até ao 11.5)

Pedido: verificar tudo o que já foi implementado, testar e corrigir o que estiver errado. Base: `88b63d3` (11.5), no
branch `claude/pensive-clarke-5gm075`.

## 1. O que se executou

| Verificação                                                                                    | Antes das correcções                    | Depois                                    |
| ---------------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------- |
| Backend: lint, formatação, tipos, build                                                        | sem erros                               | sem erros                                 |
| Backend: testes (70 migrações)                                                                 | 471 passados                            | 472 passados                              |
| Backend: aviso do `pg` (consultas paralelas)                                                   | presente                                | ausente (suite com `--trace-deprecation`) |
| Frontend: lint, formatação, build                                                              | sem erros                               | sem erros                                 |
| Frontend: testes                                                                               | 232 passados                            | 233 passados                              |
| Browser: 28 scripts (9.2 a 11.5) + 2× p1008→p1009, com a suite do backend a correr em paralelo | p0910 e p1010 falharam; 2 avisos NG0956 | 32/32 passados, sem erros nem avisos      |

Os scripts de browser dos Prompts 03 a 9.1 já não existem (perderam-se com reinícios do contentor em sessões
anteriores); essas áreas ficam cobertas pelos testes do backend e do frontend, que passaram todos.

## 2. Defeitos encontrados e corrigidos

1. **Listas: abrir um registo logo depois de pesquisar não fazia nada** (`frontend/src/app/ui/list-state.ts`, todas as
   listas da aplicação). A pesquisa espera 300 ms antes de actualizar a URL; se nesse intervalo se abria um registo e a
   rota de detalhe demorava (carregada a pedido, máquina ocupada), a navegação da pesquisa cancelava a do clique e a
   pessoa ficava na lista. Apanhado pelo p1010 (cobranças). Agora qualquer navegação que começa anula a pesquisa à
   espera. Teste novo em `list-state.spec.ts` que falha sem a correcção (fica em `/lista`) e passa com ela.
2. **Fila fiscal: "Processar fila" dizia "Fila processada" com documentos ainda por enviar** (causa da falha
   intermitente do p1009, em aberto desde o 10.13). Cada clique faz no máximo 20 chamadas ao fornecedor (envio e consulta
   de cada documento); com documentos acumulados (cada teste que emite facturas ou notas os deixa na fila), a factura
   libertada da contingência ficava por enviar ou por consultar e nada o dizia. Agora a API devolve `remaining` (o que
   continua vencido) e o ecrã diz "ainda há N por processar — processe de novo". Teste funcional novo com 11 facturas
   (22 chamadas): o primeiro clique faz 20 e diz quanto falta, o segundo termina. O p1009 processa de novo enquanto o
   aviso o pedir, como faria uma pessoa. Três pares p1008→p1009 sob carga passaram.
3. **Lotes de pagamento: um erro inesperado ficava gravado como "falhou" com o texto interno**
   (`finance/application/batches_service.ts`). Na execução, qualquer erro (incluindo da base ou de programação) marcava
   as linhas como falhadas com a mensagem técnica, que aparecia a quem usa o ecrã. Agora só uma recusa de negócio falha
   a linha; um erro inesperado aborta a execução inteira (nada fica feito). Os testes do 11.4 continuam a passar.
4. **Consultas em paralelo na mesma transacção** (15 sítios no RH e nas Compras). Vários `Promise.all` lançavam
   consultas ao mesmo tempo na ligação da transacção; o `pg` serializa-as hoje mas avisa e vai deixar de as aceitar.
   Passaram a ser em série: `permissionScopes` (RBAC) para os âmbitos e `inSeries` (`app/shared/in_series.ts`) para as
   fichas. O aviso desapareceu da suite.
5. **Aviso NG0956 nas fichas das Compras** (contrato, factura, ordem, recepção, devolução, nota de crédito, requisição e
   adjudicação). As mensagens de estado eram seguidas pelo texto, que muda com o estado, o que fazia o Angular recriar
   a lista e avisar. Passaram a ser seguidas pela posição.

## 3. Ajustes de testes (não eram defeitos do produto)

- **p0910**: procurava a obrigação na primeira página da lista, que é ordenada por vencimento; com 39 obrigações
  acumuladas na base de desenvolvimento, a nova estava na segunda. Passa a pesquisar a factura.
- Os scripts de browser passam a registar os avisos `NG0` do Angular com a página onde aparecem.

## 4. Observações sem correcção nesta passagem

- **Limitador de entradas**: muitas entradas seguidas nos testes de browser activam "Demasiadas tentativas", como deve;
  entre corridas limpa-se o contador da base de desenvolvimento.
- **Carteira de títulos**: a sincronização corre uma consulta por origem em cada consulta da carteira; correcto, mas
  pode ficar lento com muitos milhares de documentos (a rever com dados de volume).
- Não há teste de carga real (vários processos e volumes de produção).
