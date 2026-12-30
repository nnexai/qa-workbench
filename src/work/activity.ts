import { needsAttention } from "../history-view.ts"
import { latestRecords, recordedOutcomes, type Listing, type Recorded } from "../verify/records.ts"
import { recordedWork, workScopes, type WorkScope } from "./store.ts"
import type { Summary } from "./types.ts"

export const activityLimit = 300

// One target of a report. Open checks still need a pass. Answers are the
// checks that returned a usable result, with that result.
type Part = { subject: string; trial: boolean }
type Open = Part & { checks: string[] }
type Answer = Part & { checks: Map<string, string> }
type Status = NonNullable<Listing["recorded"]> | "running" | "queued" | "stopping" | "interrupted" | "finished"

const pending = (status: Status) => status === "running" || status === "queued" || status === "stopping"
const unresolved = (status: Status) =>
  status === "interrupted" || (!pending(status) && status !== "finished" && needsAttention(status))
const usable = (status: string) => status === "pass" || status === "fail" || status === "review"

// Another branch cannot answer for this one. Unknown work matches nothing.
const projectSubject = (scope: WorkScope | undefined, id: string) =>
  scope ? "project/" + scope.project + "@" + scope.ref : "work/" + id

function reportParts(r: Listing, outcomes: Recorded[] | undefined, scopes: Map<string, WorkScope>) {
  const parts = r.targets.map((t, i) => {
    const scope = t.work ? scopes.get(t.work) : undefined
    const subject = t.kind === "project" ? projectSubject(scope, t.work ?? r.id) : t.kind + "/" + t.id
    const part = { subject, trial: !!scope?.trial }
    const verdict = outcomes?.[i]?.verdict
    // A phone journey stops at its first failure, so it counts as one check.
    const rows = outcomes?.[i]?.rows ?? []
    const checks = t.kind === "android" && rows.length ? [{ id: "journey", status: verdict! }] : rows
    const failed = checks.filter((row) => row.status !== "pass")
    return {
      passed: verdict === "pass",
      open: { ...part, checks: (failed.length ? failed : checks).map((row) => row.id) },
      answer: { ...part, checks: new Map(checks.filter((row) => usable(row.status)).map((row) => [row.id, row.status])) },
    }
  })
  return { open: parts.filter((p) => !p.passed).map((p) => p.open), answers: parts.map((p) => p.answer) }
}

// A newer report settles an older one only by repeating every check that
// did not pass. Return how those checks went, not the newer report's verdict,
// which can cover other sites. A private patch trial cannot answer for the
// committed project.
function repeated(newer: Answer[], older: Open[]) {
  const results: string[] = []
  for (const o of older) {
    const n = newer.find((n) => n.subject === o.subject && (o.trial || !n.trial))
    if (!n?.checks.size || !o.checks.every((id) => n.checks.has(id))) return
    results.push(...(o.checks.length ? o.checks.map((id) => n.checks.get(id)!) : n.checks.values()))
  }
  if (!results.length) return
  return results.includes("fail") ? "fail" : results.includes("review") ? "review" : "pass"
}

function progress({ targets }: Listing) {
  if (targets.length > 1)
    return targets.filter((t) => t.phase !== "pending" && t.phase !== "running").length + " of " + targets.length + " done"
  const browser = targets[0]?.browser
  return browser && "Test " + browser.position + " of " + browser.total
}

const tally = (statuses: string[]) => ({
  passed: statuses.filter((s) => s === "pass").length,
  total: statuses.length,
})

function fromReport(r: Listing, outcomes: Recorded[] | undefined, scopes: Map<string, WorkScope>) {
  const known = outcomes?.length === r.targets.length ? outcomes : undefined
  const status: Status = r.recorded ?? r.phase
  const { open, answers } = reportParts(r, known, scopes)
  const item = {
    id: r.id,
    title: r.title,
    started: r.started,
    ended: r.ended,
    status,
    targets: r.targets.map(({ kind, id, title }, i) => ({ kind, id, title, status: known?.[i]!.verdict })),
    checks: known && tally(known.flatMap((t) => t.rows.map((row) => row.status))),
    progress: r.ended ? undefined : progress(r),
  }
  return { item, open, answers: known && r.recorded !== "cancelled" ? answers : undefined }
}

function fromWork(w: Summary, scopes: Map<string, WorkScope>) {
  const status: Status = w.stopped && !w.ended ? "stopping" : w.verdict
  const scope = scopes.get(w.id)
  const checks = scope?.checks ?? []
  const part = { subject: projectSubject(scope, w.id), trial: !!w.patch }
  const item = {
    id: w.id,
    title: w.title,
    started: w.submitted,
    ended: w.ended,
    status,
    project: w.name || w.project,
    commit: w.commit.slice(0, 9),
    trial: !!w.patch,
    checks: w.ended ? { passed: w.passed, total: w.total } : undefined,
    progress: w.verdict === "running" ? w.finished + " of " + w.total + " done" : undefined,
  }
  const finished = w.ended && !w.error && w.finished === w.total && usable(w.verdict)
  // The receipt names failures only. Repeat everything after any other gap.
  const failed = w.failures.length && w.passed + w.failures.length === w.total ? w.failures : checks
  // A complete run with neither a pass nor a failure left that check to review.
  const result = (id: string) => (w.failures.includes(id) ? "fail" : w.passed + w.failures.length === w.total ? "pass" : "review")
  const answer = { ...part, checks: new Map(checks.map((id) => [id, result(id)])) }
  return { item, open: [{ ...part, checks: failed }], answers: finished ? [answer] : undefined }
}

// Active work leads. Everything else follows in the order it finished, so a
// report keeps its place when it ends. These are recorded results. Opening
// a report checks its evidence.
export function activity(limit = activityLimit) {
  const records = latestRecords(limit)
  const linked = records.flatMap((r) => r.targets.flatMap((t) => (t.work ? [t.work] : [])))
  const works = recordedWork(linked, limit)
  const scopes = workScopes([...linked, ...works.map((w) => w.id)])
  const outcomes = recordedOutcomes(records.filter((r) => r.recorded).map((r) => r.id))
  const entries = [
    ...records.map((r) => fromReport(r, outcomes.get(r.id), scopes)),
    ...works.map((w) => fromWork(w, scopes)),
  ]
  const active = (status: Status) => Number(pending(status))
  entries.sort(
    ({ item: a }, { item: b }) =>
      active(b.status) - active(a.status) || (b.ended ?? b.started).localeCompare(a.ended ?? a.started),
  )
  const latest = entries.filter((e) => e.answers).sort((a, b) => b.item.started.localeCompare(a.item.started))
  return entries.slice(0, limit).map(({ item, open }) => {
    const attention = unresolved(item.status)
    let newer: { id: string; status: "pass" | "fail" | "review" } | undefined
    if (attention)
      for (const e of latest) {
        if (e.item.started <= item.started) break
        const status = repeated(e.answers!, open)
        if (status) {
          newer = { id: e.item.id, status }
          break
        }
      }
    return {
      ...item,
      attention: attention && !newer,
      newer,
    }
  })
}
export type Activity = ReturnType<typeof activity>
