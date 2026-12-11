import { test } from '@japa/runner'
import { crc32, deflateSync, inflateRawSync, inflateSync } from 'node:zlib'
import { decodeImage } from '#shared/pdf/images'
import { SimplePdf } from '#shared/pdf/simple_pdf'
import { toCsv, toXlsx } from '#shared/export/tabular'
import {
  pdfDate,
  pdfMoney,
  pdfQty,
  renderDocumentPdf,
  wrap,
  type DocumentPdfData,
} from '#modules/sales/domain/document_pdf'
import {
  BUCKET_LABELS,
  daysBetween,
  REPORT_DEFS,
  REPORT_KINDS,
} from '#modules/sales/domain/reports'

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
/** PNG 2x2 RGBA: filtros Sub (linha 1) e Up (linha 2). */
function png(colorType = 6, interlace = 0) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  ihdr[12] = interlace
  // linha 1 (Sub): pixel A=(10,20,30,255), pixel B = A + (5,5,5,0) → (15,25,35,255)
  // linha 2 (Up): igual à linha 1 + (1,1,1,0)
  const raw = Buffer.from([1, 10, 20, 30, 255, 5, 5, 5, 0, 2, 1, 1, 1, 0, 1, 1, 1, 0])
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
/** Cabeçalho JPEG mínimo (SOI, APP0, SOF0 3 componentes 40x30). */
function jpeg() {
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x1e, 0x00,
    0x28, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
}

/** Ficheiros de um ZIP (cabeçalhos locais), descomprimidos. */
function unzip(buf: Buffer) {
  const files: Record<string, string> = {}
  let i = 0
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8)
    const crc = buf.readUInt32LE(i + 14)
    const size = buf.readUInt32LE(i + 18)
    const nameLen = buf.readUInt16LE(i + 26)
    const extra = buf.readUInt16LE(i + 28)
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8')
    const data = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size)
    const content = method === 8 ? inflateRawSync(data) : data
    if (crc32(content) !== crc) throw new Error(`CRC errado em ${name}`)
    files[name] = content.toString('utf8')
    i += 30 + nameLen + extra + size
  }
  if (buf.readUInt32LE(i) !== 0x02014b50) throw new Error('sem directório central')
  return files
}

function xrefOk(s: string) {
  const start = Number(/startxref\n(\d+)/.exec(s)![1])
  if (s.slice(start, start + 4) !== 'xref') return false
  const entries = s.slice(start).split('\n').slice(3)
  for (const [n, e] of entries.entries()) {
    if (!/^\d{10} 00000 n $/.test(e)) break
    const off = Number(e.slice(0, 10))
    if (!s.slice(off).startsWith(`${n + 1} 0 obj`)) return false
  }
  return true
}

const base = (over: Partial<DocumentPdfData> = {}): DocumentPdfData => ({
  title: 'Factura',
  number: 'FT SIM/1',
  draft: false,
  simulation: true,
  series: 'SIM',
  issueDate: '2026-12-01',
  dueDate: '2026-12-31',
  issuer: {
    name: 'Empresa Teste, Lda',
    tradeName: null,
    taxId: '5000000000',
    address: ['Rua 1, Maianga', 'Luanda'],
    contact: null,
  },
  logo: null,
  customer: { name: 'Cliente (A)', taxId: '9999', address: ['Rua do Cliente'] },
  currency: 'AOA',
  exchange: null,
  reference: null,
  reason: null,
  terms: null,
  lines: [
    {
      description: 'P1 Produto',
      quantity: '2 UN',
      unitPrice: '100,00',
      discount: '—',
      tax: 'IVA 14%',
      net: '200,00',
    },
  ],
  taxes: [{ label: 'IVA 14%', base: '200,00', amount: '28,00' }],
  exemptions: [],
  totals: [{ label: 'A pagar (AOA)', value: '228,00', strong: true }],
  extra: [],
  documentHash: 'abc123',
  generatedAt: '2026-12-01 10:00 UTC',
  ...over,
})
const contents = (buf: Buffer) =>
  [...buf.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)]
    .map((m) => {
      try {
        return inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1')
      } catch {
        return m[1]
      }
    })
    .join('\n')

test.group('Vendas 10.13 — imagens, PDF e exportações', () => {
  test('PNG RGBA: filtros desfeitos, cor e transparência separadas', ({ assert }) => {
    const img = decodeImage(png())!
    assert.equal(img.width, 2)
    assert.equal(img.height, 2)
    assert.equal(img.colorSpace, 'DeviceRGB')
    assert.equal(img.filter, 'FlateDecode')
    assert.deepEqual([...inflateSync(img.data)], [10, 20, 30, 15, 25, 35, 11, 21, 31, 16, 26, 36])
    assert.deepEqual([...inflateSync(img.smask!)], [255, 255, 255, 255])
  })

  test('JPEG entra tal como está; formatos não suportados não dão logótipo', ({ assert }) => {
    const img = decodeImage(jpeg())!
    assert.equal(img.width, 40)
    assert.equal(img.height, 30)
    assert.equal(img.filter, 'DCTDecode')
    assert.isNull(img.smask)
    assert.isNull(decodeImage(png(6, 1))) // entrelaçado
    assert.isNull(decodeImage(Buffer.from('GIF89a....')))
    assert.isNull(decodeImage(null))
    assert.isNull(decodeImage(Buffer.from([0xff, 0xd8, 0x00])))
  })

  test('PDF com imagem: XObject com SMask e tabela de referências coerente', ({ assert }) => {
    const pdf = new SimplePdf('Logo')
    pdf.image(40, 40, 60, 60, decodeImage(png())!)
    pdf.rect(40, 120, 100, 20)
    pdf.addPage()
    pdf.text(40, 40, 'p2')
    const s = pdf.toBuffer().toString('latin1')
    assert.include(s, '/Subtype /Image')
    assert.include(s, '/SMask')
    assert.include(s, '/XObject << /Im1')
    assert.isTrue(xrefOk(s))
  })

  test('formatação: montantes, quantidades, datas e quebra de linhas', ({ assert }) => {
    assert.equal(pdfMoney('1234567.5'), '1 234 567,50')
    assert.equal(pdfMoney('-80.00'), '-80,00')
    assert.equal(pdfQty('2.500000'), '2,5')
    assert.equal(pdfQty('3.000'), '3')
    assert.equal(pdfDate('2026-12-01'), '01/12/2026')
    const lines = wrap('palavra '.repeat(40), 100, 8)
    assert.isAbove(lines.length, 5)
    assert.isTrue(wrap('x'.repeat(200), 50, 8).length > 1)
  })

  test('documento em simulação: aviso, sem elementos fiscais oficiais inventados', ({ assert }) => {
    const buf = renderDocumentPdf(base())
    const s = buf.toString('latin1')
    assert.isTrue(xrefOk(s))
    const c = contents(buf)
    assert.include(c, 'SIMULA')
    assert.include(c, 'FT SIM/1')
    assert.include(c, 'NIF 5000000000')
    assert.include(c, 'NIF 9999')
    assert.include(c, 'Cliente \\(A\\)')
    assert.include(c, 'abc123')
    assert.include(c, 'n\xe3o inclu\xeddos')
    // Nenhuma imagem (QR) sem logótipo e nenhuma alegação de certificação/validação pela AGT.
    assert.notInclude(s, '/Subtype /Image')
    assert.notMatch(c, /validado pela AGT|processado por programa (validado|certificado) n/i)
  })

  test('muitas linhas: várias páginas com cabeçalho de continuação', ({ assert }) => {
    const many = Array.from({ length: 90 }, (_, i) => ({
      description: `P${i} descrição longa de produto que pode partir em várias linhas para testar`,
      quantity: '1 UN',
      unitPrice: '1,00',
      discount: '—',
      tax: 'IVA 14%',
      net: '1,00',
    }))
    const buf = renderDocumentPdf(base({ lines: many }))
    const s = buf.toString('latin1')
    const pages = Number(/\/Count (\d+)/.exec(s)![1])
    assert.isAbove(pages, 1)
    assert.include(contents(buf), 'continua')
    assert.isTrue(xrefOk(s))
  })

  test('CSV: BOM, separador ;, vírgula decimal e fórmulas neutralizadas', ({ assert }) => {
    const csv = toCsv(
      [
        { key: 'a', label: 'Nome' },
        { key: 'v', label: 'Valor', type: 'number' },
      ],
      [
        { a: '=SOMA(A1)', v: '-1234.50' },
        { a: 'Texto; com "aspas"', v: null },
      ]
    )
    assert.deepEqual([...csv.subarray(0, 3)], [0xef, 0xbb, 0xbf])
    const text = csv.subarray(3).toString('utf8')
    assert.equal(text, 'Nome;Valor\r\n\'=SOMA(A1);-1234,50\r\n"Texto; com ""aspas""";\r\n')
  })

  test('XLSX: ZIP válido com folha, números e textos escapados', ({ assert }) => {
    const buf = toXlsx(
      'Vendas',
      [
        { key: 'a', label: 'Cliente' },
        { key: 'v', label: 'Total', type: 'number' },
      ],
      [{ a: 'A & B <x>', v: '1500.25' }]
    )
    const files = unzip(buf)
    assert.properties(files, [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
    ])
    const sheet = files['xl/worksheets/sheet1.xml']
    assert.include(sheet, 'A &amp; B &lt;x&gt;')
    assert.include(sheet, '<v>1500.25</v>')
    assert.include(files['xl/workbook.xml'], 'name="Vendas"')
  })

  test('relatórios: tipos e colunas definidos, escalões e dias', ({ assert }) => {
    assert.deepEqual(Object.keys(REPORT_DEFS).sort(), [...REPORT_KINDS].sort())
    for (const k of REPORT_KINDS) {
      const keys = REPORT_DEFS[k].columns.map((c) => c.key)
      assert.equal(new Set(keys).size, keys.length)
      for (const s of REPORT_DEFS[k].sum) assert.include(keys, s)
    }
    assert.equal(BUCKET_LABELS.D90_PLUS, 'Mais de 90 dias')
    assert.equal(daysBetween('2026-01-01', '2026-03-01'), 59)
  })
})
