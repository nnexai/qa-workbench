import { proposal } from "./proposal.ts"
import { openRequests, type OpenRequest } from "./requests.ts"
import { latestLinked, reviewContext } from "./store.ts"
import type { Work } from "./types.ts"

export type Followup = {
  project: string
  original: string
  work: string
  commit: string
  verdict: Work["verdict"]
  view: string
  candidate?: NonNullable<ReturnType<typeof proposal>>
  earlierCandidate?: OpenRequest["earlierCandidate"]
}

// Live pointers only. Never rewrite a historical decision, add patch bytes
// or import an unrelated pass from a project with the same name.
export function followup(base: Work, context = reviewContext()): Followup | undefined {
  const project = base.plan.order.project
  if (
    !base.ended ||
    base.plan.control ||
    base.plan.isolation ||
    base.plan.source.patch ||
    (!base.request && base.verdict !== "fail")
  )
    return
  try {
    const w = base.request ? latestLinked(base.id) : base
    if (w.plan.source.patch || w.plan.order.project !== project || w.request !== base.request) return
    const request = w.request
      ? openRequests(project, context.observe, context).find((r) => r.id === w.id)
      : undefined
    const candidate = w.request ? request?.candidate : proposal(w, context.history(project))
    const earlierCandidate = request?.earlierCandidate
    if (w.id === base.id && !candidate && !earlierCandidate) return
    return {
      project,
      original: base.id,
      work: w.id,
      commit: w.plan.source.commit,
      verdict: request?.verdict ?? w.verdict,
      view: "#projects/" + w.id,
      candidate,
      earlierCandidate,
    }
  } catch {
    // A receipt can be withdrawn between the proof review and this lookup.
    // Keep the original result available without a follow-up claim.
    return
  }
}
