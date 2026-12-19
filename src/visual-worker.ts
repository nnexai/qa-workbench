import { parentPort, workerData } from "node:worker_threads"
import { getRun } from "./local.ts"
import { explain, InputError } from "./model.ts"
import { visualCompare } from "./visual.ts"

try {
  const { before, after, overlay } = workerData
  const a = getRun(before),
    b = getRun(after)
  if (a.id !== before || b.id !== after) throw new InputError("The report does not match the requested ID.")
  parentPort!.postMessage({
    result: overlay === undefined ? visualCompare(a, b) : visualCompare(a, b, overlay),
  })
} catch (e) {
  parentPort!.postMessage({ error: explain(e) })
}
