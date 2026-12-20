import { existsSync } from "node:fs"
import { join } from "node:path"
import { getRun, runPath } from "./local.ts"
import { MAX_STEPS, recordingSchema, type Listing, type Plan, type Run } from "./model.ts"
import { clockTime, stepCost } from "./actions.ts"
import { sameScope } from "./recheck.ts"
import { hasFailureOnlyCheck, observationRef } from "./scopes.ts"
import { interruption } from "./interruption.ts"
import { behaviorVerdict, measures, compare } from "./metrics.ts"

// Only a requested replay can reuse an earlier action sequence. Similar
// requirements and automatic history matches never authorize more actions.
export function reusableSteps(r: Run, p: Plan, writePaths?: string[]) {
  if (
    !r.ended ||
    interruption(r) ||
    // The setup can choose a different item on each run. A saved sequence
    // may contain literal selectors and assertions from the earlier result.
    r.skills?.some((s) => s.kind === "live") ||
    !["pass", "fail"].includes(behaviorVerdict(r.rows, r.verdict)) ||
    r.coverage.missing.length ||
    r.rows.some((row) => row.status === "inconclusive" || (!row.quality && row.status === "review")) ||
    !p.agent ||
    !p.models.reviewer ||
    p.account ||
    p.effect !== "interact" ||
    writePaths?.length ||
    p.coverageGaps.length ||
    !sameScope(p, r.plan) ||
    p.revision !== r.plan.revision ||
    JSON.stringify(p.agent) !== JSON.stringify(r.plan.agent) ||
    !r.recordings
  )
    return
  const recordings: NonNullable<Run["recordings"]> = {}
  for (const width of p.widths) {
    const record = recordingSchema.safeParse(r.recordings[width])
    if (
      !record.success ||
      !record.data.anchors ||
      hasFailureOnlyCheck(record.data) ||
      record.data.actions.reduce((n, a) => n + stepCost(a), 0) > (p.maxSteps ?? MAX_STEPS)
    )
      return
    // A previous live clock reading is not an expectation for the next run.
    // Preserve the recording for inspection, but let the executor find new data.
    if (
      record.data.actions.some(
        (a) =>
          (a.op === "checkpoint" || a.op === "watch_reload") &&
          a.text?.match(new RegExp(clockTime, "g"))?.some((t) => !p.goal.includes(t)),
      )
    )
      return
    recordings[width] = record.data
  }
  return recordings
}

export function baseline(p: Plan, recent: Listing[], requested?: string) {
  // A deliberate replay should compare with the selected source even if the
  // same goal ran more recently through a different execution path.
  const source = requested ? recent.find((r) => r.id === requested) : undefined
  if (requested && !source) return
  for (const item of source ? [source] : recent) {
    if (item.target !== p.target || item.goal !== p.goal || !item.ended || item.verdict === "cancelled")
      continue
    try {
      const prior = getRun(item.id)
      if (!requested && interruption(prior)) continue
      if (sameScope(p, prior.plan)) return prior.id
    } catch {
      /* A stale index must not block a fresh test. */
    }
  }
}
function previous(r: Run) {
  const id = r.baseline ?? r.previous
  if (!id || !existsSync(join(runPath(id), "run.json"))) return
  try {
    const prior = getRun(id)
    if (sameScope(r.plan, prior.plan)) return prior
  } catch {
    // A removed or unreadable earlier result must not break the current report.
  }
}
export function changeSummary(r: Run) {
  if (!r.ended) return
  const prior = previous(r)
  if (!prior) return
  const result = compare(prior, r)
  const index = (run: Run) => new Map(run.rows.map((row) => [observationRef(row), row]))
  const before = index(prior),
    after = index(r)
  const observation = (row?: Run["rows"][number]) =>
    row && { actual: row.actual, status: row.status, review: row.wordingReview?.conclusion }
  return {
    id: prior.id,
    previous: prior.verdict,
    durationDeltaMs: result.durationDeltaMs,
    tokenDelta: result.tokenDelta,
    usdDelta: result.usdDelta,
    estimated: result.estimated,
    changes: result.changes,
    recheck: result.recheck,
    evidence: result.recheck?.items.map((item) => ({
      before: observation(before.get(item.beforeRef ?? "")),
      after: observation(after.get(item.afterRef ?? "")),
    })),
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
    interruption: stats.interruption,
    id: r.id,
    verdict: r.verdict,
    coverage: r.coverage,
    version: r.version,
    failedChecks: r.rows.flatMap((row) =>
      row.status === "fail"
        ? [
            {
              ref: observationRef(row),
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
