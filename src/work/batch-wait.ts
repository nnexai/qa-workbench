import { explain } from "../model.ts"
import { wait } from "./dispatch.ts"
import { work } from "./store.ts"
import type { Work } from "./types.ts"

// A receipt can disappear or lose evidence while another item runs. Wait
// for all deliveries first, then build the response from fresh receipts.
export async function finishBatch<T extends Pick<Work, "id" | "verdict">>(
  entries: T[],
  report: (w: Work) => T,
  blocked: (entry: T, reason: string) => void,
) {
  const ready: T[] = []
  for (const entry of entries) {
    try {
      if (entry.verdict === "queued" || entry.verdict === "running") await wait(entry.id)
      ready.push(entry)
    } catch (e) {
      blocked(entry, explain(e))
    }
  }
  const results: T[] = []
  for (const entry of ready) {
    try {
      results.push(report(work(entry.id)))
    } catch (e) {
      blocked(entry, explain(e))
    }
  }
  return results
}
