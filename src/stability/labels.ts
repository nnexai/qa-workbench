import type { CheckReadings, Finding, Measurement, TestAgreement } from "./types.ts"

// Shared by the command line, the saved page and the app. Keep this file free
// of imports that only work in Node.
export const findings: Record<Finding, string> = {
  stable: "Stable in this series",
  failing: "Fails consistently",
  review: "Needs a decision",
  unstable: "Unstable",
  unconfirmed: "Unconfirmed",
}
export const tones = {
  stable: "pass",
  failing: "fail",
  unstable: "fail",
  review: "review",
  unconfirmed: "inconclusive",
} as const satisfies Record<Finding, string>
const labels: Record<string, string> = {
  pass: "Passed",
  fail: "Failed",
  review: "Review",
  inconclusive: "Inconclusive",
  cancelled: "Cancelled",
  missing: "No result",
  absent: "Not observed",
  running: "Running",
  interrupted: "Interrupted",
}
export const label = (s: string) => labels[s] ?? s

export function agreement(t: TestAgreement) {
  const total = t.results.length
  const missing = t.counts.missing + t.counts.inconclusive + t.counts.cancelled
  const tally = (["pass", "fail", "review"] as const)
    .filter((s) => t.counts[s])
    .map((s) => t.counts[s] + " " + { pass: "passed", fail: "failed", review: "to review" }[s])
  if (missing) tally.push(missing + " without a result")
  return (
    { same: "Same result " + total + " of " + total + " times", contradictory: "Contradictory", incomplete: "Incomplete" }[
      t.agreement
    ] + " · " + tally.join(", ")
  )
}
export const checkTitle = (c: CheckReadings) => c.title + (c.width ? " · " + c.width + " px" : "")

// Keep the evidence link and the command-line advice on the same check.
// A run whose evidence is gone cannot confirm a repeated observation.
export const repeated = (t: TestAgreement) =>
  t.checks.find((c) =>
    c.readings.length > 0 && c.readings.every((r) => r.status === t.outcome) &&
    (t.agreement !== "same" || c.readings.length === t.results.length))

export const measurementStatus = (m: Measurement) =>
  m.state === "finished" ? label(m.verdict)
  : m.state === "not-run" ? "Not run"
  : label(m.state === "unavailable" ? "missing" : m.state)
export function measurementNotes(m: Measurement) {
  return [
    m.recorded && "Recorded as " + label(m.recorded).toLowerCase() + " when it finished.",
    m.release && "Release before · " + m.release.before.reason,
    m.release && "Release after · " + (m.release.after?.reason ?? "No final reading."),
    ...m.issues,
  ].filter((s): s is string => !!s)
}

// Contradictions first, then failures, gaps and open reviews.
export const ordered = (tests: TestAgreement[]) =>
  tests
    .map((t, i) => ({ t, i, rank: t.agreement === "contradictory" ? 0 : t.outcome === "fail" ? 1 : t.agreement === "incomplete" ? 2 : t.outcome === "review" ? 3 : 4 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ t }) => t)
