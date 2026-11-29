// Lossless PDF compaction: moves every non-stream object (page, font and
// annotation dictionaries, accessibility tags...) into compressed object
// streams and replaces the plain-text xref table with a compressed xref stream
// (PDF 1.5). Object bodies are copied byte for byte and keep their numbers, so
// nothing a viewer reads changes: only where the objects live in the file.
//
// The scanner is strict on purpose. It handles what Typst writes (one classic
// xref table, generation-0 objects, direct stream lengths) and returns the
// input untouched for anything else: encryption, incremental updates, existing
// object or xref streams, a header older than 1.5, or any syntax it does not
// expect. Loads nothing beyond node:zlib.
import { deflateSync } from "node:zlib"

/** Objects per object stream. Large enough to compress well, small enough to keep random access cheap. */
const OBJECTS_PER_STREAM = 200

class Unsupported extends Error {}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20])
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25])

function ws(b: Uint8Array, p: number): number {
  while (p < b.length) {
    if (WS.has(b[p])) p++
    else if (b[p] === 0x25 /* % */) while (p < b.length && b[p] !== 0x0a && b[p] !== 0x0d) p++
    else break
  }
  return p
}

function regularEnd(b: Uint8Array, p: number): number {
  while (p < b.length && !WS.has(b[p]) && !DELIM.has(b[p])) p++
  return p
}

function text(b: Uint8Array, from: number, to: number): string {
  return Buffer.from(b.buffer, b.byteOffset + from, to - from).toString("latin1")
}

function expectKeyword(b: Uint8Array, p: number, keyword: string): number {
  const end = regularEnd(b, p)
  if (text(b, p, end) !== keyword) throw new Unsupported(`expected ${keyword}`)
  return end
}

const INTEGER = /^\d+$/

/** End of the PDF value that starts at or after `p`. References `N G R` count as one value. */
function skipValue(b: Uint8Array, p: number): number {
  p = ws(b, p)
  if (p >= b.length) throw new Unsupported("unexpected end")
  const c = b[p]
  if (c === 0x28 /* ( */) {
    let depth = 0
    for (; p < b.length; p++) {
      if (b[p] === 0x5c /* \ */) p++
      else if (b[p] === 0x28) depth++
      else if (b[p] === 0x29 && --depth === 0) return p + 1
    }
    throw new Unsupported("unterminated string")
  }
  if (c === 0x3c /* < */ && b[p + 1] === 0x3c) return skipDict(b, p).end
  if (c === 0x3c) {
    const close = b.indexOf(0x3e, p)
    if (close < 0) throw new Unsupported("unterminated hex string")
    return close + 1
  }
  if (c === 0x5b /* [ */) {
    p++
    for (;;) {
      p = ws(b, p)
      if (b[p] === 0x5d) return p + 1
      p = skipValue(b, p)
    }
  }
  if (c === 0x2f /* / */) return regularEnd(b, p + 1)
  const end = regularEnd(b, p)
  if (end === p) throw new Unsupported(`unexpected byte ${c}`)
  // N G R
  if (INTEGER.test(text(b, p, end))) {
    const g = ws(b, end)
    const gEnd = regularEnd(b, g)
    if (gEnd > g && INTEGER.test(text(b, g, gEnd))) {
      const r = ws(b, gEnd)
      if (b[r] === 0x52 /* R */ && regularEnd(b, r) === r + 1) return r + 1
    }
  }
  return end
}

/** Dictionary at `p` (`<<`): raw text of each value by key, and where it ends. */
function skipDict(b: Uint8Array, p: number): { entries: Map<string, string>; end: number } {
  const entries = new Map<string, string>()
  p += 2
  for (;;) {
    p = ws(b, p)
    if (b[p] === 0x3e && b[p + 1] === 0x3e) return { entries, end: p + 2 }
    if (b[p] !== 0x2f) throw new Unsupported("dictionary key is not a name")
    const keyEnd = regularEnd(b, p + 1)
    const key = text(b, p + 1, keyEnd)
    const valueStart = ws(b, keyEnd)
    const valueEnd = skipValue(b, valueStart)
    entries.set(key, text(b, valueStart, valueEnd))
    p = valueEnd
  }
}

interface ParsedObject {
  num: number
  /** Whole `N 0 obj ... endobj` (streams stay top-level objects). */
  raw?: Uint8Array
  /** Just the value (goes into an object stream). */
  body?: Uint8Array
}

function parseObject(b: Uint8Array, offset: number, expectedNum: number): ParsedObject {
  let p = ws(b, offset)
  const numEnd = regularEnd(b, p)
  const num = Number(text(b, p, numEnd))
  p = ws(b, numEnd)
  const genEnd = regularEnd(b, p)
  if (num !== expectedNum || text(b, p, genEnd) !== "0") throw new Unsupported("object header does not match xref")
  p = expectKeyword(b, ws(b, genEnd), "obj")
  const valueStart = ws(b, p)
  const valueEnd = skipValue(b, valueStart)
  let q = ws(b, valueEnd)
  if (text(b, q, regularEnd(b, q)) === "stream") {
    if (b[valueStart] !== 0x3c || b[valueStart + 1] !== 0x3c) throw new Unsupported("stream without dictionary")
    const length = skipDict(b, valueStart).entries.get("Length")
    if (!length || !INTEGER.test(length)) throw new Unsupported("indirect stream length")
    q = regularEnd(b, q)
    if (b[q] === 0x0d) q++
    if (b[q] !== 0x0a) throw new Unsupported("stream keyword not followed by EOL")
    const dataEnd = q + 1 + Number(length)
    let e = expectKeyword(b, ws(b, dataEnd), "endstream")
    e = expectKeyword(b, ws(b, e), "endobj")
    return { num, raw: b.subarray(offset, e) }
  }
  expectKeyword(b, q, "endobj")
  return { num, body: b.subarray(valueStart, valueEnd) }
}

function compactOrThrow(pdf: Uint8Array): Uint8Array {
  const header = /^%PDF-(\d)\.(\d)/.exec(text(pdf, 0, Math.min(pdf.length, 16)))
  if (!header || Number(header[1]) * 10 + Number(header[2]) < 15) throw new Unsupported("header older than PDF 1.5")

  // startxref → classic xref table
  const tail = text(pdf, Math.max(0, pdf.length - 1024), pdf.length)
  const sx = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail)
  if (!sx) throw new Unsupported("no startxref")
  let p = expectKeyword(pdf, ws(pdf, Number(sx[1])), "xref")
  const offsets = new Map<number, number>()
  for (;;) {
    p = ws(pdf, p)
    const startEnd = regularEnd(pdf, p)
    const startTok = text(pdf, p, startEnd)
    if (startTok === "trailer") {
      p = startEnd
      break
    }
    const countStart = ws(pdf, startEnd)
    const countEnd = regularEnd(pdf, countStart)
    const first = Number(startTok)
    const count = Number(text(pdf, countStart, countEnd))
    if (!INTEGER.test(startTok) || !Number.isInteger(count)) throw new Unsupported("bad xref subsection")
    p = ws(pdf, countEnd)
    for (let i = 0; i < count; i++, p += 20) {
      const entry = text(pdf, p, p + 20)
      const m = /^(\d{10}) (\d{5}) ([nf])[ \r\n]{2}$/.exec(entry)
      if (!m) throw new Unsupported("bad xref entry")
      if (m[3] === "n") {
        if (m[2] !== "00000") throw new Unsupported("non-zero generation")
        offsets.set(first + i, Number(m[1]))
      }
    }
  }
  const trailerStart = ws(pdf, p)
  if (pdf[trailerStart] !== 0x3c || pdf[trailerStart + 1] !== 0x3c) throw new Unsupported("no trailer dictionary")
  const trailer = skipDict(pdf, trailerStart).entries
  for (const key of ["Prev", "Encrypt", "XRefStm"]) if (trailer.has(key)) throw new Unsupported(`trailer has /${key}`)
  const size = Number(trailer.get("Size"))
  if (!Number.isInteger(size) || !trailer.has("Root")) throw new Unsupported("bad trailer")

  const objects = [...offsets.entries()].sort((a, b) => a[0] - b[0]).map(([num, off]) => parseObject(pdf, off, num))
  for (const o of objects) if (o.raw && /\/Type\s*\/(ObjStm|XRef)\b/.test(text(o.raw, 0, Math.min(o.raw.length, 200)))) throw new Unsupported("already compacted")

  // Output: original header, stream objects as they are, then object streams and the xref stream.
  const chunks: Uint8Array[] = []
  let length = 0
  const write = (chunk: Uint8Array | string) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk
    chunks.push(bytes)
    length += bytes.length
  }
  const firstOffset = Math.min(...offsets.values())
  write(pdf.subarray(0, firstOffset))

  const entries = new Map<number, [type: number, a: number, b: number]>()
  for (const o of objects) {
    if (!o.raw) continue
    entries.set(o.num, [1, length, 0])
    write(o.raw)
    write("\n")
  }

  let nextNum = size
  const loose = objects.filter((o) => o.body)
  for (let i = 0; i < loose.length; i += OBJECTS_PER_STREAM) {
    const group = loose.slice(i, i + OBJECTS_PER_STREAM)
    const streamNum = nextNum++
    const pairs: string[] = []
    const bodies: Uint8Array[] = []
    let at = 0
    group.forEach((o, index) => {
      pairs.push(`${o.num} ${at}`)
      bodies.push(o.body!, Buffer.from("\n"))
      at += o.body!.length + 1
      entries.set(o.num, [2, streamNum, index])
    })
    const head = pairs.join(" ") + "\n"
    const data = deflateSync(Buffer.concat([Buffer.from(head, "latin1"), ...bodies]), { level: 9 })
    entries.set(streamNum, [1, length, 0])
    write(`${streamNum} 0 obj\n<< /Type /ObjStm /N ${group.length} /First ${Buffer.byteLength(head, "latin1")} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`)
    write(data)
    write("\nendstream\nendobj\n")
  }

  const xrefNum = nextNum++
  const xrefOffset = length
  entries.set(xrefNum, [1, xrefOffset, 0])
  const total = nextNum
  const maxField = Math.max(xrefOffset, total)
  const w2 = maxField < 0x10000 ? 2 : maxField < 0x1000000 ? 3 : 4
  const rows = Buffer.alloc(total * (1 + w2 + 2))
  for (let n = 0, at = 0; n < total; n++) {
    const [type, a, b] = entries.get(n) ?? [0, 0, n === 0 ? 0xffff : 0]
    rows[at++] = type
    for (let k = w2 - 1; k >= 0; k--) rows[at++] = (a >>> (8 * k)) & 0xff
    rows[at++] = (b >>> 8) & 0xff
    rows[at++] = b & 0xff
  }
  const xref = deflateSync(rows, { level: 9 })
  const keep = [...trailer].filter(([key]) => key !== "Size").map(([key, value]) => `/${key} ${value}`).join(" ")
  write(`${xrefNum} 0 obj\n<< /Type /XRef /Size ${total} /W [1 ${w2} 2] ${keep} /Filter /FlateDecode /Length ${xref.length} >>\nstream\n`)
  write(xref)
  write(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const out = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/**
 * Returns a smaller, equivalent PDF, or the input itself when the file is not
 * one this compactor handles or the result would not be smaller.
 */
export function compactPdf(pdf: Uint8Array): Uint8Array {
  try {
    const out = compactOrThrow(pdf)
    return out.length < pdf.length ? out : pdf
  } catch {
    // Unsupported input, or a bug here: compaction must never fail a render.
    return pdf
  }
}
