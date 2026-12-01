import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler"
import { compactPdf } from "./compact.js"

export interface CompileOptions {
  root?: string
  fontPaths?: string[]
  pdfTags?: boolean
  compact?: boolean
  virtualFiles?: Record<string, Uint8Array>
}

// A workspace that exists only in memory: files mapped into it are the only ones a document can reach.
const VIRTUAL_WORKSPACE = "/pluma-virtual"

const MAX_COMPILERS = 8
const CACHE_MAX_AGE = 10

const compilers = new Map<string, NodeCompiler>()

export interface CompiledPdf {
  pdf: Uint8Array
  /** Page count from the Typst document itself, no need to parse the PDF. */
  pageCount: number
}

function compilerFor(workspace: string | undefined, fontPaths: string[] | undefined): NodeCompiler {
  const key = JSON.stringify([workspace ?? null, fontPaths ?? []])
  const cached = compilers.get(key)
  if (cached) {
    compilers.delete(key)
    compilers.set(key, cached)
    return cached
  }
  const compiler = NodeCompiler.create({
    ...(workspace ? { workspace } : {}),
    ...(fontPaths?.length ? { fontArgs: [{ fontPaths }] } : {}),
  })
  compilers.set(key, compiler)
  if (compilers.size > MAX_COMPILERS) compilers.delete(compilers.keys().next().value as string)
  return compiler
}

/** How many compilers are kept for reuse. Exposed for tests. */
export function cachedCompilerCount(): number {
  return compilers.size
}

export function compilePdfDocument(source: string, options: CompileOptions): CompiledPdf {
  const virtualFiles = Object.entries(options.virtualFiles ?? {})
  const workspace = virtualFiles.length ? VIRTUAL_WORKSPACE : options.root
  const compiler = compilerFor(workspace, options.fontPaths)
  try {
    for (const [name, data] of virtualFiles) compiler.mapShadow(`${VIRTUAL_WORKSPACE}/${name}`, Buffer.from(data))
    const pdfOptions = options.pdfTags === false ? { pdfTags: false } : undefined
    const compiled = compiler.compile({ mainFileContent: source })
    const doc = compiled.result
    // On a compile error, let pdf() raise it: same message and type as before.
    if (!doc || compiled.hasError()) return { pdf: compiler.pdf({ mainFileContent: source }, pdfOptions), pageCount: 0 }
    const pdf = compiler.pdf(doc, pdfOptions)
    return { pdf: options.compact ? compactPdf(pdf) : pdf, pageCount: doc.numOfPages }
  } finally {
    if (virtualFiles.length) compiler.resetShadow()
    compiler.evictCache(CACHE_MAX_AGE)
  }
}

export function compilePdf(source: string, options: CompileOptions): Uint8Array {
  return compilePdfDocument(source, options).pdf
}
