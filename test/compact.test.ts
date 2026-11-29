import { describe, expect, it } from "bun:test"
import { inflateSync } from "node:zlib"
import { compactPdf } from "../src/compact.js"
import { countPdfPages, readPdf, renderPdf, renderPdfAsync, closeRenderWorker } from "../src/index.js"
import { parseArgs, resolveRun } from "../bin/pluma.js"

const md = "# Relatório\n\nTexto com [link](https://exemplo.com/a--b...) e acentuação.\n\n| Portal | DA |\n|:--|--:|\n" +
  Array.from({ length: 120 }, (_, i) => `| [Portal ${i}](https://portal-${i}.com.br/x) | ${i} |`).join("\n")

const latin1 = (pdf: Uint8Array) => Buffer.from(pdf).toString("latin1")

/** Every `N 0 obj <value> endobj` of a Typst PDF, by number (values only, streams excluded). */
function looseObjects(pdf: Uint8Array): Map<number, string> {
  const out = new Map<number, string>()
  for (const m of latin1(pdf).matchAll(/(?:^|\n)(\d+) 0 obj\n([\s\S]*?)\nendobj/g)) {
    if (!/\bstream\r?\n/.test(m[2])) out.set(Number(m[1]), m[2].trim())
  }
  return out
}

/** The objects stored in the object streams of a compacted PDF, by number. */
function objectStreamContents(pdf: Uint8Array): Map<number, string> {
  const out = new Map<number, string>()
  const s = latin1(pdf)
  for (const m of s.matchAll(/\/Type \/ObjStm \/N (\d+) \/First (\d+) \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g)) {
    const start = m.index! + m[0].length
    const data = inflateSync(Buffer.from(pdf.subarray(start, start + Number(m[3])))).toString("latin1")
    const first = Number(m[2])
    const pairs = data.slice(0, first).trim().split(/\s+/).map(Number)
    for (let i = 0; i < pairs.length; i += 2) {
      const from = first + pairs[i + 1]
      const to = i + 3 < pairs.length ? first + pairs[i + 3] : data.length
      out.set(pairs[i], data.slice(from, to).trim())
    }
  }
  return out
}

describe("compactPdf", () => {
  const plain = renderPdf(md)
  const compact = compactPdf(plain)

  it("should make a Typst PDF smaller with an xref stream and object streams", () => {
    expect(compact.length).toBeLessThan(plain.length * 0.8)
    const s = latin1(compact)
    expect(s.startsWith("%PDF-1.7")).toBe(true)
    expect(s).toContain("/Type /XRef")
    expect(s).toContain("/Type /ObjStm")
    expect(s).not.toMatch(/\nxref\n/)
  })

  it("should keep every object byte for byte under the same number", () => {
    const before = looseObjects(plain)
    const after = objectStreamContents(compact)
    expect(after.size).toBe(before.size)
    for (const [num, body] of before) expect(after.get(num)).toBe(body)
  })

  it("should read back with the same pages and text", () => {
    expect(countPdfPages(compact)).toBe(countPdfPages(plain))
    expect(readPdf(compact).markdown).toBe(readPdf(plain).markdown)
  })

  it("should return its own output unchanged", () => {
    expect(compactPdf(compact)).toBe(compact)
  })

  it("should leave input it does not handle untouched", () => {
    const old = Buffer.from(plain)
    old.write("%PDF-1.4", 0, "latin1")
    for (const input of [new Uint8Array(old), plain.subarray(0, plain.length - 100), new Uint8Array([1, 2, 3]), Buffer.from("%PDF-1.7\nnada")]) {
      expect(compactPdf(input)).toBe(input)
    }
  })

  it("should be applied by renderPdf and renderPdfAsync with compact: true", async () => {
    expect(renderPdf(md, { compact: true }).length).toBe(compact.length)
    expect((await renderPdfAsync(md, { compact: true })).length).toBe(compact.length)
    expect(renderPdf(md).length).toBe(plain.length)
    await closeRenderWorker()
  })

  it("should map --compact to compact: true", () => {
    expect(resolveRun(parseArgs(["doc.md", "--compact"]), "# x", "/tmp/doc.md").options.compact).toBe(true)
    expect(resolveRun(parseArgs(["doc.md"]), "# x", "/tmp/doc.md").options.compact).toBeUndefined()
  })
})
