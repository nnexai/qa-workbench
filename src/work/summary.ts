import type { Outcome } from "../model.ts"
import type { Attempt, CheckResult, Work } from "./types.ts"

export function testCounts(w: Work) {
  // A retry or a comparison measures the same scope again. Count only the
  // requested revision here. Every execution retains its own figures.
  const totals = { passed: 0, failed: 0, skipped: 0 }
  for (const r of w.results) {
    const t = r.attempts.find((a) => a.kind === "candidate")?.tests
    if (!t) continue
    for (const field of ["passed", "failed", "skipped"] as const) totals[field] += t[field]
  }
  return totals
}

function criterion(checks: string[], results: CheckResult[]): Outcome {
  const relevant = results.filter((r) => checks.includes(r.id))
  if (relevant.some((r) => r.outcome === "fail")) return "fail"
  if (
    !checks.length ||
    relevant.length !== checks.length ||
    relevant.some((r) => r.outcome === "inconclusive")
  )
    return "inconclusive"
  return relevant.some((r) => r.outcome === "review") ? "review" : "pass"
}
export function acceptance(w: Work) {
  return w.plan.order.criteria?.map(({ text, checks = [] }) => ({
    text,
    checks,
    outcome: criterion(checks, w.results),
  }))
}

export function evidenceCount(w: Work) {
  return w.results.reduce((n, r) => n + r.attempts.reduce((sum, a) => sum + a.artifacts.length, 0), 0)
}
export function failureNames(a?: Attempt) {
  return a?.tests?.failures ?? []
}

export function receipt(w: Work) {
  return {
    format: "qa.work.receipt/v1",
    id: w.id,
    view: "#projects/" + w.id,
    title: w.plan.title,
    project: w.plan.order.project,
    source: w.plan.source,
    reference: w.plan.reference,
    profile: w.plan.profile,
    submitted: w.submitted,
    started: w.started,
    ended: w.ended,
    previous: w.previous,
    verdict: w.verdict,
    current: w.current,
    error: w.error,
    tests: testCounts(w),
    evidence: evidenceCount(w),
    integrity: w.integrity,
    criteria: acceptance(w),
    checks: w.results.map(({ attempts, ...result }) => ({
      ...result,
      failures: failureNames(attempts[0]),
      diagnostics: attempts[0]?.tests?.diagnostics,
      attempts: attempts.length,
    })),
    unfinished: w.plan.checks
      .filter(
        (c) =>
          !w.results.some(
            (r) => c.id === r.id && (!w.plan.reference || r.attempts.some((a) => a.kind === "reference")),
          ),
      )
      .map((c) => c.id),
    omitted: w.plan.omitted,
    gaps: w.plan.gaps,
  }
}
