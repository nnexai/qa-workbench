import { needsAttention } from "./history-view.ts"
import type { Listing } from "./model.ts"
import { requirementTitle } from "./overview.ts"
import type { RunReport } from "./verify/records.ts"
import type { Activity } from "./work/activity.ts"

export type Report = Activity[number]
type Newer = { id: string; status: "pass" | "fail" | "review" }
type Shared = {
  id: string
  title: string
  started: string
  ended?: string
  status: Report["status"]
  attention: boolean
  newer?: Newer
}
// A report holds its own runs. A run stands alone unless a report made it.
export type ReportEntry = Shared & { report: Report; runs: Listing[] }
export type RunEntry = Shared & { run: Listing; parent?: RunReport }
export type Entry = ReportEntry | RunEntry

export const isActive = (status: Report["status"]) =>
  status === "running" || status === "queued" || status === "stopping"

// An interruption is only noticed later. Place it when the work began.
export const resultTime = (e: Pick<Shared, "started" | "ended" | "status">) =>
  (e.status !== "interrupted" && e.ended) || e.started

const usable = (r: Listing) =>
  !!r.ended && !r.mark?.correction && (r.verdict === "pass" || r.verdict === "fail" || r.verdict === "review")

// A newer run answers for an older one only when it is the same saved test with
// the same definition or a repeat of that run, with at least the same widths and
// checks. The same name and wording are not enough. A saved test can be edited,
// and two tests can describe one goal and check different things.
export function newerRuns(runs: Listing[]) {
  const byId = new Map(runs.map((r) => [r.id, r]))
  const found = new Map<string, Newer>()
  const saved = new Map<string, Listing[]>()
  const settles = (newer: Listing, older: Listing) =>
    newer.started > older.started &&
    !!older.definition && older.definition === newer.definition &&
    newer.target === older.target &&
    newer.goal === older.goal &&
    newer.effect === older.effect &&
    newer.coverage.required >= older.coverage.required &&
    older.widths.every((w) => newer.widths.includes(w))
  const settle = (newer: Listing, older: Listing) => {
    if (!found.has(older.id) && settles(newer, older))
      found.set(older.id, { id: newer.id, status: newer.verdict as Newer["status"] })
  }
  const latest = runs.filter(usable).sort((a, b) => b.started.localeCompare(a.started))
  for (const run of latest) {
    const seen = new Set([run.id])
    for (let r = byId.get(run.previous ?? ""); r && !seen.has(r.id); r = byId.get(r.previous ?? "")) {
      seen.add(r.id)
      settle(run, r)
    }
    if (run.saved) {
      const same = saved.get(run.saved)
      if (same) same.push(run)
      else saved.set(run.saved, [run])
    }
  }
  for (const older of runs) {
    if (!older.saved || !needsAttention(older.verdict)) continue
    const newer = saved.get(older.saved)?.find((r) => settles(r, older))
    const known = found.get(older.id)
    if (newer && (!known || byId.get(known.id)!.started < newer.started))
      found.set(older.id, { id: newer.id, status: newer.verdict as Newer["status"] })
  }
  return found
}

export const runTitle = (r: Listing) => r.mark?.title || requirementTitle(r.goal)

// One list of everything. Runs made by a listed report appear inside it. Runs
// from a report outside this list keep a row that names their report.
export function mergeResults(reports: Report[], runs: Listing[], links: RunReport[] = []) {
  const byId = new Map(runs.map((r) => [r.id, r]))
  const listed = new Set(reports.map((r) => r.id))
  const parents = new Map<string, RunReport>()
  const children = new Map<string, Listing[]>()
  for (const link of links) {
    const ids = link.targets.flatMap((t) => t.runs)
    for (const id of ids) parents.set(id, link)
    // Problems first, like the report itself. Otherwise keep the test order.
    if (listed.has(link.id))
      children.set(
        link.id,
        ids.flatMap((id) => byId.get(id) ?? []).sort((a, b) => Number(a.verdict === "pass") - Number(b.verdict === "pass")),
      )
  }
  const newer = newerRuns(runs)
  const fromRun = (run: Listing): RunEntry => {
    const open = needsAttention(run.verdict) && !run.mark?.correction
    const later = open ? newer.get(run.id) : undefined
    return {
      id: run.id,
      title: runTitle(run),
      started: run.started,
      ended: run.ended,
      status: run.verdict,
      attention: open && !later,
      newer: later,
      run,
      parent: parents.get(run.id),
    }
  }
  const entries: Entry[] = [
    ...reports.map((report): ReportEntry => ({
      id: report.id,
      title: report.title,
      started: report.started,
      ended: report.ended,
      status: report.unreadable ? "inconclusive" : report.status,
      attention: report.attention,
      newer: report.newer,
      report,
      runs: children.get(report.id) ?? [],
    })),
    ...runs.filter((r) => !listed.has(parents.get(r.id)?.id ?? "")).map(fromRun),
  ]
  const active = ({ status }: Entry) => Number(isActive(status))
  entries.sort(
    (a, b) => active(b) - active(a) || resultTime(b).localeCompare(resultTime(a)),
  )
  return { entries, pinned: runs.filter((r) => r.mark?.pinned).map(fromRun) }
}

// Keep reports loaded on request below the ones every refresh reads again.
export function withOlder(recent: Report[], older: Report[]) {
  const listed = new Set(recent.map((r) => r.id))
  const settled = recent.filter((r) => !isActive(r.status))
  // Anything newer than this and missing from the refresh was removed.
  const end = settled.reduce((first, r) => ((r.ended ?? r.started) < first ? (r.ended ?? r.started) : first), "9")
  return [...recent, ...older.filter((r) => !listed.has(r.id) && (r.ended ?? r.started) <= end)]
}
