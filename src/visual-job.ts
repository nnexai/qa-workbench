import { Worker } from "node:worker_threads"
import { InputError } from "./model.ts"
import type { Visual } from "./visual.ts"

let pending = 0
export async function visualJob(before: string, after: string, signal: AbortSignal, overlay?: string) {
  if (pending >= 2) throw new InputError("Other screenshot comparisons are in progress. Try again shortly.")
  signal.throwIfAborted()
  const worker = new Worker(new URL("./visual-worker.ts", import.meta.url), {
    workerData: { before, after, overlay },
    execArgv: [],
  })
  pending++
  const abort = () => void worker.terminate()
  signal.addEventListener("abort", abort, { once: true })
  const timer = setTimeout(abort, 30000)
  try {
    return await new Promise<Visual | Uint8Array>((resolve, reject) => {
      worker.once("message", (m) => (m.error ? reject(new InputError(m.error)) : resolve(m.result)))
      worker.once("error", () => reject(new InputError("Unable to read the screenshots.")))
      worker.once("exit", () => reject(new InputError("Screenshot comparison stopped.")))
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", abort)
    await worker.terminate()
    pending--
  }
}
