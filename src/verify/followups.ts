import { followup, type Followup } from "../work/followup.ts"
import { reviewContext } from "../work/store.ts"
import type { Verified } from "./run.ts"

export function followups({ result, proofs }: Verified) {
  const found: Followup[] = []
  const context = reviewContext()
  for (const t of result.items) {
    if (t.kind !== "project" || !t.proof || !t.work || t.patch) continue
    const base = proofs.find((p) => p.folder === t.proof!.folder)
    if (!base || !("work" in base) || base.work.id !== t.work) continue
    const next = followup(base.work, context)
    if (next) found.push(next)
  }
  return found.length ? found : undefined
}
