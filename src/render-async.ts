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

// Node flags that only make sense for the entry script. Inherited by a worker,
// they stop it from starting ("--input-type can only be used with string
// input"). The first group carries a value, inline (--eval=...) or next.
const ENTRY_FLAGS_WITH_VALUE = new Set(["--eval", "-e", "--print", "-p", "--input-type", "--watch-path"])
const ENTRY_FLAGS = new Set(["--check", "-c", "--interactive", "-i", "--test", "--watch"])

/**
 * The parent's Node flags without the entry-only ones, or undefined when there
 * is nothing to remove (then the worker inherits the flags as Node does by default).
 */
export function workerExecArgv(argv: readonly string[]): string[] | undefined {
  const out: string[] = []
  let changed = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const name = arg.split("=", 1)[0]
    if (ENTRY_FLAGS_WITH_VALUE.has(name)) {
      changed = true
      if (!arg.includes("=")) i++
    } else if (ENTRY_FLAGS.has(name)) {
      changed = true
    } else {
      out.push(arg)
    }
  }
  return changed ? out : undefined
}

function failAll(error: Error): void {
  for (const job of pending.values()) job.reject(error)
  pending.clear()
}

function getWorker(): Worker {
  if (worker) return worker
  const url = workerUrl()
  const execArgv = workerExecArgv(process.execArgv)
  let w: Worker
  try {
    w = execArgv ? new Worker(url, { execArgv }) : new Worker(url)
  } catch (error) {
    // An explicit execArgv is validated: process-wide flags (--expose-gc,
    // --inspect...) are refused. The worker does not need them.
    if ((error as { code?: string })?.code !== "ERR_WORKER_INVALID_EXEC_ARGV") throw error
    w = new Worker(url, { execArgv: [] })
  }
  w.unref()
  w.on("message", (msg: { id: number; pdf?: Uint8Array; error?: { name: string; message: string; code?: string } }) => {
    const job = pending.get(msg.id)
    if (!job) return
    pending.delete(msg.id)
    if (pending.size === 0) w.unref()
    if (msg.error) {
      const error: Error & { code?: string } = new Error(msg.error.message)
      error.name = msg.error.name
      if (msg.error.code !== undefined) error.code = msg.error.code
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
