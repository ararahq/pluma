// One reusable worker thread for renderPdfAsync. Jobs are queued by the worker's
// message loop and run one at a time. The worker holds the process open only
// while a job is pending, so a script that awaits a render still finishes and
// an idle server is not kept alive by it.
import { Worker } from "node:worker_threads"
import type { CompileOptions } from "./compile.js"

interface Pending {
  resolve: (pdf: Uint8Array) => void
  reject: (error: Error) => void
}

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, Pending>()

function workerUrl(): URL {
  // Source runs (bun test, tsx) resolve the .ts file; the published build ships .js.
  const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js"
  return new URL(`./render-worker${ext}`, import.meta.url)
}

function failAll(error: Error): void {
  for (const job of pending.values()) job.reject(error)
  pending.clear()
}

function getWorker(): Worker {
  if (worker) return worker
  // Workers inherit the parent's Node flags; flags that only make sense for the
  // entry script (--input-type, --eval, --print) make the worker fail to start.
  const execArgv = process.execArgv.filter((arg) => !/^(--input-type|--eval|-e$|--print|-p$)/.test(arg))
  const w = new Worker(workerUrl(), { execArgv })
  w.unref()
  w.on("message", (msg: { id: number; pdf?: Uint8Array; error?: { name: string; message: string } }) => {
    const job = pending.get(msg.id)
    if (!job) return
    pending.delete(msg.id)
    if (pending.size === 0) w.unref()
    if (msg.error) {
      const error = new Error(msg.error.message)
      error.name = msg.error.name
      job.reject(error)
    } else {
      job.resolve(msg.pdf!)
    }
  })
  w.on("error", (error: unknown) => {
    if (worker === w) worker = null
    failAll(error instanceof Error ? error : new Error(String(error)))
  })
  w.on("exit", (code) => {
    if (worker === w) worker = null
    if (pending.size) failAll(new Error(`pluma render worker exited with code ${code}`))
  })
  worker = w
  return w
}

export function compilePdfAsync(source: string, options: CompileOptions): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    const w = getWorker()
    w.ref()
    w.postMessage({ id, source, options })
  })
}

/** Stops the render worker. Pending renders are rejected; the next renderPdfAsync starts a new worker. */
export async function closeRenderWorker(): Promise<void> {
  const w = worker
  worker = null
  if (!w) return
  failAll(new Error("pluma render worker was closed"))
  await w.terminate()
}
