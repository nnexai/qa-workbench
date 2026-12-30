import { isDeepStrictEqual as equal } from "node:util"
import { work } from "./store.ts"
import { acceptance, exampleChanges, testCounts } from "./summary.ts"
import { expectation, matchesOriginal } from "./trial-proof.ts"
import type { Work } from "./types.ts"

// A passing trial can help the owner review a fix. It never advances the
// request, changes the project verdict or assumes the change was committed.
export function proposal(original: Work, history: Work[]) {
  if (
    !original.ended ||
    original.verdict !== "fail" ||
    original.error ||
    original.integrity ||
    original.stopped ||
    original.plan.gaps.length ||
    original.plan.source.patch ||
    original.results.length !== original.plan.checks.length
  )
    return
  // Only surface the latest linked attempt. Never silently fall back to
  // an older pass after a retry is stopped, inconclusive or contradictory.
  const latest = history.find((w) => w.plan.trial?.id === original.id)
  if (latest?.verdict !== "pass") return
  try {
    const w = work(latest.id)
    const { source, reference, order, trial } = w.plan
    const patch = source.patch
    if (
      !patch ||
      !w.patchIntact ||
      !w.ended ||
      w.verdict !== "pass" ||
      w.integrity ||
      w.error ||
      !trial ||
      trial.id !== original.id ||
      w.plan.profile !== original.plan.profile ||
      order.project !== original.plan.order.project ||
      source.commit !== original.plan.source.commit ||
      reference?.commit !== source.commit ||
      trial.reference !== original.plan.reference?.commit ||
      order.brief !== original.plan.order.brief ||
      !equal(order.criteria, original.plan.order.criteria) ||
      !acceptance(w)?.every((c) => c.outcome === "pass")
    )
      return
    let recovered = 0
    for (const before of original.results) {
      const after = w.results.find((r) => r.id === before.id)
      const expected = expectation(before.id, before)
      if (!after || after.outcome !== "pass" || !matchesOriginal(expected, after.attempts.at(-1))) return
      if (before.outcome === "pass" && after.comparison === "unchanged") continue
      const changes = exampleChanges(w, after)
      if (
        before.outcome !== "fail" ||
        before.confirmation !== "reproduced" ||
        after.comparison !== "improved" ||
        !changes?.nowPassing.length ||
        changes.newFailures.length ||
        changes.stillFailing.length
      )
        return
      recovered += changes.nowPassing.length
    }
    if (!recovered) return
    return {
      work: w.id,
      view: "#projects/" + w.id,
      commit: source.commit,
      sha256: patch.sha256,
      files: patch.files,
      recovered,
      passed: testCounts(w).passed,
      retrieve: "qa work patch " + w.id + " --out " + order.project + "-" + w.id.slice(0, 8) + ".patch",
    }
  } catch {
    // Deletion, damaged evidence or a missing patch cannot promote a fix.
    return
  }
}
