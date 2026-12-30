import type { Attempt, CheckResult, Work } from "./types.ts"
import { changeSummary } from "./change-types.ts"
import { consistentReplay } from "./replay.ts"
import { substantiated, trialSchema } from "./trial-proof.ts"

type Measurement = Pick<Attempt, "kind" | "check" | "outcome" | "tests" | "reason">
type Claim = Pick<CheckResult, "id" | "comparison" | "confirmation" | "reason">
type Cases = { id: string }[] | undefined

function successful(a: Measurement, cases: Cases) {
  if (a.outcome !== "pass") return false
  const t = a.tests
  if (!t) return !cases?.length
  return (
    Number.isSafeInteger(t.passed) &&
    t.passed > 0 &&
    t.failed === 0 &&
    t.skipped === 0 &&
    t.failures?.length === 0 &&
    !!t.namesHash &&
    t.expected !== "fail" &&
    (cases?.length ?? 0) === (t.cases?.length ?? 0) &&
    (t.cases ?? []).every((c, i) => c.outcome === "pass" && c.id === cases?.[i]?.id)
  )
}

// A clean file hash alone does not establish that the check actually passed.
// Use the same rule for live work and its offline receipt. A reference is the
// only attempt allowed to fail under a passing check.
export function supportsPass(claim: Claim, attempts: Measurement[], reference: boolean, cases?: Cases) {
  const first = attempts[0]
  if (!first || first.kind !== "candidate" || first.reason !== claim.reason || !successful(first, cases))
    return false
  if (attempts.some((a) => a.check !== claim.id || a.tests?.namesHash !== first.tests?.namesHash))
    return false
  let i = 1
  if (claim.confirmation !== undefined) {
    const next = attempts[i++]
    if (claim.confirmation !== "consistent" || next?.kind !== "confirmation" || !successful(next, cases))
      return false
  }
  if (reference) {
    const base = attempts[i++]
    if (base?.kind !== "reference") return false
    if (claim.comparison === "unchanged") {
      if (!successful(base, cases)) return false
    } else if (claim.comparison === "improved") {
      if (
        base.outcome !== "fail" ||
        (base.tests && (!base.tests.failed || base.tests.skipped || base.tests.hookFailures))
      )
        return false
    } else return false
  } else if (claim.comparison !== undefined) return false
  return attempts.length === i
}

export function inconsistent(w: Work) {
  const broken: string[] = []
  const specs = w.plan.checks
  const changes = w.plan.changes
  const trial = w.plan.trial
  if (
    trial &&
    (!trialSchema.safeParse(trial).success ||
      !w.plan.source.patch ||
      w.plan.reference?.commit !== w.plan.source.commit ||
      trial.checks.some((t) => !specs.some((s) => s.id === t.id)) ||
      (w.verdict === "pass" &&
        !substantiated(
          trial,
          w.results.flatMap((r) => r.attempts),
        )))
  )
    broken.push("trial")
  if (
    changes
      ? !changeSummary.safeParse(changes).success ||
        changes.added.some((g) => !specs.some((s) => s.id === g.check))
      : !!(w.plan.order.affected || w.plan.order.since)
  )
    broken.push("selection")
  if (
    w.verdict === "pass" &&
    (w.stopped ||
      w.error ||
      w.plan.gaps.length ||
      w.plan.changes?.review ||
      !specs.length ||
      w.results.length !== specs.length ||
      w.results.some((r, i) => r.id !== specs[i]?.id || r.outcome !== "pass"))
  )
    broken.push("receipt")
  for (const r of w.results) {
    const spec = specs.find((s) => s.id === r.id)
    if (
      !consistentReplay(
        { id: w.id, previous: w.previous, trial, isolation: w.plan.isolation, calibration: w.plan.control },
        spec?.replayArtifact,
        r,
        r.attempts,
        (a) => a.artifacts,
      ) ||
      (spec?.replayArtifact && !spec.artifacts?.includes(spec.replayArtifact))
    )
      broken.push(r.id + "/replay")
    if (r.outcome !== "pass") continue
    if (
      !spec ||
      r.title !== spec.title ||
      !supportsPass(r, r.attempts, !!w.plan.reference, spec.cases) ||
      r.attempts.some(
        (a) =>
          a.issues?.length ||
          a.artifacts[0]?.name !== "invocation.log" ||
          spec.artifacts?.some((name) => !a.artifacts.some((file) => file.name === name)) ||
          (a.outcome === "pass" &&
            (a.exit !== 0 ||
              (spec.report === "exit" ? !!a.tests : (a.tests?.passed ?? 0) < (spec.minimum ?? 1)))),
      )
    )
      broken.push(r.id + "/result")
  }
  return broken
}
