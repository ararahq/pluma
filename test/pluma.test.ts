import { afterAll, describe, expect, it } from "bun:test"
import { escapeMarkup, escapeString } from "../src/escape.js"
import { extractFrontmatter } from "../src/frontmatter.js"
import { markdownToTypst } from "../src/md-to-typst.js"
import { markdownToTypstSource, renderPdf, renderPdfAsync, closeRenderWorker, normalizeInput, UnknownThemeError, createTheme, InvalidBrandError } from "../src/index.js"
import { parseArgs, resolveRun } from "../bin/pluma.js"
import { handleMcpRequest, serveMcp } from "../src/mcp.js"
import { workerExecArgv } from "../src/render-async.js"

describe("escape", () => {
  it("should escape typst markup specials", () => {
    expect(escapeMarkup("R$ 10 #tag *b* _i_ @ref [x]")).toBe(
      "R\\$ 10 \\#tag \\*b\\* \\_i\\_ \\@ref \\[x\\]",
    )
  })

  it("should escape quotes and backslashes in strings", () => {
    expect(escapeString('a "b" c\\d')).toBe('a \\"b\\" c\\\\d')
  })
})

describe("frontmatter", () => {
  it("should extract known keys and strip the block", () => {
    const { meta, body } = extractFrontmatter('---\ntitle: Oi\nauthor: "Ana"\nignored: x\n---\n# T')
    expect(meta).toEqual({ title: "Oi", author: "Ana" })
    expect(body).toBe("# T")
  })

  it("should return the document untouched without frontmatter", () => {
    const { meta, body } = extractFrontmatter("# T")
    expect(meta).toEqual({})
    expect(body).toBe("# T")
  })
})

describe("markdownToTypst", () => {
  it("should convert headings by depth", () => {
    expect(markdownToTypst("# A\n\n### B")).toBe("= A\n\n=== B\n")
  })

  it("should convert inline styles", () => {
    const out = markdownToTypst("**b** *i* ~~s~~ `c`")
    expect(out).toContain("*b*")
    expect(out).toContain("_i_")
    expect(out).toContain("#strike[s]")
    expect(out).toContain('#raw("c")')
  })

  it("should convert links and images", () => {
    const out = markdownToTypst("[x](https://a.io) ![alt](img.png)")
    expect(out).toContain('#link("https://a.io")[x]')
    expect(out).toContain('#image("img.png")')
  })

  it("should convert fenced code with language", () => {
    expect(markdownToTypst('```ts\nconst a = "b"\n```')).toBe(
      '#raw(block: true, lang: "ts", "const a = \\"b\\"")\n',
    )
  })

  it("should convert nested and ordered lists", () => {
    const out = markdownToTypst("1. um\n2. dois\n   - sub")
    expect(out).toContain("1. um")
    expect(out).toContain("2. dois")
    expect(out).toContain("  - sub")
  })

  it("should convert blockquotes", () => {
    expect(markdownToTypst("> citado")).toContain("#quote(block: true)[citado]")
  })

  it("should convert tables with alignment", () => {
    const out = markdownToTypst("| a | b |\n| :-- | --: |\n| 1 | 2 |")
    expect(out).toContain("columns: 2")
    expect(out).toContain("align: (left, right)")
    expect(out).toContain("table.header([*a*], [*b*])")
    expect(out).toContain("[1], [2]")
  })

  it("should keep words whole in tables that fit, and shrink or hyphenate only tables that do not", () => {
    const fits = markdownToTypst("| Mês | Investimento | Impressões |\n| :-- | --: | --: |\n| Setembro | R$ 1.000,00 | 120.000 |")
    expect(fits).toContain("#set text(hyphenate: false)\n#table(")

    const words = ["Responsabilidade", "Visualizações", "Engajamento", "Rentabilidade", "Faturamento", "Conversões"]
    const wide = markdownToTypst(
      `| ${words.join(" | ")} |\n|${" --: |".repeat(words.length)}\n| ${words.map(() => "1.000.000,00").join(" | ")} |`,
    )
    expect(wide).toMatch(/#set text\(hyphenate: false, size: 0\.\d\dem\)/)

    const crowded = markdownToTypst(
      `| ${[...words, ...words].join(" | ")} |\n|${" --: |".repeat(words.length * 2)}\n| ${[...words, ...words].join(" | ")} |`,
    )
    expect(crowded).toContain("#set text(hyphenate: true, size: 0.70em)")
  })

  it("should never hyphenate the title or headings", () => {
    const source = markdownToTypstSource("## Resultado de setembro e outubro de operação", { meta: { title: "Relatório da Padaria Horizonte" } })
    expect(source).toContain("#show heading: set text(hyphenate: false)")
    expect(source).toContain("#show heading: set par(justify: false)")
    expect(source).toMatch(/#set text\(hyphenate: false\)\n {2}#text\(size: 24pt, weight: 700, "Relatório da Padaria Horizonte"\)/)
  })

  it("should convert horizontal rules and drop raw html", () => {
    const out = markdownToTypst("a\n\n---\n\n<div>x</div>\n\nb")
    expect(out).toContain("#divider()")
    expect(out).not.toContain("<div>")
  })

  it("should escape user text so typst markup cannot be injected", () => {
    expect(markdownToTypst("preço: R$ 99 #eval")).toContain("R\\$ 99 \\#eval")
  })
})

describe("markdownToTypstSource", () => {
  it("should prepend the theme preamble with frontmatter meta", () => {
    const src = markdownToTypstSource('---\ntitle: Doc "X"\n---\n# Oi')
    expect(src).toContain("#set page(")
    expect(src).toContain('"Doc \\"X\\""')
    expect(src).toContain("= Oi")
  })

  it("should reject unknown themes", () => {
    expect(() => markdownToTypstSource("# a", { theme: "nope" })).toThrow(UnknownThemeError)
  })

  it("should accept a custom theme object", () => {
    const src = markdownToTypstSource("# a", {
      theme: { name: "t", preamble: () => "#set text(red)" },
    })
    expect(src.startsWith("#set text(red)")).toBe(true)
  })
})

describe("renderPdf", () => {
  it("should produce a valid pdf from full-featured markdown", () => {
    const md = [
      "---",
      "title: Teste",
      "author: Pluma",
      "---",
      "# Título",
      "Par com **negrito**, [link](https://a.io) e `code`.",
      "> quote",
      "- a",
      "- b",
      "| c1 | c2 |",
      "| --- | --- |",
      "| x | y |",
      "```js",
      "1 + 1",
      "```",
    ].join("\n\n")
    const pdf = renderPdf(md)
    expect(pdf.length).toBeGreaterThan(1000)
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-")
  })
})

describe("cli parseArgs", () => {
  it("should parse input, output and theme", () => {
    expect(parseArgs(["a.md", "-o", "b.pdf", "--theme", "clean", "-f", "fonts"])).toEqual({
      input: "a.md",
      output: "b.pdf",
      theme: "clean",
      fontPaths: ["fonts"],
      watch: false,
      json: false,
      emitTypst: false,
      help: false,
    })
  })

  it("should parse flags", () => {
    expect(parseArgs(["--typst", "a.md"]).emitTypst).toBe(true)
    expect(parseArgs(["-h"]).help).toBe(true)
  })

  it("should reject unknown flags", () => {
    expect(() => parseArgs(["--nope"])).toThrow("Unknown argument")
  })
})

describe("createTheme brand", () => {
  it("should apply fonts, colors, logo and footer to the preamble", () => {
    const src = markdownToTypstSource("# a", {
      brand: {
        fonts: { body: "Geist", mono: "Geist Mono" },
        colors: { accent: "#0e7490" },
        logo: { path: "logo.png", width: "3cm" },
        footer: "AraraHQ",
      },
      meta: { title: "Doc" },
    })
    expect(src).toContain('font: "Geist"')
    expect(src).toContain('#show raw: set text(font: "Geist Mono")')
    expect(src).toContain('rgb("#0e7490")')
    expect(src).toContain('#image("logo.png", width: 3cm)')
    expect(src).toContain('"AraraHQ"')
  })

  it("should reject invalid colors and lengths", () => {
    expect(() => createTheme({ colors: { accent: 'red")#eval' } }).preamble({})).toThrow(
      InvalidBrandError,
    )
    expect(() =>
      createTheme({ page: { marginX: '2cm")#eval' } }).preamble({}),
    ).toThrow(InvalidBrandError)
  })
})

describe("directives", () => {
  it("should convert pagebreak comments and ignore other html", () => {
    const out = markdownToTypst("a\n\n<!-- pagebreak -->\n\nb")
    expect(out).toContain("#pagebreak()")
    expect(markdownToTypst("<!-- qualquer coisa -->")).not.toContain("#")
  })
})

describe("layout avançado", () => {
  it("should pass typst fenced blocks through untouched", () => {
    const out = markdownToTypst('```typst\n#text(size: 16pt)[Grande]\n```')
    expect(out).toBe("#text(size: 16pt)[Grande]\n")
  })

  it("should wrap content between columns directives", () => {
    const out = markdownToTypst("<!-- columns:2 -->\n\ntexto\n\n<!-- /columns -->")
    expect(out).toContain("#columns(2, gutter: 16pt)[")
    expect(out.trim().endsWith("]")).toBe(true)
  })
})

describe("cli resolveRun (convenções)", () => {
  const dir = "/tmp/pluma-conv"
  it("should auto-discover brand.json and fonts dir next to the input", () => {
    require("node:fs").mkdirSync(dir + "/fonts", { recursive: true })
    require("node:fs").writeFileSync(dir + "/brand.json", '{"footer":"X"}')
    const { options, brandPath } = resolveRun(
      { fontPaths: [], watch: false, emitTypst: false, json: false, help: false },
      "# a",
      dir + "/doc.md",
    )
    expect(brandPath).toBe(dir + "/brand.json")
    expect(options.brand).toEqual({ footer: "X" })
    expect(options.fontPaths).toEqual([dir + "/fonts"])
  })

  it("should prefer frontmatter brand over convention", () => {
    require("node:fs").writeFileSync(dir + "/outra.json", '{"footer":"Y"}')
    const { options } = resolveRun(
      { fontPaths: [], watch: false, emitTypst: false, json: false, help: false },
      "---\nbrand: ./outra.json\n---\n# a",
      dir + "/doc.md",
    )
    expect(options.brand).toEqual({ footer: "Y" })
  })

  it("should let the --brand flag win over everything", () => {
    require("node:fs").writeFileSync(dir + "/flag.json", '{"footer":"Z"}')
    const { options } = resolveRun(
      { brandFile: dir + "/flag.json", fontPaths: [], watch: false, emitTypst: false, json: false, help: false },
      "---\nbrand: ./outra.json\n---\n# a",
      dir + "/doc.md",
    )
    expect(options.brand).toEqual({ footer: "Z" })
  })
})

describe("ai friendly", () => {
  it("should unwrap a document fenced as markdown by an llm", () => {
    const wrapped = '```markdown\n---\ntitle: Doc\n---\n# Oi\n```'
    const src = markdownToTypstSource(wrapped)
    expect(src).toContain("= Oi")
    expect(src).not.toContain("```")
  })

  it("should leave normal documents with inner fences untouched", () => {
    const md = "# a\n\n```ts\ncode\n```\n\ntexto depois"
    expect(normalizeInput(md)).toBe(md)
  })
})

describe("mcp server", () => {
  it("should answer initialize and list the render and read tools", async () => {
    const init = (await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" })) as any
    expect(init.result.serverInfo.name).toBe("pluma")
    const list = (await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any
    expect(list.result.tools.map((tool: any) => tool.name)).toEqual([
      "render_pdf",
      "read_pdf",
      "read_html",
      "read_url",
      "pluma_context_compile",
      "pluma_context_compile_start",
      "pluma_context_job_inspect",
      "pluma_context_job_cancel",
      "pluma_context_inspect",
      "pluma_context_sample",
      "pluma_context_query",
      "pluma_context_explain",
      "pluma_context_query_export",
      "pluma_context_export",
      "pluma_context_pin",
      "pluma_context_release",
    ])
    expect(list.result.tools[0].inputSchema.properties.root).toBeUndefined()
    const readHtmlTool = list.result.tools.find((tool: any) => tool.name === "read_html")
    const readUrlTool = list.result.tools.find((tool: any) => tool.name === "read_url")
    expect(readHtmlTool.inputSchema.properties.max_tokens).toMatchObject({
      type: "integer", minimum: 1, maximum: 1_000_000,
    })
    expect(readUrlTool.inputSchema.properties.timeout_ms).toMatchObject({
      type: "integer", minimum: 1_000, maximum: 30_000, default: 10_000,
    })
    expect(readUrlTool.inputSchema.properties.max_bytes).toMatchObject({
      type: "integer", minimum: 1, maximum: 20 * 1024 * 1024, default: 20 * 1024 * 1024,
    })
    const trusted = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 20, method: "tools/list" },
      { trustedLocal: true },
    )) as any
    expect(trusted.result.tools[0].inputSchema.properties.root).toBeDefined()
  })

  it("should render a pdf via tools/call", async () => {
    const out = "/tmp/pluma-mcp-test.pdf"
    const res = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "render_pdf", arguments: { markdown: "# MCP\n\nok", output_path: out } },
      },
      { trustedLocal: true },
    )) as any
    expect(res.result.isError).toBeUndefined()
    expect(res.result.content[0].text).toContain(`PDF generated at ${out}`)
    expect(res.result.content[0].text).not.toContain("gerado")
    const bytes = require("node:fs").readFileSync(out)
    expect(bytes.slice(0, 5).toString()).toBe("%PDF-")
  })

  it("should block raw Typst and paths outside cwd in safe MCP mode", async () => {
    const rawTypst = (await handleMcpRequest({
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: {
        name: "render_pdf",
        arguments: { markdown: "```typst\n#raw(read(\"package.json\"))\n```", output_path: "safe.pdf" },
      },
    })) as any
    expect(rawTypst.result.isError).toBe(true)
    expect(rawTypst.result.content[0].text).toContain("Raw Typst")

    const outside = (await handleMcpRequest({
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "render_pdf", arguments: { markdown: "# Safe", output_path: "/tmp/outside.pdf" } },
    })) as any
    expect(outside.result.isError).toBe(true)
    expect(outside.result.content[0].text).toContain("current working directory")
  })

  it("should return isError for bad arguments instead of crashing", async () => {
    const res = (await handleMcpRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "render_pdf", arguments: { markdown: 42 } },
    })) as any
    expect(res.result.isError).toBe(true)
  })

  it("should convert html to markdown via read_html", async () => {
    const res = (await handleMcpRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "read_html",
        arguments: { html: "<article><p>Hello MCP world with enough text to extract.</p></article>" },
      },
    })) as any
    expect(res.result.isError).toBeUndefined()
    expect(JSON.parse(res.result.content[0].text).markdown).toContain("Hello MCP world")
  })

  it("should reject agent-facing read limits above their MCP ceilings", async () => {
    const html = (await handleMcpRequest({
      jsonrpc: "2.0",
      id: 51,
      method: "tools/call",
      params: {
        name: "read_html",
        arguments: { html: "<p>Hello</p>", max_tokens: 1_000_001 },
      },
    })) as any
    expect(html.result.isError).toBe(true)
    expect(html.result.content[0].text).toContain("max_tokens must be an integer between 1 and 1000000")

    for (const [argument, value, ceiling] of [
      ["timeout_ms", 30_001, "30000"],
      ["max_bytes", 20 * 1024 * 1024 + 1, String(20 * 1024 * 1024)],
    ] as const) {
      const url = (await handleMcpRequest({
        jsonrpc: "2.0",
        id: 52,
        method: "tools/call",
        params: {
          name: "read_url",
          arguments: { url: "https://example.com", [argument]: value },
        },
      })) as any
      expect(url.result.isError).toBe(true)
      expect(url.result.content[0].text).toContain(`${argument} must be an integer between`)
      expect(url.result.content[0].text).toContain(ceiling)
    }
  })

  it("should ignore notifications", async () => {
    expect(await handleMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull()
  })

  it("should bound stdio frame size", async () => {
    const { PassThrough } = require("node:stream")
    const input = new PassThrough()
    const output = new PassThrough()
    let result = ""
    output.setEncoding("utf8")
    output.on("data", (chunk: string) => { result += chunk })
    serveMcp(input, output)
    input.write("x".repeat(2 * 1024 * 1024 + 1))
    await new Promise((resolvePromise) => setImmediate(resolvePromise))
    expect(result).toContain("frame exceeds the 2 MiB limit")
  })
})

describe("pdf tags", () => {
  const md = "# Report\n\n| Portal | DA |\n|:--|--:|\n" + Array.from({ length: 40 }, (_, i) => `| Portal ${i} | ${i} |`).join("\n")
  const has = (pdf: Uint8Array, marker: string) => Buffer.from(pdf).includes(marker)

  it("should tag the PDF by default", () => {
    expect(has(renderPdf(md), "/StructTreeRoot")).toBe(true)
  })

  it("should drop the tags and shrink the file with pdfTags: false", () => {
    const tagged = renderPdf(md)
    const plain = renderPdf(md, { pdfTags: false })
    expect(has(plain, "/StructTreeRoot")).toBe(false)
    expect(plain.length).toBeLessThan(tagged.length)
  })

  it("should map --no-tags to pdfTags: false", () => {
    expect(parseArgs(["doc.md", "--no-tags"]).noTags).toBe(true)
    expect(resolveRun(parseArgs(["doc.md", "--no-tags"]), "# x", "/tmp/doc.md").options.pdfTags).toBe(false)
    expect(resolveRun(parseArgs(["doc.md"]), "# x", "/tmp/doc.md").options.pdfTags).toBeUndefined()
  })
})

describe("renderPdfAsync", () => {
  const md = "# Relatório\n\n| Portal | DA |\n|:--|--:|\n" + Array.from({ length: 300 }, (_, i) => `| Portal ${i} — https://a.com/--b... | ${i} |`).join("\n")

  afterAll(async () => { await closeRenderWorker() })

  it("should render the same PDF as renderPdf", async () => {
    const pdf = await renderPdfAsync(md, { pdfTags: false })
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-")
    expect(pdf.length).toBe(renderPdf(md, { pdfTags: false }).length)
  })

  it("should keep the event loop free while compiling", async () => {
    await renderPdfAsync("# aquece")
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 1)
    const start = performance.now()
    await renderPdfAsync(md)
    const elapsed = performance.now() - start
    clearInterval(timer)
    // Sync rendering gets zero ticks in; here the timer keeps firing during the compile.
    expect(ticks).toBeGreaterThan(Math.min(5, elapsed / 4))
  })

  it("should run concurrent calls one after another and resolve each", async () => {
    const pdfs = await Promise.all([1, 2, 3].map((n) => renderPdfAsync(`# Doc ${n}`)))
    for (const pdf of pdfs) expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-")
  })

  it("should reject with the compiler error", async () => {
    const failure = await renderPdfAsync("```typst\n#let x = (\n```").catch((e) => e)
    expect(failure.message).toContain("unclosed delimiter")
    expect(failure.code).toContain("unclosed delimiter")
    // The worker survives a failed job.
    expect((await renderPdfAsync("# ok")).length).toBeGreaterThan(1000)
  })

  it("should reject invalid input before starting the worker", async () => {
    await expect(renderPdfAsync("# x", { theme: "nope" })).rejects.toThrow(UnknownThemeError)
  })

  it("should start a new worker after closeRenderWorker", async () => {
    await closeRenderWorker()
    expect((await renderPdfAsync("# de novo")).length).toBeGreaterThan(1000)
  })
})

describe("render worker flags", () => {
  it("should inherit the parent's flags when none are entry-only", () => {
    expect(workerExecArgv([])).toBeUndefined()
    expect(workerExecArgv(["--expose-gc", "--max-old-space-size=200"])).toBeUndefined()
  })

  it("should drop entry-only flags and their values", () => {
    expect(workerExecArgv(["--input-type=module", "--max-old-space-size=200"])).toEqual(["--max-old-space-size=200"])
    expect(workerExecArgv(["--expose-gc", "-e", "console.log(1)"])).toEqual(["--expose-gc"])
    expect(workerExecArgv(["--input-type", "module", "-p", "1+1", "--trace-warnings"])).toEqual(["--trace-warnings"])
    expect(workerExecArgv(["--eval=1", "--watch", "--conditions=dev"])).toEqual(["--conditions=dev"])
  })
})

describe("render entry point", () => {
  it("should not reach the dataset/context engine or the PDF reader", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs")
    const { dirname, resolve } = require("node:path") as typeof import("node:path")
    const seen = new Set<string>()
    const external = new Set<string>()
    const walk = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      for (const [, spec] of readFileSync(file, "utf8").matchAll(/^(?:import|export)\s[^;]*?from\s+"([^"]+)"/gm)) {
        if (spec.startsWith(".")) walk(resolve(dirname(file), spec.replace(/\.js$/, ".ts")))
        else external.add(spec)
      }
    }
    walk(resolve(import.meta.dir, "../src/render.ts"))
    const local = [...seen].map((f) => f.split("/src/")[1])
    expect(local.filter((f) => f.startsWith("context/") || f.startsWith("read/"))).toEqual([])
    expect([...external].filter((d) => !d.startsWith("node:")).sort()).toEqual(["@myriaddreamin/typst-ts-node-compiler", "marked"])
  })

  it("should export the same render API from the main entry", async () => {
    const render = await import("../src/render.js")
    const main = await import("../src/index.js")
    for (const name of Object.keys(render)) expect((main as Record<string, unknown>)[name]).toBe((render as Record<string, unknown>)[name])
  })
})
