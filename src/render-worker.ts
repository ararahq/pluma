// Worker thread for renderPdfAsync: compiles Typst source to PDF off the main
// thread. Loads only the compiler (not the dataset/context modules).
import { parentPort } from "node:worker_threads"
import { compilePdf, type CompileOptions } from "./compile.js"

interface Job {
  id: number
  source: string
  options: CompileOptions
}

if (!parentPort) throw new Error("render-worker must run as a worker thread")
const port = parentPort

port.on("message", ({ id, source, options }: Job) => {
  try {
    const out = compilePdf(source, options)
    // Own ArrayBuffer so it can be transferred without copying it again.
    const pdf = new Uint8Array(out.byteLength)
    pdf.set(out)
    port.postMessage({ id, pdf }, [pdf.buffer])
  } catch (error) {
    // The native compiler error carries its text in `code` ("0: unclosed delimiter") and an empty message.
    const err = error as Error & { code?: unknown }
    const code = typeof err?.code === "string" ? err.code : undefined
    port.postMessage({ id, error: { name: err?.name ?? "Error", message: err?.message || code || String(error), code } })
  }
})
