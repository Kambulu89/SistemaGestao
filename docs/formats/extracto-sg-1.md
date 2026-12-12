# Formato de extracto bancário `SG-EXTRACTO-1`

Formato de ficheiro **definido por este sistema** para importar extractos bancários (Prompt 11, bloco 11.5, D-077).
Não é um formato de nenhum banco nem uma implementação de ISO 20022 (camt.053): os extractos dos bancos convertem-se
para este formato antes de importar. Os formatos bancários e ISO 20022 ficam para o conector bancário (11.12), depois
de verificada a especificação oficial.

## Ficheiro

- Texto UTF-8 (com ou sem BOM), linhas terminadas em LF ou CRLF, até **700 KB** e **5 000 movimentos**.
- Campos separados por `;`. Um campo pode ir entre aspas `"` para conter `;`; uma aspa dentro de aspas escreve-se `""`.
- Linhas em branco são ignoradas.

## Metadados (antes do cabeçalho)

A primeira linha não vazia tem de ser `#formato;SG-EXTRACTO-1`. Seguem-se, por qualquer ordem, uma vez cada:

| Linha                | Obrigatória | Conteúdo                                                                                   |
| -------------------- | ----------- | ------------------------------------------------------------------------------------------ |
| `#moeda;AOA`         | sim         | Moeda ISO 4217 (três letras); tem de ser a da conta.                                        |
| `#de;2026-11-01`     | sim         | Primeiro dia do período.                                                                    |
| `#ate;2026-11-30`    | sim         | Último dia do período (não pode ser futuro).                                                |
| `#saldo_inicial;…`   | sim         | Saldo no início do período (pode ser negativo).                                             |
| `#saldo_final;…`     | sim         | Saldo no fim do período.                                                                    |
| `#numero;2026/11`    | não         | Número do extracto no banco (até 40 caracteres); não se repete na mesma conta.             |
| `#conta;1234`        | não         | Fim do IBAN ou número da conta (pelo menos 4 caracteres) para conferir que é a conta certa. |

## Movimentos

Depois dos metadados, uma linha de cabeçalho com os nomes das colunas (por qualquer ordem, sem repetir):

| Coluna        | Obrigatória | Conteúdo                                                                       |
| ------------- | ----------- | ------------------------------------------------------------------------------ |
| `data`        | sim         | Data do movimento, `AAAA-MM-DD` ou `DD/MM/AAAA`, dentro do período.             |
| `data_valor`  | não         | Data-valor, no mesmo formato.                                                  |
| `descricao`   | sim         | Descrição (até 300 caracteres).                                                |
| `referencia`  | não         | Referência do banco (até 80); única no ficheiro e entre os extractos da conta. |
| `contraparte` | não         | Ordenante ou beneficiário (até 200).                                           |
| `montante`    | sim         | Positivo = crédito (entrada), negativo = débito (saída); diferente de 0.       |

Montantes e saldos: sinal opcional, ponto ou vírgula decimal, até 2 casas, **sem separador de milhares**
(`1250.50`, `-1250,5`).

## Regras de importação

O extracto entra inteiro ou não entra. É recusado quando:

- o ficheiro não segue este formato (cada problema indica a linha);
- saldo inicial + créditos − débitos ≠ saldo final;
- a moeda ou o identificador não são os da conta, ou a conta não é bancária;
- o período começa antes do fim do último extracto importado da conta, ou o saldo inicial não é o saldo final desse
  extracto (continuidade);
- o mesmo ficheiro ou o mesmo número de extracto já foi importado na conta, ou uma referência já existe noutro extracto
  da conta.

Importado, fica fixo, com o ficheiro original guardado. Só o último extracto de uma conta pode ser anulado (com motivo);
as suas linhas deixam de contar e o ficheiro corrigido pode ser importado de novo.

## Exemplo

```
#formato;SG-EXTRACTO-1
#moeda;AOA
#numero;2026/11
#de;2026-11-01
#ate;2026-11-30
#saldo_inicial;1000.00
#saldo_final;1450.50
data;data_valor;descricao;referencia;contraparte;montante
2026-11-03;2026-11-03;Transferência recebida;TRF-0001;Cliente X;500.50
05/11/2026;;"Comissão; manutenção";COM-0001;;-50
```
