import type { Attempt, CheckResult, Work } from "./types.ts"

// Use the same evidence standard when a result leaves the local work store.
// The clean reference, candidate and confirmation must agree on test identity.
export function demonstratedFault(
  result: Pick<CheckResult, "id" | "outcome" | "comparison" | "confirmation">,
  attempts: Pick<Attempt, "check" | "kind" | "outcome" | "tests">[],
) {
  const [candidate, confirmation, reference] = attempts
  const clean = reference?.tests
  return (
    attempts.length === 3 &&
    candidate?.kind === "candidate" &&
    confirmation?.kind === "confirmation" &&
    reference?.kind === "reference" &&
    reference.outcome === "pass" &&
    clean?.expected === "pass" &&
    !!clean.namesHash &&
    clean.passed > 0 &&
    !clean.failed &&
    !clean.skipped &&
    result.outcome === "fail" &&
    result.confirmation === "reproduced" &&
    result.comparison === "regression" &&
    reference.check === result.id &&
    !!candidate.tests?.failuresHash &&
    [candidate, confirmation].every(
      (a) =>
        a.check === result.id &&
        a.outcome === "fail" &&
        a.tests?.expected === "fail" &&
        !a.tests.hookFailures &&
        a.tests.namesHash === clean.namesHash &&
        a.tests.failuresHash === candidate.tests?.failuresHash &&
        a.tests.failed === 1 &&
        !a.tests.skipped &&
        a.tests.passed + 1 === clean.passed,
    )
  )
}

export type Sensitivity = "caught" | "missed" | "different" | "inconclusive" | "waiting" | "cancelled"

// The verdict of the modified program stays visible on its own. This is a
// separate measurement of the test against a controlled, named fault.
export function controlResult(w: Work) {
  const control = w.plan.control
  if (!control) return
  const finding = (state: Sensitivity, reason: string) => ({ ...control, state, reason })
  if (!w.ended) return finding("waiting", "Waiting for both trials and the clean reference.")
  if (w.verdict === "cancelled") return finding("cancelled", "The calibration stopped early.")
  if (w.error || w.integrity || w.patchIntact === false)
    return finding("inconclusive", w.error ?? "Restore the missing evidence or run this control again.")
  const check = w.results[0]
  if (
    !w.plan.source.patch ||
    w.plan.reference?.commit !== w.plan.source.commit ||
    w.results.length !== 1 ||
    !check ||
    check.id !== control.check
  )
    return finding("inconclusive", "The controlled change and its reference do not match.")
  const ref = check.attempts.find((a) => a.kind === "reference")
  const first = check.attempts.find((a) => a.kind === "candidate")
  const next = check.attempts.find((a) => a.kind === "confirmation")
  if (ref?.outcome !== "pass" || ref.tests?.expected !== "pass" || !ref.tests.namesHash)
    return finding("inconclusive", "Verify the expected test on the unchanged commit first.")
  if (
    !first ||
    !next ||
    check.attempts.length !== 3 ||
    check.attempts.some(
      (a) =>
        a.issues?.length ||
        !a.artifacts.length ||
        !a.tests ||
        a.tests.skipped ||
        a.tests.namesHash !== ref.tests?.namesHash,
    )
  )
    return finding("inconclusive", "All three runs need matching tests and complete evidence.")
  if (
    check.confirmation === "consistent" &&
    check.comparison === "unchanged" &&
    [first, next].every((a) => a.outcome === "pass" && a.tests?.expected === "pass")
  )
    return finding("missed", "Both modified runs passed. Strengthen this test or revise the proposed fault.")
  if (
    check.confirmation !== "reproduced" ||
    check.comparison !== "regression" ||
    !first.tests?.failuresHash ||
    first.tests.failuresHash !== next.tests?.failuresHash
  )
    return finding("inconclusive", "The two modified runs did not demonstrate the same regression.")
  if ([first, next].some((a) => a.tests?.expected !== "fail" || a.tests.failed !== 1))
    return finding("different", "Another test failed. Narrow the change or review the expected test.")
  if (w.verdict !== "fail" || !demonstratedFault(check, check.attempts))
    return finding("inconclusive", "The controlled attempts do not support the recorded failure.")
  return finding("caught", "Only the expected test failed in both copies. It passed on the unchanged commit.")
}
