import { z } from "zod"
import { key } from "../keys.ts"
import type { Attempt, CheckResult } from "./types.ts"

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const baseline = z.strictObject({
  id: key,
  outcome: z.enum(["pass", "fail", "uncertain"]),
  suite: digest.optional(),
  failures: digest.optional(),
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

// A linked trial tests the new edit against the original candidate, even
// when that candidate was previously compared with a different revision.
export function expectation(id: string, r?: CheckResult): Trial["checks"][number] {
  const first = r?.attempts[0]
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
    return { id, outcome: "uncertain" }
  return { id, outcome: first.outcome, suite: first.tests?.namesHash, failures: first.tests?.failuresHash }
}

type Sample = Pick<Attempt, "check" | "kind" | "outcome" | "tests" | "issues">
export function matchesOriginal(expected: Trial["checks"][number], sample?: Sample) {
  return (
    !!sample &&
    sample.check === expected.id &&
    sample.kind === "reference" &&
    expected.outcome !== "uncertain" &&
    expected.outcome === sample.outcome &&
    sample.tests?.namesHash === expected.suite &&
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
