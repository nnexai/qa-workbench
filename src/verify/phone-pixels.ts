import { Worker } from "node:worker_threads"
import { InputError } from "../model.ts"
import { comparePhones, type PhoneDiff, type ScreenChange } from "./phone-diff.ts"

export type PixelPair = { id: string; before: Uint8Array; after: Uint8Array }
let pending = 0
async function measure<T>(pairs: PixelPair[], mask: boolean, signal?: AbortSignal) {
  if (pending >= 2) throw new InputError("Other screenshot comparisons are in progress. Try again shortly.")
  signal?.throwIfAborted()
  const worker = new Worker(new URL("./phone-pixels-worker.ts", import.meta.url), {
    workerData: { pairs, mask }, execArgv: [],
  })
  pending++
  const abort = () => void worker.terminate()
  signal?.addEventListener("abort", abort, { once: true })
  const timer = setTimeout(abort, 30_000)
  try {
    return await new Promise<T>((resolve, reject) => {
      worker.once("message", (m) => (m.error ? reject(new InputError(m.error)) : resolve(m.result)))
      worker.once("error", () => reject(new InputError("The screenshots could not be compared.")))
      worker.once("exit", () => reject(new InputError("The screenshot comparison stopped.")))
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", abort)
    await worker.terminate()
    pending--
  }
}

// The worker only receives bytes that matched their recorded hashes in this
// request. It has no access to a report ID, a path or the ledger.
function pairs(id: string, journey?: string, whole = false) {
  const { diff, images } = comparePhones(id, journey, whole)
  const found: PixelPair[] = []
  if (diff.state === "compared" && images)
    for (const { id, before, after } of diff.steps)
      if (before.screen && after.screen)
        found.push({ id, before: images.before[before.screen]!, after: images.after[after.screen]! })
  return { diff, found }
}
export async function phonePixels(
  id: string, signal?: AbortSignal, whole = false, journey?: string,
): Promise<{ diff: PhoneDiff; screens: ScreenChange[] }> {
  const { diff, found } = pairs(id, journey, whole)
  return { diff, screens: found.length ? await measure<ScreenChange[]>(found, false, signal) : [] }
}
export async function phoneMask(id: string, file: string, signal?: AbortSignal, journey?: string) {
  const pair = pairs(id, journey).found.find((p) => p.id === "step-" + file.slice(0, 2))
  if (!pair) throw new InputError("No verified pair of screenshots for this step.")
  return measure<Uint8Array>([pair], true, signal)
}
