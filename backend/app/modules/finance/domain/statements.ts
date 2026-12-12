import { createHash } from 'node:crypto'
import type { ErrorDetail } from '#shared/http/api_error'
import { cents, money } from '#modules/finance/domain/treasury'

/*
 * Extractos bancários (Prompt 11, bloco 11.5): leitura pura do formato documentado `SG-EXTRACTO-1`
 * (docs/formats/extracto-sg-1.md). Sem acesso à base.
 *
 * O formato é do sistema, não de um banco: não se alega compatibilidade com formatos bancários nem com ISO 20022
 * (camt.053), que ficam para o conector bancário com a especificação oficial verificada.
 */

export const STATEMENT_FORMAT = 'SG-EXTRACTO-1'
export const MAX_FILE_BYTES = 700 * 1024
export const MAX_LINES = 5000

export interface StatementLine {
  lineNo: number
  /** Linha do ficheiro (para as mensagens). */
  row: number
  bookingDate: string
  valueDate: string | null
  direction: 'CREDIT' | 'DEBIT'
  amount: bigint
  description: string
  bankReference: string | null
  counterparty: string | null
}

export interface ParsedStatement {
  currency: string | null
  periodFrom: string | null
  periodTo: string | null
  opening: bigint | null
  closing: bigint | null
  number: string | null
  /** Identificador da conta indicado no ficheiro (só para conferir; nunca se devolve). */
  account: string | null
  lines: StatementLine[]
  credits: bigint
  debits: bigint
  issues: ErrorDetail[]
}

const META_KEYS = [
  'formato',
  'moeda',
  'de',
  'ate',
  'saldo_inicial',
  'saldo_final',
  'numero',
  'conta',
]
const COLUMNS = [
  'data',
  'data_valor',
  'descricao',
  'referencia',
  'contraparte',
  'montante',
] as const
const REQUIRED_COLUMNS = ['data', 'descricao', 'montante']

const issue = (path: string, code: string, message: string): ErrorDetail => ({
  path,
  code,
  message,
})

/** Data ISO (AAAA-MM-DD) ou DD/MM/AAAA → ISO; `null` se inválida. */
export function parseDate(raw: string): string | null {
  const s = raw.trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  const pt = iso ? null : /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s)
  if (!iso && !pt) return null
  const y = Number(iso ? iso[1] : pt![3])
  const m = Number(iso ? iso[2] : pt![2])
  const d = Number(iso ? iso[3] : pt![1])
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return dt.toISOString().slice(0, 10)
}

/** Divide uma linha CSV com `;`, aspas `"` e `""` como aspa literal. `null` se as aspas não fecham. */
export function splitCsv(line: string): string[] | null {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"' && cur.trim() === '') {
      quoted = true
      cur = ''
    } else if (c === ';') {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  if (quoted) return null
  out.push(cur.trim())
  return out
}

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

/** Lê o ficheiro; os problemas vêm em `issues` (caminho `file.<linha>` ou `file.<campo>`), nunca lança. */
export function parseStatement(content: string): ParsedStatement {
  const out: ParsedStatement = {
    currency: null,
    periodFrom: null,
    periodTo: null,
    opening: null,
    closing: null,
    number: null,
    account: null,
    lines: [],
    credits: 0n,
    debits: 0n,
    issues: [],
  }
  const add = (path: string, code: string, message: string) => {
    if (out.issues.length < 100) out.issues.push(issue(path, code, message))
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    add('file', 'TOO_LARGE', 'O ficheiro passa de 700 KB: divida o extracto.')
    return out
  }
  const rows = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  const meta = new Map<string, string>()
  let header: string[] | null = null
  let format = false
  const refs = new Map<string, number>()
  for (const [n, text] of rows.entries()) {
    const row = n + 1
    if (!text.trim()) continue
    if (text.startsWith('#')) {
      if (header) {
        add(`file.${row}`, 'INVALID', `Linha ${row}: os metadados vêm antes do cabeçalho.`)
        continue
      }
      const cells = splitCsv(text.slice(1))
      const key = (cells?.[0] ?? '').toLowerCase()
      const value = cells?.[1] ?? ''
      if (!META_KEYS.includes(key)) {
        add(`file.${row}`, 'INVALID', `Linha ${row}: metadado desconhecido «${key.slice(0, 30)}».`)
        continue
      }
      if (meta.has(key)) add(`file.${row}`, 'INVALID', `Linha ${row}: «${key}» repetido.`)
      meta.set(key, value)
      if (key === 'formato') format = true
      continue
    }
    if (!format) {
      add('file.formato', 'INVALID', `A primeira linha tem de ser «#formato;${STATEMENT_FORMAT}».`)
      return out
    }
    if (!header) {
      const cells = (splitCsv(text) ?? []).map((c) => c.toLowerCase())
      const unknown = cells.filter((c) => !(COLUMNS as readonly string[]).includes(c))
      const missing = REQUIRED_COLUMNS.filter((c) => !cells.includes(c))
      if (unknown.length)
        add(`file.${row}`, 'INVALID', `Colunas desconhecidas: ${unknown.join(', ')}.`)
      if (missing.length) add(`file.${row}`, 'INVALID', `Faltam as colunas: ${missing.join(', ')}.`)
      if (new Set(cells).size !== cells.length) add(`file.${row}`, 'INVALID', 'Colunas repetidas.')
      if (unknown.length || missing.length) return out
      header = cells
      continue
    }
    if (out.lines.length >= MAX_LINES) {
      add('file', 'TOO_LARGE', `Mais de ${MAX_LINES} movimentos: divida o extracto.`)
      break
    }
    const cells = splitCsv(text)
    if (!cells) {
      add(`file.${row}`, 'INVALID', `Linha ${row}: aspas por fechar.`)
      continue
    }
    if (cells.length !== header.length) {
      add(
        `file.${row}`,
        'INVALID',
        `Linha ${row}: ${cells.length} campos, esperados ${header.length}.`
      )
      continue
    }
    const get = (c: string) => {
      const i = header!.indexOf(c)
      return i < 0 ? '' : cells[i]
    }
    const bookingDate = parseDate(get('data'))
    if (!bookingDate) add(`file.${row}`, 'INVALID', `Linha ${row}: data inválida.`)
    const vd = get('data_valor')
    const valueDate = vd ? parseDate(vd) : null
    if (vd && !valueDate) add(`file.${row}`, 'INVALID', `Linha ${row}: data-valor inválida.`)
    const amount = cents(get('montante'), true)
    if (amount === null || amount === 0n)
      add(
        `file.${row}`,
        'INVALID',
        `Linha ${row}: montante inválido (sinal opcional, até 2 casas, sem separador de milhares, diferente de 0).`
      )
    const description = get('descricao').slice(0, 300)
    if (!description) add(`file.${row}`, 'REQUIRED', `Linha ${row}: falta a descrição.`)
    const bankReference = get('referencia').slice(0, 80) || null
    if (bankReference) {
      const prev = refs.get(bankReference)
      if (prev)
        add(`file.${row}`, 'DUPLICATE', `Linha ${row}: referência repetida (já na linha ${prev}).`)
      else refs.set(bankReference, row)
    }
    if (!bookingDate || amount === null || amount === 0n || !description) continue
    const line: StatementLine = {
      lineNo: out.lines.length + 1,
      row,
      bookingDate,
      valueDate,
      direction: amount > 0n ? 'CREDIT' : 'DEBIT',
      amount: amount > 0n ? amount : -amount,
      description,
      bankReference,
      counterparty: get('contraparte').slice(0, 200) || null,
    }
    if (line.direction === 'CREDIT') out.credits += line.amount
    else out.debits += line.amount
    out.lines.push(line)
  }
  if (!format) {
    add('file.formato', 'INVALID', `A primeira linha tem de ser «#formato;${STATEMENT_FORMAT}».`)
    return out
  }
  if (meta.get('formato') !== STATEMENT_FORMAT)
    add(
      'file.formato',
      'INVALID',
      `Formato «${(meta.get('formato') ?? '').slice(0, 30)}» não suportado.`
    )
  const cur = (meta.get('moeda') ?? '').toUpperCase()
  if (/^[A-Z]{3}$/.test(cur)) out.currency = cur
  else add('file.moeda', 'REQUIRED', 'Moeda do extracto (#moeda, três letras).')
  out.periodFrom = parseDate(meta.get('de') ?? '')
  if (!out.periodFrom) add('file.de', 'REQUIRED', 'Início do período (#de).')
  out.periodTo = parseDate(meta.get('ate') ?? '')
  if (!out.periodTo) add('file.ate', 'REQUIRED', 'Fim do período (#ate).')
  if (out.periodFrom && out.periodTo && out.periodFrom > out.periodTo)
    add('file.ate', 'INVALID', 'O fim do período é anterior ao início.')
  out.opening = cents(meta.get('saldo_inicial') ?? '', true)
  if (out.opening === null) add('file.saldo_inicial', 'REQUIRED', 'Saldo inicial (#saldo_inicial).')
  out.closing = cents(meta.get('saldo_final') ?? '', true)
  if (out.closing === null) add('file.saldo_final', 'REQUIRED', 'Saldo final (#saldo_final).')
  out.number = (meta.get('numero') ?? '').slice(0, 40) || null
  out.account = (meta.get('conta') ?? '').replace(/\s+/g, '').slice(0, 40) || null
  if (!header) add('file', 'REQUIRED', 'Falta o cabeçalho das colunas.')
  if (out.periodFrom && out.periodTo)
    for (const l of out.lines)
      if (l.bookingDate < out.periodFrom || l.bookingDate > out.periodTo)
        add(`file.${l.row}`, 'INVALID', `Linha ${l.row}: data fora do período do extracto.`)
  if (out.opening !== null && out.closing !== null) {
    const diff = out.opening + out.credits - out.debits - out.closing
    if (diff !== 0n)
      add(
        'file.saldo_final',
        'UNBALANCED',
        `Saldo inicial ${money(out.opening)} + créditos ${money(out.credits)} − débitos ${money(out.debits)} = ${money(out.opening + out.credits - out.debits)}, não ${money(out.closing)} (diferença ${money(-diff)}).`
      )
  }
  return out
}

/** O identificador indicado no ficheiro tem de ser o fim (≥ 4 caracteres) do IBAN ou número da conta. */
export function accountMatches(fileValue: string, stored: string | null) {
  const f = fileValue.replace(/\s+/g, '').toUpperCase()
  const s = (stored ?? '').replace(/\s+/g, '').toUpperCase()
  return f.length >= 4 && s.length > 0 && s.endsWith(f)
}
