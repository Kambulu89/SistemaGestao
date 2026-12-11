import { deflateSync, inflateSync } from 'node:zlib'

/**
 * Imagens para o PDF mínimo (logótipos): JPEG entra tal como está (DCTDecode); PNG de 8 bits sem entrelaçamento é
 * descodificado (filtros por linha) e volta a comprimir-se (FlateDecode), com a transparência num SMask. Outros
 * formatos (WebP, PNG entrelaçado ou de 16 bits) não se embebem: `decodeImage` devolve null e o documento sai sem
 * logótipo, nunca com uma imagem errada.
 */
export interface PdfImage {
  width: number
  height: number
  colorSpace: 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK'
  filter: 'DCTDecode' | 'FlateDecode'
  data: Buffer
  smask: Buffer | null // gray 8 bits, FlateDecode
}

function jpeg(buf: Buffer): PdfImage | null {
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null
    const marker = buf[i + 1]
    const len = buf.readUInt16BE(i + 2)
    // SOF0..SOF15 excepto DHT (C4), JPG (C8) e DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = buf.readUInt16BE(i + 5)
      const width = buf.readUInt16BE(i + 7)
      const comps = buf[i + 9]
      const colorSpace = comps === 1 ? 'DeviceGray' : comps === 4 ? 'DeviceCMYK' : 'DeviceRGB'
      if (!width || !height) return null
      return { width, height, colorSpace, filter: 'DCTDecode', data: buf, smask: null }
    }
    i += 2 + len
  }
  return null
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

function png(buf: Buffer): PdfImage | null {
  let i = 8
  let width = 0
  let height = 0
  let depth = 0
  let type = 0
  let interlace = 0
  let palette: Buffer | null = null
  let trns: Buffer | null = null
  const idat: Buffer[] = []
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i)
    const kind = buf.subarray(i + 4, i + 8).toString('latin1')
    const body = buf.subarray(i + 8, i + 8 + len)
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      depth = body[8]
      type = body[9]
      interlace = body[12]
    } else if (kind === 'PLTE') palette = body
    else if (kind === 'tRNS') trns = body
    else if (kind === 'IDAT') idat.push(body)
    else if (kind === 'IEND') break
    i += 12 + len
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  if (!width || !height || depth !== 8 || interlace !== 0 || !channels) return null
  if (type === 3 && !palette) return null
  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(idat))
  } catch {
    return null
  }
  const stride = width * channels
  if (raw.length < height * (stride + 1)) return null
  const pixels = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1
    const dst = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[dst + x - channels] : 0
      const b = y > 0 ? pixels[dst - stride + x] : 0
      const c = x >= channels && y > 0 ? pixels[dst - stride + x - channels] : 0
      const v = raw[src + x]
      pixels[dst + x] =
        (f === 0
          ? v
          : f === 1
            ? v + a
            : f === 2
              ? v + b
              : f === 3
                ? v + ((a + b) >> 1)
                : v + paeth(a, b, c)) & 0xff
    }
  }
  const n = width * height
  const gray = type === 0 || type === 4
  const color = Buffer.alloc(n * (gray ? 1 : 3))
  const alpha = type === 4 || type === 6 || (type === 3 && trns) ? Buffer.alloc(n) : null
  for (let p = 0; p < n; p++) {
    if (type === 3) {
      const idx = pixels[p]
      color[p * 3] = palette![idx * 3]
      color[p * 3 + 1] = palette![idx * 3 + 1]
      color[p * 3 + 2] = palette![idx * 3 + 2]
      if (alpha) alpha[p] = idx < trns!.length ? trns![idx] : 255
    } else if (gray) {
      color[p] = pixels[p * channels]
      if (alpha) alpha[p] = pixels[p * channels + 1]
    } else {
      color[p * 3] = pixels[p * channels]
      color[p * 3 + 1] = pixels[p * channels + 1]
      color[p * 3 + 2] = pixels[p * channels + 2]
      if (alpha) alpha[p] = pixels[p * channels + 3]
    }
  }
  return {
    width,
    height,
    colorSpace: gray ? 'DeviceGray' : 'DeviceRGB',
    filter: 'FlateDecode',
    data: deflateSync(color),
    smask: alpha ? deflateSync(alpha) : null,
  }
}

export function decodeImage(buf: Buffer | null): PdfImage | null {
  if (!buf || buf.length < 16) return null
  if (buf[0] === 0xff && buf[1] === 0xd8) return jpeg(buf)
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return png(buf)
  return null
}
