import { existsSync } from "node:fs"
import { join } from "node:path"
import { getRun, runPath } from "./local.ts"
import type { Listing, Plan, Run } from "./model.ts"
import { measures, compare } from "./metrics.ts"

function sameScope(next: Plan, prior: Plan) {
  return (
    !next.inputKeys?.length &&
    !prior.inputKeys?.length &&
    next.contextRevision !== undefined &&
    next.contextRevision === prior.contextRevision &&
    next.target === prior.target &&
    next.goal === prior.goal &&
    next.account === prior.account &&
    next.fixture === prior.fixture &&
    next.widths.join() === prior.widths.join() &&
    next.effect === prior.effect &&
    JSON.stringify(next.request.readPaths) === JSON.stringify(prior.request.readPaths)
  )
}
export function baseline(p: Plan, recent: Listing[]) {
  for (const item of recent) {
    if (item.target !== p.target || item.goal !== p.goal || !item.ended || item.verdict === "cancelled")
      continue
    try {
      const prior = getRun(item.id)
      if (sameScope(p, prior.plan)) return prior.id
    } catch {
      /* A stale index must not block a fresh test. */
    }
  }
}
function previous(r: Run) {
  const id = r.baseline ?? r.previous
  if (!id || !existsSync(join(runPath(id), "run.json"))) return
  const prior = getRun(id)
  if (sameScope(r.plan, prior.plan)) return prior
}
export function changeSummary(r: Run) {
  if (!r.ended) return
  const prior = previous(r)
  if (!prior) return
  const result = compare(prior, r)
  return {
    id: prior.id,
    previous: prior.verdict,
    durationDeltaMs: result.durationDeltaMs,
    changes: result.changes,
  }
}
// Historical observations never count as current measurements. Provide only
// structured troubleshooting hints from a matching request and test identity.
export function priorHints(r: Run) {
  const prior = previous(r)
  if (!prior || !prior.plan.agent) return
  const stats = measures(prior)
  return {
    instruction:
      "This is a past attempt on the same requirement. Verify independently. Never treat it as current evidence.",
    outcome: prior.verdict,
    missing: prior.coverage.missing,
    errors: stats.issues,
    retries: stats.retries,
    blockedRequests: stats.blocked.length,
    priorFailures: stats.failed,
    unsuccessfulTools: [...new Set(prior.trace?.filter((s) => !s.ok && s.name).map((s) => s.name))],
  }
}
export function diagnose(r: Run) {
  const stats = measures(r)
  const trace = r.trace ?? []
  const events = r.activity ?? []
  const runner = trace.flatMap((s, i) => {
    if (s.ok) return []
    const recovered = trace
      .slice(i + 1)
      .some(
        (later) =>
          later.ok &&
          later.kind === s.kind &&
          later.name === s.name &&
          later.role === s.role &&
          later.width === s.width,
      )
    return [
      {
        at: s.at,
        kind: s.kind,
        operation: s.name,
        role: s.role,
        width: s.width,
        problem: s.problem,
        ms: s.ms,
        laterSucceeded: recovered,
      },
    ]
  })
  return {
    format: "qa-diagnostic/v1",
    id: r.id,
    verdict: r.verdict,
    coverage: r.coverage,
    version: r.version,
    failedChecks: r.rows.flatMap((row) =>
      row.status === "fail"
        ? [
            {
              ref: row.check + "/" + row.id + "@" + row.width,
              title: row.title,
              expected: row.expected,
              actual: row.actual,
              evidence: row.evidence,
              lastSteps: row.steps?.slice(-5),
            },
          ]
        : [],
    ),
    unanswered: [
      ...r.plan.coverageGaps,
      ...r.rows.filter((row) => row.status === "inconclusive").map((row) => row.actual),
    ],
    runner,
    actionErrors: events.filter((a) => a.error),
    warnings: r.events.filter((e) => e.kind === "warning"),
    reviewRequests: events.filter((a) => a.tool === "follow_up"),
    blockedRequests: stats.blocked,
    slowestCalls: stats.bottlenecks,
    usage: stats.usage,
    previous: changeSummary(r),
  }
}
