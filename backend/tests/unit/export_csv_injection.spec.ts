import { test } from '@japa/runner'
import { toCsv } from '#shared/export/tabular'

/*
 * Exportação CSV (10.13, reutilizada no 11.9b): textos começados por "=", "+", "-", "@", tabulação ou retorno saem
 * neutralizados com apóstrofo (não são executados como fórmula pelo Excel); as colunas numéricas saem como números,
 * também os negativos.
 */
test.group('exportação | CSV contra fórmulas', () => {
  test('neutraliza cada prefixo perigoso nos textos e deixa os números (negativos incluídos)', ({
    assert,
  }) => {
    const texts = ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tTAB', '\rCR', 'normal', '-']
    const csv = toCsv(
      [
        { key: 't', label: 'Texto' },
        { key: 'n', label: 'Valor', type: 'number' },
      ],
      texts.map((t) => ({ t, n: '-250.00' }))
    )
      .toString('utf8')
      .replace(/^\uFEFF/, '')
    const rows = csv.split('\r\n').slice(1, -1)
    assert.deepEqual(
      rows.map((r) => r.split(';')[0]),
      ["'=1+1", "'+SUM(A1)", "'-2+3", "'@cmd", "'\tTAB", '"\'\rCR"', 'normal', "'-"]
    )
    // O valor numérico negativo nunca é prefixado.
    for (const r of rows) assert.isTrue(r.endsWith(';-250,00'))
  })
})
