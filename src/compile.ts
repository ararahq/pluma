import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler"

export interface CompileOptions {
  root?: string
  fontPaths?: string[]
  pdfTags?: boolean
  virtualFiles?: Record<string, Uint8Array>
}

// A workspace that exists only in memory: files mapped into it are the only ones a document can reach.
const VIRTUAL_WORKSPACE = "/pluma-virtual"

export function compilePdf(
  source: string,
  options: CompileOptions,
): Uint8Array {
  const virtualFiles = Object.entries(options.virtualFiles ?? {})
  const workspace = virtualFiles.length ? VIRTUAL_WORKSPACE : options.root
  const compiler = NodeCompiler.create({
    ...(workspace ? { workspace } : {}),
    ...(options.fontPaths?.length ? { fontArgs: [{ fontPaths: options.fontPaths }] } : {}),
  })
  try {
    for (const [name, data] of virtualFiles) compiler.mapShadow(`${VIRTUAL_WORKSPACE}/${name}`, Buffer.from(data))
    return compiler.pdf({ mainFileContent: source }, options.pdfTags === false ? { pdfTags: false } : undefined)
  } finally {
    compiler.evictCache(0)
  }
}

