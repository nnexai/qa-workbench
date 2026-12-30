import { selection } from "./summary.ts"
import type { Work } from "./types.ts"

// Called only for a closed request with a reviewed passing receipt. A past
// unassigned criterion, one-off failure, deliberate fault, or private trial
// must not silently add an ongoing obligation to the update sweep.
export function repairedRequest(group: Work[], read: (w: Work) => Work) {
  const latest = group[0]!
  if (
    !latest.ended ||
    latest.verdict !== "pass" ||
    latest.plan.source.patch ||
    latest.plan.control ||
    latest.plan.isolation
  )
    return
  const tested = new Set(latest.results.map((r) => selection(latest, r)).filter(Boolean))
  for (const before of group.slice(1)) {
    if (
      before.removed ||
      !before.ended ||
      before.verdict !== "fail" ||
      before.error ||
      before.plan.source.patch ||
      before.plan.control ||
      before.plan.isolation ||
      before.plan.profile !== latest.plan.profile ||
      before.plan.source.commit === latest.plan.source.commit
    )
      continue
    const observed = read(before)
    if (observed.integrity) continue
    const checks = observed.results.flatMap((r) => {
      const first = r.attempts[0]
      if (
        r.outcome !== "fail" ||
        r.confirmation !== "reproduced" ||
        !first?.tests?.namesHash ||
        !first.tests.failuresHash ||
        first.tests.hookFailures ||
        first.tests.skipped ||
        !tested.has(selection(observed, r))
      )
        return []
      return [r.id]
    })
    if (!checks.length) continue
    return {
      id: latest.id,
      project: latest.plan.order.project,
      title: latest.plan.title,
      commit: latest.plan.source.commit,
      profile: latest.plan.profile,
      repair: { failure: before.id, commit: before.plan.source.commit, checks },
    }
  }
}

export type RepairedRequest = NonNullable<ReturnType<typeof repairedRequest>>
