import { needsAttention } from "../history-view.ts"
import { latestRecords, recordedOutcomes, type Listing, type Recorded } from "../verify/records.ts"
import { recordedWork, workScopes, type WorkScope } from "./store.ts"
import type { Summary } from "./types.ts"

export const activityLimit = 300
// Read only when someone asks for older reports.
export const olderLimit = 2000

// One target of a report. Open checks still need an answer, each with the
// definition that was planned. Without a list, nothing was measured and any
// result for the target will do. Answers are the checks that returned a usable
// result. Older reports have no definitions, so only their names can match.
type Part = { subject: string; trial: boolean }
type Open = Part & { checks?: Map<string, string | undefined> }
type Answer = Part & { checks: Map<string, { status: string; definition?: string }> }
type Status = NonNullable<Listing["recorded"]> | "running" | "queued" | "stopping" | "interrupted" | "finished"

const pending = (status: Status) => status === "running" || status === "queued" || status === "stopping"
const unresolved = (status: Status) =>
  status === "interrupted" || (!pending(status) && status !== "finished" && needsAttention(status))
const usable = (status: string) => status === "pass" || status === "fail" || status === "review"

// Another branch cannot answer for this one. Unknown work matches nothing.
const projectSubject = (scope: WorkScope | undefined, id: string) =>
  scope ? "project/" + scope.project + "@" + scope.ref : "work/" + id

function reportParts(r: Listing, { items, planned }: Recorded, scopes: Map<string, WorkScope>) {
  const parts = r.targets.map((t, i) => {
    const scope = t.work ? scopes.get(t.work) : undefined
    const subject = t.kind === "project" ? projectSubject(scope, t.work ?? r.id) : t.kind + "/" + t.id
    const part = { subject, trial: !!scope?.trial }
    const item = items?.[i]
    // A phone journey stops at its first failure, so it counts as one check.
    const checks =
      t.kind === "android"
        ? [{ id: "journey", answer: item?.verdict ?? "inconclusive", definition: item?.journey ?? planned?.[i]?.[0]?.definition }]
        : (item?.rows ?? [])
    const failed = checks.filter((row) => row.answer !== "pass")
    const open = failed.length ? failed : checks.length ? checks : planned?.[i]
    return {
      passed: item?.verdict === "pass",
      open: { ...part, checks: open?.length ? new Map(open.map((row) => [row.id, row.definition])) : undefined },
      answer: {
        ...part,
        checks: new Map(
          checks.filter((row) => usable(row.answer)).map((row) => [row.id, { status: row.answer, definition: row.definition }]),
        ),
      },
    }
  })
  return { open: parts.filter((p) => !p.passed).map((p) => p.open), answers: parts.map((p) => p.answer) }
}

// A newer report settles an older one only by repeating every check that
// did not pass, as it was defined then. Return how those checks went, not the
// newer report's verdict, which can cover other sites. A private patch trial
// cannot answer for the committed project.
function repeated(newer: Answer[], older: Open[]) {
  const results: string[] = []
  let changed = false
  for (const o of older) {
    const n = newer.find((n) => n.subject === o.subject && (o.trial || !n.trial))
    if (!n?.checks.size) return
    for (const [id, definition] of o.checks ?? [...n.checks.keys()].map((id) => [id, undefined] as const)) {
      const found = n.checks.get(id)
      if (!found) return
      if (definition && found.definition && found.definition !== definition) changed = true
      results.push(found.status)
    }
  }
  if (!results.length) return
  if (changed) return "changed"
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

function fromReport(r: Listing, recorded: Recorded = { intact: false }, scopes: Map<string, WorkScope>) {
  const { items, intact } = recorded
  const status: Status = r.recorded ?? r.phase
  const { open, answers } = reportParts(r, recorded, scopes)
  const item = {
    id: r.id,
    title: r.title,
    started: r.started,
    ended: r.ended,
    status,
    repeatable: r.repeatable,
    targets: r.targets.map(({ kind, id, title }, i) => ({ kind, id, title, status: items?.[i]!.verdict })),
    checks: items && tally(items.flatMap((t) => t.rows.map((row) => row.status))),
    progress: r.ended ? undefined : progress(r),
  }
  // Deployments can overlap, and an earlier start does not date a check. Wait
  // for the end of a report. Projects run in the order they were submitted, and
  // an interrupted report can be closed long after it stopped.
  const deployed = r.recorded && r.ended && r.targets.some((t) => t.kind !== "project")
  return {
    item,
    // It ended, but its record changed or cannot be read. Opening it says why.
    unreadable: r.phase === "finished" && !items,
    after: deployed ? r.ended! : r.started,
    open: intact ? open : [],
    answers: intact && items && r.recorded !== "cancelled" ? answers : undefined,
  }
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
  const answer = { ...part, checks: new Map(checks.map((id) => [id, { status: result(id) }])) }
  const open = { ...part, checks: new Map(failed.map((id) => [id, undefined])) }
  return { item, unreadable: false, after: w.submitted, open: [open], answers: finished ? [answer] : undefined }
}

// Active work leads. Everything else follows in the order it finished, so a
// report keeps its place when it ends. These are recorded results from records
// that still match their digest. Opening a report checks its evidence.
export function activity(limit = activityLimit) {
  const records = latestRecords(limit)
  const linked = records.flatMap((r) => r.targets.flatMap((t) => (t.work ? [t.work] : [])))
  const works = recordedWork(linked, limit)
  const scopes = workScopes([...linked, ...works.map((w) => w.id)])
  const outcomes = recordedOutcomes(records.filter((r) => r.ended).map((r) => r.id))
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
  return entries.slice(0, limit).map(({ item, unreadable, open, after }) => {
    const attention = unreadable || unresolved(item.status)
    let newer: { id: string; status: "pass" | "fail" | "review" } | undefined
    // The latest report that ran these checks after one of them was edited.
    let changed: string | undefined
    if (attention)
      for (const e of latest) {
        if (e.item.started <= after) break
        const status = repeated(e.answers!, open)
        if (status === "changed") changed ??= e.item.id
        else if (status) {
          newer = { id: e.item.id, status }
          break
        }
      }
    return {
      ...item,
      attention: attention && !newer,
      newer,
      changed: newer ? undefined : changed,
      unreadable: unreadable || undefined,
    }
  })
}
export type Activity = ReturnType<typeof activity>
