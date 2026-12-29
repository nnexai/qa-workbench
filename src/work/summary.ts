import type { Outcome } from "../model.ts"
import { controlResult } from "./control-result.ts"
import type { Attempt, CheckResult, Work } from "./types.ts"

export function selection(item: Work, result: CheckResult) {
  if (item.removed) return item.withdrawn?.find((w) => w.check === result.id)?.signature
  const check = item.plan.checks.find((c) => c.id === result.id)
  const name = check?.report === "exit" ? "command" : result.attempts[0]?.tests?.namesHash
  if (name) return [item.plan.profile, result.id, name].join("/")
}

// Work is ordered newest first. An interrupted or contradictory pass cannot
// settle a failure when a later suite has dropped the failing test.
export function unresolved(items: Work[], checkId?: string) {
  const concerns: NonNullable<Work["concerns"]> = []
  const samples = items.flatMap((item) =>
    item.results
      .filter((r) => !checkId || r.id === checkId)
      .map((result) => ({
        item,
        result,
        signature: selection(item, result),
        commit: item.plan.source.commit,
      })),
  )
  const failed = new Set(
    samples.filter((s) => s.result.outcome === "fail").map((s) => s.signature + "@" + s.commit),
  )
  const passed = new Set<string>()
  const latest = items[0]!
  for (const { item, result, signature, commit } of samples) {
    if (
      result.outcome === "pass" &&
      signature &&
      item.ended &&
      !item.error &&
      !item.stopped &&
      !item.integrity &&
      item.results.length === item.plan.checks.length &&
      (!item.plan.reference || result.comparison === "improved" || result.comparison === "unchanged") &&
      !failed.has(signature + "@" + commit)
    )
      passed.add(signature)
    if (result.outcome !== "fail" || concerns.some((c) => c.check === result.id)) continue
    const mixed =
      signature &&
      latest.plan.source.commit === commit &&
      latest.results.some((r) => selection(latest, r) === signature)
    if (!mixed && signature && passed.has(signature)) continue
    concerns.push({
      id: item.id,
      check: result.id,
      kind: mixed ? "mixed" : "changed",
      removed: item.removed,
      reason: mixed
        ? "This commit both passed and failed the same check."
        : "An earlier failure still needs a clean pass with the same tests and setup.",
    })
  }
  return concerns
}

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

// The raw per-attempt observation stays in the test report. These are the
// claims a reader can still make after confirmation, comparison and audit.
export function namedCases(w: Work, id: string) {
  const check = w.plan.checks.find((s) => s.id === id)
  const r = w.results.find((s) => s.id === id)
  return check?.cases?.map((spec) => {
    const observed = (kind: Attempt["kind"]) =>
      r?.attempts.find((a) => a.kind === kind)?.tests?.cases?.find((c) => c.id === spec.id)
    const first = observed("candidate")
    const next = observed("confirmation")
    const base = observed("reference")
    const claim = (outcome: Outcome, reason?: string) => ({ ...spec, outcome, reason })
    if (!r || !first) return claim("inconclusive", r?.reason ?? "No test report.")
    if (r.recordedOutcome || r.attempts.some((a) => a.issues?.length))
      return claim("inconclusive", "Evidence is incomplete or has changed.")
    if (first.outcome === "inconclusive") return claim(first.outcome, first.reason)
    if (r.outcome === "inconclusive") return claim("inconclusive", r.reason)
    if (r.outcome === "fail" && w.plan.order.confirm) {
      if (!next || next.outcome === "inconclusive")
        return claim("inconclusive", "This case could not be confirmed.")
      if (first.outcome !== next.outcome)
        return claim("review", "This case gave different results in two clean runs.")
    }
    if (first.outcome !== "pass") return claim(first.outcome)
    const concern = w.concerns?.find((c) => c.check === id)
    if (concern) return claim("review", concern.reason)
    if (r.attempts.some((a) => !a.tests?.namesHash || a.outcome === "inconclusive"))
      return claim("inconclusive", "Another part of the test report was incomplete.")
    if (w.plan.reference) {
      if (!base || !r.comparison || base.outcome === "inconclusive")
        return claim("inconclusive", "The reference did not verify this case.")
      if (base.outcome === "review" || r.comparison === "uncertain")
        return claim("review", "The reference could not be compared reliably.")
    }
    return claim("pass")
  })
}

function criterion(checks: string[], w: Work): Outcome {
  const outcomes = checks.map((link) => {
    const [id, name] = link.split("/")
    if (name) return namedCases(w, id!)?.find((t) => t.id === name)?.outcome
    const status = w.results.find((r) => r.id === id)?.outcome
    return status === "pass" && w.concerns?.some((c) => c.check === id) ? "review" : status
  })
  if (outcomes.includes("fail")) return "fail"
  if (!outcomes.length || outcomes.some((v) => !v || v === "inconclusive")) return "inconclusive"
  return outcomes.includes("review") ? "review" : "pass"
}
export function acceptance(w: Work) {
  return w.plan.order.criteria?.map(({ text, checks = [] }) => ({
    text,
    checks,
    outcome: criterion(checks, w),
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
    request: w.request,
    concerns: w.concerns,
    verdict: w.verdict,
    calibration: controlResult(w),
    isolation: w.plan.isolation,
    current: w.current,
    error: w.error,
    tests: testCounts(w),
    evidence: evidenceCount(w),
    integrity: w.integrity,
    patchIntact: w.patchIntact,
    criteria: acceptance(w),
    checks: w.results.map(({ attempts, ...result }) => ({
      ...result,
      cases: namedCases(w, result.id),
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
