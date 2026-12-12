import { test } from '@japa/runner'
import {
  accountMatches,
  MAX_FILE_BYTES,
  parseDate,
  parseStatement,
  splitCsv,
} from '#modules/finance/domain/statements'

const file = (lines: string[], meta: Record<string, string> = {}) =>
  [
    '#formato;SG-EXTRACTO-1',
    ...Object.entries({
      moeda: 'AOA',
      de: '2026-11-01',
      ate: '2026-11-30',
      saldo_inicial: '1000.00',
      saldo_final: '1450.50',
      ...meta,
    }).map(([k, v]) => `#${k};${v}`),
    'data;data_valor;descricao;referencia;contraparte;montante',
    ...lines,
  ].join('\r\n')

const OK = [
  '2026-11-03;2026-11-03;Transferência recebida;REF-1;Cliente X;500,50',
  '05/11/2026;;"Comissão; manutenção";REF-2;;-50',
]

test.group('Finanças | leitura de extractos SG-EXTRACTO-1 (11.5)', () => {
  test('ficheiro certo: metadados, sentido pelo sinal, totais e saldos que fecham', ({
    assert,
  }) => {
    const p = parseStatement('﻿' + file(OK, { numero: '2026/11', conta: '0000 1234' }))
    assert.deepEqual(p.issues, [])
    assert.deepInclude(p, {
      currency: 'AOA',
      periodFrom: '2026-11-01',
      periodTo: '2026-11-30',
      opening: 100000n,
      closing: 145050n,
      number: '2026/11',
      account: '00001234',
      credits: 50050n,
      debits: 5000n,
    })
    assert.lengthOf(p.lines, 2)
    assert.deepInclude(p.lines[0], {
      direction: 'CREDIT',
      amount: 50050n,
      bankReference: 'REF-1',
      counterparty: 'Cliente X',
    })
    assert.deepInclude(p.lines[1], {
      direction: 'DEBIT',
      amount: 5000n,
      bookingDate: '2026-11-05',
      valueDate: null,
      description: 'Comissão; manutenção',
      counterparty: null,
    })
  })

  test('saldos que não fecham, datas fora do período e referências repetidas', ({ assert }) => {
    let p = parseStatement(file(OK, { saldo_final: '1450.00' }))
    assert.deepEqual(
      p.issues.map((i) => [i.path, i.code]),
      [['file.saldo_final', 'UNBALANCED']]
    )
    assert.match(p.issues[0].message, /diferença -0\.50/)
    p = parseStatement(file(['2026-12-01;;Fora;R;;10'], { saldo_final: '1010' }))
    assert.deepEqual(
      p.issues.map((i) => i.code),
      ['INVALID']
    )
    p = parseStatement(
      file(['2026-11-02;;A;R1;;10', '2026-11-03;;B;R1;;10'], { saldo_final: '1020' })
    )
    assert.deepEqual(
      p.issues.map((i) => i.code),
      ['DUPLICATE']
    )
  })

  test('linhas e metadados inválidos são apontados pela linha do ficheiro', ({ assert }) => {
    const p = parseStatement(
      file(
        [
          '2026-11-31;;Data errada;;;10',
          '2026-11-02;;Sem montante;;;0',
          '2026-11-02;;;;;10',
          '2026-11-02;;"Aberta;;;10',
          '2026-11-02;;Curta;10',
        ],
        {
          moeda: 'kz',
          saldo_inicial: '1.000,00',
        }
      )
    )
    const paths = p.issues.map((i) => i.path)
    for (const row of ['file.8', 'file.9', 'file.10', 'file.11', 'file.12'])
      assert.include(paths, row)
    assert.includeMembers(paths, ['file.moeda', 'file.saldo_inicial'])
    assert.lengthOf(p.lines, 0)
  })

  test('formato, cabeçalho e tamanho', ({ assert }) => {
    assert.deepEqual(
      parseStatement('data;descricao;montante\n2026-11-01;x;1').issues.map((i) => i.path),
      ['file.formato']
    )
    assert.deepEqual(
      parseStatement(
        '#formato;OUTRO\n#moeda;AOA\n#de;2026-11-01\n#ate;2026-11-30\n#saldo_inicial;0\n#saldo_final;0\ndata;descricao;montante'
      ).issues.map((i) => i.path),
      ['file.formato']
    )
    const bad = parseStatement(
      file([]).replace('data;data_valor;descricao;referencia;contraparte;montante', 'data;valor')
    )
    assert.isTrue(bad.issues.some((i) => /desconhecidas: valor/.test(i.message)))
    assert.isTrue(bad.issues.some((i) => /Faltam as colunas: descricao, montante/.test(i.message)))
    assert.deepEqual(
      parseStatement('#formato;SG-EXTRACTO-1\n' + 'x'.repeat(MAX_FILE_BYTES)).issues.map(
        (i) => i.code
      ),
      ['TOO_LARGE']
    )
    assert.isTrue(parseStatement(file([], { saldo_final: '1000' })).issues.length === 0)
  })

  test('datas, CSV e identificador da conta', ({ assert }) => {
    assert.equal(parseDate('2026-02-28'), '2026-02-28')
    assert.equal(parseDate('29/02/2028'), '2028-02-29')
    assert.isNull(parseDate('29/02/2026'))
    assert.isNull(parseDate('2026-2-1'))
    assert.deepEqual(splitCsv('a;"b;c";"d ""e""";'), ['a', 'b;c', 'd "e"', ''])
    assert.isNull(splitCsv('a;"b'))
    assert.isTrue(accountMatches('1234', 'AO06 0000 0000 1234'))
    assert.isTrue(accountMatches('ao06 0000 0000 1234', 'AO06000000001234'))
    assert.isFalse(accountMatches('234', 'AO0600000000001234'))
    assert.isFalse(accountMatches('9999', 'AO0600000000001234'))
    assert.isFalse(accountMatches('1234', null))
  })
})
