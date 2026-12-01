import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cachedCompilerCount } from "../src/compile.js"
import { renderPdf, renderPdfCloudSafe } from "../src/index.js"

const invoice = "# Invoice 1042\n\n| Item | Qty | Amount |\n|---|---|---|\n| Seat | 1 | $9.00 |\n\n**Total: $9.00**\n"
const RENDERS = 300
const MAX_RSS_GROWTH_MB = 200
const MAX_COMPILERS = 8

const rssMb = () => process.memoryUsage().rss / 1048576
const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dir, "fixtures", name)))

describe("compiler reuse", () => {
  it("should keep memory bounded across many renders", () => {
    renderPdf(invoice)
    const before = rssMb()
    for (let i = 0; i < RENDERS; i++) renderPdf(invoice)
    expect(rssMb() - before).toBeLessThan(MAX_RSS_GROWTH_MB)
  })

  it("should return the same bytes when the compiler is reused", () => {
    const first = renderPdf(invoice)
    const again = renderPdf(invoice)
    expect(Buffer.from(again).equals(Buffer.from(first))).toBe(true)
  })

  it("should not carry a logo from one cloud-safe render into the next", () => {
    const plain = renderPdfCloudSafe(invoice).pdf
    const withLogo = renderPdfCloudSafe(invoice, { logo: { data: fixture("logo.png"), width: "2cm" } }).pdf
    const plainAgain = renderPdfCloudSafe(invoice).pdf
    expect(Buffer.from(withLogo).equals(Buffer.from(plain))).toBe(false)
    expect(Buffer.from(plainAgain).equals(Buffer.from(plain))).toBe(true)
  })

  it("should cap how many compilers are kept when roots differ", () => {
    for (let i = 0; i < MAX_COMPILERS + 4; i++) {
      renderPdf(invoice, { root: mkdtempSync(join(tmpdir(), "pluma-root-")) })
    }
    expect(cachedCompilerCount()).toBeLessThanOrEqual(MAX_COMPILERS)
  })
})
