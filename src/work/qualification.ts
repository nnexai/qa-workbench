import { checkChallenge } from "../verify/challenge.ts"
import { record } from "../verify/records.ts"
import { assessed } from "./artifacts.ts"
import { ancestry } from "./history.ts"
import type { Work } from "./types.ts"

type Hold = {
  verification: string
  reason: string
  view?: string
  repeat?: string
  pending?: true
}

// A clean product measurement can be correct even if the test missed a
// deliberate defect. Recheck that separate proof before teaching another
// ticket its assignments or considering a challenged request complete.
function inspect(original: Work, checks: string[], held: Map<string, Hold>) {
  const { verification } = original.challenge!
  const view = "#projects/verify/" + verification
  function all(reason: string, extra?: Partial<Hold>) {
    for (const id of checks) held.set(id, { verification, reason, ...extra })
  }
  try {
    if (original.removed) return all("The product measurement was removed. Run a fresh challenge.")
    const { progress, result } = record(verification)
    if (!progress.ended) return all("Waiting for the deliberate fault checks.", { view, pending: true })
    const i = result?.items.findIndex((t) => t.work === original.id) ?? -1
    const target = result?.items[i]
    const c = target?.challenge
    if (
      !target?.proof ||
      !c ||
      c.profile !== original.plan.profile ||
      target.commit !== original.plan.source.commit
    )
      return all("The requested challenge is incomplete. Review the original verification.", { view })
    checkChallenge(c, assessed(original), i, true)
    for (const check of checks) {
      const trials = c.faults.filter((f) => f.check === check)
      const fault = trials.find((f) => f.state !== "caught" || !f.proof)
      if (trials.length && !fault) continue
      held.set(check, {
        verification,
        view,
        repeat: progress.repeatable ? "qa verify --repeat " + verification : undefined,
        reason: !fault
          ? "No deliberate fault tested this check. Review the challenge."
          : fault.state === "missed"
            ? "The check missed a deliberate fault · " + fault.title
            : "Review the deliberate fault · " + fault.title + ". " + fault.reason,
      })
    }
  } catch {
    // Removing a combined report or damaging evidence cannot promote an
    // unsupported assignment to a verified precedent.
    all("The challenge proof is unavailable. Submit a fresh verification with deliberate faults.")
  }
}

// Newest first. A plain pass cannot settle a missed challenge. A fresh
// challenge can release one check without changing the others. Testing
// an older or unrelated branch cannot clear a later missed defect.
export function qualification(history: Work[], profile: string) {
  const passed = new Map<string, string[]>()
  const later = ancestry()
  const held = new Map<string, Hold>()
  for (const w of history) {
    if (!w.challenge || w.plan.profile !== profile) continue
    const commit = w.plan.source.commit
    const checks = w.challenge.checks.filter(
      (id) =>
        !held.has(id) &&
        !passed.get(id)?.some((head) => head === commit || later(w.plan.order.project, commit, head)),
    )
    if (!checks.length) continue
    inspect(w, checks, held)
    for (const id of checks) if (!held.has(id)) passed.set(id, [...(passed.get(id) ?? []), commit])
  }
  return held
}

export function assignmentHold(held: Map<string, Hold>, links?: string[]) {
  for (const link of links ?? []) {
    const hold = held.get(link.split("/")[0]!)
    if (hold) return hold
  }
}
