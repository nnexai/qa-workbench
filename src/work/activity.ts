import { needsAttention } from "../history-view.ts"
import { getMarker } from "../marker.ts"
import { firstTested, latestRecords, recordedOutcomes, seriesOf, type Listing, type Recorded, type SeriesPlace } from "../verify/records.ts"
import { recordedWork, workScopes, type WorkScope } from "./store.ts"
import type { Summary } from "./types.ts"

export const activityLimit = 300
// Read only when someone asks for older reports.
export const olderLimit = 2000

// One target of a report. Open checks still need an answer, each with the
// definition that was planned. Without a list, nothing was measured and any
// result for the target will do. Answers are the checks that returned a usable
// result. Older reports have no definitions, so only their names can match.
type Part = { subject: string; trial: boolean; build?: string; emulator?: string }
type Check = { definition?: string; run?: string }
type Open = Part & { checks?: Map<string, Check> }
type Answer = Part & { checks: Map<string, Check & { status: string }> }
type Status = NonNullable<Listing["recorded"]> | "running" | "queued" | "stopping" | "interrupted" | "finished"

const pending = (status: Status) => status === "running" || status === "queued" || status === "stopping"
const unresolved = (status: Status) =>
  status === "interrupted" || (!pending(status) && status !== "finished" && needsAttention(status))
const usable = (status: string) => status === "pass" || status === "fail" || status === "review"

// Another branch cannot answer for this one. Unknown work matches nothing.
const projectSubject = (scope: WorkScope | undefined, id: string) =>
  scope ? "project/" + scope.project + "@" + scope.ref : "work/" + id

function reportParts(r: Listing, { items, planned, builds }: Recorded, scopes: Map<string, WorkScope>) {
  const parts = r.targets.map((t, i) => {
    const scope = t.work ? scopes.get(t.work) : undefined
    const subject = t.kind === "project" ? projectSubject(scope, t.work ?? r.id) : t.kind + "/" + t.id
    const item = items?.[i]
    const part = { subject, trial: !!scope?.trial, build: item?.build ?? builds?.[i], emulator: item?.emulator }
    // A phone journey stops at its first failure, so it counts as one check.
    const checks =
      t.kind === "android"
        ? [{
            id: "journey",
            answer: item?.rows.some((row) => row.answer === "fail") ? "fail" : (item?.verdict ?? "inconclusive"),
            definition: item?.journey ?? planned?.[i]?.[0]?.definition,
          }]
        : (item?.rows ?? [])
    const failed = checks.filter((row) => row.answer !== "pass")
    // Someone who stops a report gives up the rest of it, but not a failure.
    const open: ({ id: string } & Check)[] | undefined =
      r.recorded === "cancelled" ? checks.filter((row) => row.answer === "fail")
        : failed.length ? failed
        : checks.length ? checks.map(({ id, definition }) => ({ id, definition }))
        : planned?.[i]
    return {
      settled: item?.verdict === "pass" || (r.recorded === "cancelled" && !open?.length),
      open: { ...part, checks: open?.length ? new Map(open.map((row) => [row.id, row])) : undefined },
      answer: {
        ...part,
        checks: new Map(checks.filter((row) => usable(row.answer)).map((row) => [row.id, { ...row, status: row.answer }])),
      },
    }
  })
  return {
    open: parts.filter((p) => !p.settled).map((p) => p.open),
    answers: parts.map((p) => p.answer),
  }
}

// A build is as new as the first report that tested it, even one that was
// stopped, returned no answer or is too old to be listed here. Its label or
// digest has no order of its own.
// An older build, or an unnamed one, says nothing about a failure on this one.
type Builds = ReturnType<typeof firstTested>
function follows(newer: string | undefined, older: string | undefined, since: string, builds: Builds) {
  if (!older || newer === older) return true
  return !!newer && (builds.get(newer) ?? "") > (builds.get(older) ?? since)
}

// A reviewer can withdraw a wrong expectation after the report ended. Look up
// only the runs that matter here, once each. The result itself is not opened.
function corrections() {
  const known = new Map<string, "none" | "withdrawn" | "unknown">()
  return (run: string | undefined) => {
    if (!run) return "none"
    let state = known.get(run)
    if (!state) {
      try {
        state = getMarker(run)?.correction ? "withdrawn" : "none"
      } catch {
        state = "unknown"
      }
      known.set(run, state)
    }
    return state
  }
}
type Correction = ReturnType<typeof corrections>

// A pass on ARM says nothing about a failure on x86, or the other way around.
// A phone that never started has no emulator, so any later result will do.
const sameEmulator = (a: Part, b: Part) => !a.emulator || !b.emulator || a.emulator === b.emulator

const statuses = ["fail", "review", "pass"] as const
const worst = (found: string[]) => statuses.find((s) => found.includes(s))!

// Newer reports settle an older one only by repeating every check that did not
// pass, as it was defined then. Several partial reruns can do that together.
// Each check counts with its latest result, not with the verdict of a report
// that can cover other sites. A private patch trial cannot answer for the
// committed project. Reports are given newest first.
function repeated(open: Open[], since: string, newer: { id: string; answers: Answer[] }[], builds: Builds, correction: Correction) {
  const parts = open.map((o) => ({
    ...o,
    waiting: (o.checks ? [...o.checks] : [[undefined, undefined] as const]).map(([id, check]) => ({
      id, definition: check?.definition, changed: undefined as string | undefined,
    })),
  }))
  const found: { id: string; status: (typeof statuses)[number] }[] = []
  for (const { id, answers } of newer) {
    if (parts.every((o) => !o.waiting.length)) break
    for (const o of parts) {
      if (!o.waiting.length) continue
      const n = answers.find((n) => n.subject === o.subject && (o.trial || !n.trial))
      if (!n?.checks.size || !sameEmulator(n, o) || !follows(n.build, o.build, since, builds)) continue
      o.waiting = o.waiting.filter((check) => {
        const rows = (check.id === undefined ? [...n.checks.values()] : [n.checks.get(check.id)])
          .filter((row) => row !== undefined)
          .filter((row) => correction(row.run) === "none")
        if (!rows.length) return true
        if (check.definition && rows.some((row) => row.definition && row.definition !== check.definition)) {
          check.changed ??= id
          return true
        }
        found.push({ id, status: worst(rows.map((row) => row.status)) })
        return false
      })
    }
  }
  const waiting = parts.flatMap((o) => o.waiting)
  // The latest report that ran one of these checks after it was edited.
  if (waiting.length) return { changed: newer.find(({ id }) => waiting.some((c) => c.changed === id))?.id }
  const status = worst(found.map((f) => f.status))
  return { newer: found.find((f) => f.status === status) }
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

// Reports from before the app was recorded at the start name it only in a
// result. The digest of the steps covers the package, so the same digest in
// another result means the same app. The journey name never does.
function appsBySteps(outcomes: Iterable<Recorded>) {
  const apps = new Map<string, string>()
  for (const { items = [] } of outcomes)
    for (const { journey, package: app } of items) if (journey && app) apps.set(journey, app)
  return apps
}

type Known = { scopes: Map<string, WorkScope>; apps: Map<string, string>; series?: SeriesPlace }
function fromReport(r: Listing, recorded: Recorded = { intact: false }, { scopes, apps, series }: Known) {
  const { items, intact, identities } = recorded
  const status: Status = r.recorded ?? r.phase
  const { open, answers } = reportParts(r, recorded, scopes)
  const item = {
    id: r.id,
    title: r.title,
    started: r.started,
    ended: r.ended,
    status,
    repeatable: r.repeatable,
    targets: r.targets.map(({ kind, id, title, package: app }, i) => ({
      kind, id, title,
      status: items?.[i]!.verdict,
      ...(items?.[i]?.release && { release: items[i].release }),
      ...(items?.[i]?.apk && { apk: items[i].apk }),
      package: kind === "android" ? items?.[i]!.package ?? app ?? apps.get(identities?.[i] ?? "") : undefined,
    })),
    checks: items && tally(items.flatMap((t) => t.rows.map((row) => row.status))),
    progress: r.ended ? undefined : progress(r),
    series,
  }
  // Deployments can overlap, and an earlier start does not date a check. Wait
  // for the end of a report. Projects run in the order they were submitted, and
  // an interrupted report can be closed long after it stopped.
  const deployed = r.recorded && r.ended && r.targets.some((t) => t.kind !== "project")
  return {
    item,
    // It ended, but its record changed or cannot be read. Opening it says why.
    unreadable: r.phase === "finished" && !items,
    // A stopped report asks for nothing except an answer to what it saw fail.
    failed: status === "cancelled" && open.length > 0,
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
  const answer: Answer = { ...part, checks: new Map(checks.map((id) => [id, { status: result(id) }])) }
  const open: Open = { ...part, checks: new Map(failed.map((id) => [id, {}])) }
  return { item, unreadable: false, failed: false, after: w.submitted, open: [open], answers: finished ? [answer] : undefined }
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
  const series = seriesOf(records.map((r) => r.id))
  const apps = appsBySteps(outcomes.values())
  const entries = [
    ...records.map((r) => fromReport(r, outcomes.get(r.id), { scopes, apps, series: series.get(r.id) })),
    ...works.map((w) => fromWork(w, scopes)),
  ]
  const active = (status: Status) => Number(pending(status))
  entries.sort(
    ({ item: a }, { item: b }) =>
      active(b.status) - active(a.status) || (b.ended ?? b.started).localeCompare(a.ended ?? a.started),
  )
  const latest = entries
    .flatMap(({ item: { id, started }, answers }) => (answers ? [{ id, started, answers }] : []))
    .sort((a, b) => b.started.localeCompare(a.started))
  const builds = firstTested()
  const correction = corrections()
  return entries.slice(0, limit).map(({ item, unreadable, failed, open, after }) => {
    const unanswered = unreadable || failed || unresolved(item.status)
    // Drop the checks a reviewer withdrew. Nothing else can excuse a report.
    const left = !unanswered ? [] : open.flatMap((o) => {
      if (!o.checks) return [o]
      const checks = new Map([...o.checks].filter(([, { run }]) => correction(run) !== "withdrawn"))
      return checks.size ? [{ ...o, checks }] : []
    })
    const withdrawn = open.length > 0 && !left.length
    const end = latest.findIndex((e) => e.started <= after)
    const { newer, changed } = left.length
      ? repeated(left, item.started, end < 0 ? latest : latest.slice(0, end), builds, correction)
      : {}
    return {
      ...item,
      attention: unanswered && !newer && !withdrawn,
      ...(withdrawn && { withdrawn: true as const }),
      newer,
      changed,
      unreadable: unreadable || undefined,
    }
  })
}
export type Activity = ReturnType<typeof activity>
