import { z } from "zod"
import { key } from "../keys.ts"
import type { Attempt, CheckResult, Work } from "./types.ts"

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const baseline = z.strictObject({
  id: key,
  outcome: z.enum(["pass", "fail", "uncertain"]),
  suite: digest.optional(),
  failures: digest.optional(),
  replay: digest.optional(),
})
export const trialSchema = z.strictObject({
  id: z.uuidv4(),
  reference: z
    .string()
    .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/)
    .optional(),
  checks: z
    .array(baseline)
    .min(1)
    .max(40)
    .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length),
})
export type Trial = z.infer<typeof trialSchema>

// Both execution and local suggestions receive an already assessed receipt.
// A recorded failure can stay open after its proof stops supporting a trial.
export function trialBaselineIssue(w: Work) {
  if (w.plan.control || w.plan.isolation || w.plan.source.patch)
    return "Choose original committed work. A private trial cannot be the base for another patch."
  if (!w.ended || w.stopped || w.verdict === "cancelled")
    return "Choose finished, uncancelled work before checking a fix."
  if (w.integrity || w.error || w.results.length !== w.plan.checks.length)
    return "The original work is incomplete or its proof is unavailable. Recheck that revision first."
}

// A linked trial tests the new edit against the original candidate, even
// when that candidate was previously compared with a different revision.
export function expectation(id: string, r?: CheckResult): Trial["checks"][number] {
  const first = r?.attempts[0]
  const replay = first?.replay && { replay: first.replay.sha256 }
  if (
    !first ||
    first.kind !== "candidate" ||
    first.issues?.length ||
    first.tests?.skipped ||
    (first.outcome !== "pass" && first.outcome !== "fail") ||
    (first.tests && !first.tests.namesHash) ||
    (first.outcome === "fail" &&
      (!first.tests?.failuresHash || r?.confirmation === "changed" || r?.confirmation === "unverified"))
  )
    return { id, outcome: "uncertain", ...replay }
  return {
    id,
    outcome: first.outcome,
    suite: first.tests?.namesHash,
    failures: first.tests?.failuresHash,
    ...replay,
  }
}

type Sample = Pick<Attempt, "check" | "kind" | "outcome" | "tests" | "issues" | "replay">
export function matchesOriginal(expected: Trial["checks"][number], sample?: Sample) {
  return (
    !!sample &&
    sample.check === expected.id &&
    sample.kind === "reference" &&
    expected.outcome !== "uncertain" &&
    expected.outcome === sample.outcome &&
    sample.tests?.namesHash === expected.suite &&
    sample.replay?.sha256 === expected.replay &&
    !sample.tests?.hookFailures &&
    !sample.tests?.skipped &&
    !sample.issues?.length &&
    (expected.outcome === "pass" || (!!expected.failures && sample.tests?.failuresHash === expected.failures))
  )
}

export function substantiated(trial: Trial, attempts: Sample[]) {
  return trial.checks.every((expected) =>
    matchesOriginal(
      expected,
      attempts.find((a) => a.check === expected.id && a.kind === "reference"),
    ),
  )
}
