import type { Attempt, CheckResult } from "./types.ts"

const digest = /^[0-9a-f]{64}$/
export type Signature = { suite: string; failure: string; tests: number; failed: number }
type Observation = Pick<Attempt, "kind" | "check" | "outcome" | "tests">
type Result = Pick<CheckResult, "id" | "outcome" | "confirmation" | "comparison"> & {
  attempts: Observation[]
}

// Display names can be clipped, missing, or identical for different tests.
// Compare the complete suite and complete failure set on every attempt.
export function isolationProblem(r: Result, target: Signature, seed = false) {
  for (const a of r.attempts) {
    const t = a.tests
    if (a.check !== r.id || !t || t.hookFailures) return "An attempt did not produce complete evidence."
    if (t.skipped) return "An attempt skipped tests."
    if (t.namesHash !== target.suite || t.passed + t.failed !== target.tests)
      return "The named test suite changed."
    if (t.cases?.some((c) => c.outcome !== "pass" && c.outcome !== "fail"))
      return "A registered case did not report a definite result."
    if (a.outcome === "fail") {
      if (t.failuresHash !== target.failure || t.failed !== target.failed)
        return "The failing test identities differ from the original regression."
    } else if (a.outcome !== "pass" || t.failed || t.failures.length) return "An attempt was inconclusive."
  }
  const [first, repeat, reference] = r.attempts
  if (
    r.attempts.length !== (seed ? 3 : 2) ||
    first?.kind !== "candidate" ||
    repeat?.kind !== "confirmation" ||
    first.outcome !== repeat.outcome ||
    first.outcome !== r.outcome ||
    r.confirmation !== (r.outcome === "fail" ? "reproduced" : "consistent")
  )
    return "Two clean attempts did not agree."
  if (seed && (reference?.kind !== "reference" || reference.outcome !== "pass"))
    return "The reference did not pass."
}

export function regression(r: Result) {
  const t = r.attempts[0]?.tests
  if (
    r.outcome !== "fail" ||
    r.comparison !== "regression" ||
    !t?.namesHash ||
    !digest.test(t.namesHash) ||
    !t.failuresHash ||
    !digest.test(t.failuresHash) ||
    !t.failed
  )
    return
  const target = { suite: t.namesHash, failure: t.failuresHash, tests: t.passed + t.failed, failed: t.failed }
  if (!isolationProblem(r, target, true)) return { check: r.id, target, failures: t.failures }
}
