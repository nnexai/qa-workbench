import { isDeepStrictEqual as equal } from "node:util"
import { z } from "zod"
import { emulatorOf, readDevice } from "../android/emulator/device.ts"
import { androidList, type AndroidPlan } from "../android/registry.ts"
import { caseHistory, definition } from "../case-history.ts"
import { recordedProof } from "../collection-handoff.ts"
import { caseInventory } from "../local.ts"
import { key, type Listing as Run } from "../model.ts"
import { resolve } from "../plan.ts"
import { recordedHistory } from "../run.ts"
import { portableText } from "../work/export.ts"
import { reopenPhone } from "./phone-diff.ts"
import { deploymentRecords, record, type Listing } from "./records.ts"
import { releaseConfirmed } from "./release-window-types.ts"
import type { Target, Verification } from "./result.ts"
import { summarizeSite } from "./site-summary.ts"

// Every result used in a comparison is reopened. Bound the work instead of
// caching a proof that can be withdrawn or lost between two reads.
const reportLimit = 20
const resultLimit = 400

export const subjectSchema = z.strictObject({ kind: z.enum(["environment", "android"]), id: key })
export type HistorySubject = z.infer<typeof subjectSchema>
type Row = Target["rows"][number]
type Verdict = Verification["verdict"]
// A report can cover several deployments. Only this one may supply results,
// even when another has a test with the same name.
const covers = (subject: HistorySubject) => (t: { kind: string; id: string }) =>
  t.kind === subject.kind && t.id === subject.id

export type Point = {
  report: string
  started: string
  run?: string
  outcome: "pass" | "fail" | "review" | "gap"
  recorded: Row["status"]
  reason?: string
  // False means another test definition or setup produced this result.
  comparable: boolean
}
type Observed = Omit<Point, "comparable"> & { identity?: string; build?: string; listing?: Run }

export type TrendState =
  | "regressed"
  | "failing"
  | "unmatched"
  | "unreliable"
  | "review"
  | "gap"
  | "absent"
  | "recovered"
  | "first"
  | "steady"
  | "retired"
export type Trend = {
  id: string
  title: string
  state: TrendState
  // Results that disagree without an explanation in the evidence.
  mixed: boolean
  changes: number
  compared: number
  // The nearest earlier comparable pass or failure.
  before?: Point
  lastPass?: Point
  failingSince?: Point
  // Whether the latest result still describes the test saved now.
  saved?: "current" | "changed" | "removed"
  points: Point[]
}
export type HistoryReport = {
  id: string
  title: string
  started: string
  phase: Listing["phase"]
  // The verdict of this deployment, never that of the whole suite. Missing
  // while a report is unfinished and when its record cannot be trusted.
  recorded?: Verdict
  issue?: string
  // Every test passed but the deployment did not, such as after a release
  // changed during testing.
  held?: true
  suite?: { targets: number; recorded?: Verdict; others: (HistorySubject & { recorded?: Verdict })[] }
  build?: { version: string; sha256: string; same?: boolean }
  // The report before this one ran on another kind of emulator.
  platform?: true
  tests: number
  // Tests with an earlier comparable result. Zero cannot mean "no change".
  compared: number
  unverified: number
  regressed: string[]
  recovered: string[]
  added: string[]
  omitted: string[]
  changed: string[]
}
type Entry = {
  listing: Listing
  result?: Verification
  // As recorded, and as its evidence supports it now.
  original?: Target
  item?: Target
  issue?: string
  rows: Map<string, Observed>
  titles: Map<string, string>
}

const settled = (p: Observed) => p.outcome === "pass" || p.outcome === "fail"
const lostRun = "The original evidence is missing or changed."
const notRun: Partial<Record<Row["status"], string>> = {
  separate: "A submission needs a separate run.",
  agent: "This test needs a separate model run.",
  unavailable: "The saved test was unavailable.",
  withdrawn: "This expectation was withdrawn.",
  cancelled: "The check stopped before this result.",
}

function webResult(listing: Listing, item: Target, row: Row, result: Verification): Observed {
  const base = { report: listing.id, started: listing.started, run: row.run, recorded: row.status }
  const gap = (reason: string, identity?: string): Observed => ({ ...base, outcome: "gap", reason, identity })
  const unmeasured = row.reason ?? notRun[row.status] ?? "This test returned no conclusive result."
  if (!row.run) return gap(unmeasured)
  const [run] = recordedHistory([row.run])
  if (run?.id !== row.run || run.target !== item.id || !run.ended)
    return gap("The original run was removed or can no longer be read.")
  const identity = definition(run)
  if (run.mark?.correction) return gap("This expectation was withdrawn. Its recorded result does not count.", identity)
  if (row.status !== "pass" && row.status !== "fail" && row.status !== "review") return gap(unmeasured, identity)
  const proof = recordedProof(run)
  if (!proof || !identity || (row.site && !equal(row.site, summarizeSite(proof.result)))) return gap(lostRun, identity)
  const held = row.status === "pass" && run.verdict === "review"
  if (run.verdict !== row.status && !held) return gap("The run no longer matches the result in this report.", identity)
  // Keep the measurements, but never use a pass on an unconfirmed build as a baseline.
  if (row.status === "pass" && !releaseConfirmed(result, item))
    return gap("The deployed release was not confirmed after testing.", identity)
  if (held || proof.needsRecheck || row.status === "review")
    return { ...base, outcome: "review", reason: "Review the outstanding evidence for this test.", identity, listing: run }
  return { ...base, outcome: row.status, identity, listing: run }
}

// Steps are comparable only for the same journey on the same kind of emulator.
// An x86 result is never a baseline for ARM, even with the same APK.
type Phone = NonNullable<Target["android"]>
const emulator = (app: Phone) => readDevice(app.device).emulator
const phoneIdentity = (app?: Phone) => app && app.identity + "/" + emulator(app)

function phoneRow(listing: Listing, item: Target, row: Row, result: Verification): Observed {
  const base = {
    report: listing.id,
    started: listing.started,
    recorded: (row.recorded === "pass" ? "pass" : row.status) as Row["status"],
    identity: phoneIdentity(item.android),
    build: item.android?.sha256,
  }
  if (!item.proof)
    return { ...base, outcome: "gap", reason: "The original screenshots or receipt are missing or changed." }
  if (row.status !== "pass" && row.status !== "fail")
    return { ...base, outcome: "gap", reason: row.reason ?? "The phone returned no observation." }
  if (row.status === "pass" && !releaseConfirmed(result, item))
    return { ...base, outcome: "gap", reason: "The release of the site that the app read was not confirmed after testing." }
  return { ...base, outcome: row.status, reason: row.status === "fail" ? row.reason : undefined }
}

function readReport(listing: Listing, subject: HistorySubject): Entry {
  const entry: Entry = { listing, rows: new Map(), titles: new Map() }
  if (listing.phase !== "finished") return { ...entry, issue: listing.error && portableText(listing.error) }
  try {
    const { result } = record(listing.id)
    const original = result?.items.find(covers(subject))
    if (!result || !original) return { ...entry, issue: "This report has no recorded result." }
    const phone = subject.kind === "android"
    const item = phone ? reopenPhone(result, subject.id).item : original
    for (const row of item.rows) {
      entry.titles.set(row.id, portableText(row.title))
      const value = phone ? phoneRow(listing, item, row, result) : webResult(listing, item, row, result)
      entry.rows.set(row.id, { ...value, reason: value.reason && portableText(value.reason) })
    }
    const issue = original.issues[0] ?? (item.rows.length ? undefined : "No tests were recorded.")
    return { ...entry, result, original, item, issue: issue && portableText(issue) }
  } catch {
    return { ...entry, issue: "This report changed since completion or cannot be read. Its results were not used." }
  }
}

// Points are newest first. The first is the result being judged. Only runs of
// the same definition can establish a change, including across a gap.
function compare(points: Observed[]) {
  const now = points[0]!
  const matching = now.identity ? points.filter((p) => p.identity === now.identity && settled(p)) : []
  const earlier = matching.filter((p) => p !== now)
  const before = earlier[0]
  const changes = matching.filter((p, i) => matching[i + 1] && matching[i + 1]!.outcome !== p.outcome).length
  // A website has no build identity here. One break and fix is a normal
  // release cycle, so require repeated movement. An APK has a digest, so a
  // single disagreement on the same file already rules out a code change.
  const mixed =
    settled(now) &&
    (now.build ? earlier.some((p) => p.build === now.build && p.outcome !== now.outcome) : changes >= 3)
  let state: TrendState
  if (now.outcome === "review" || now.outcome === "gap") state = now.outcome
  else if (mixed && (now.build || now.outcome === "pass")) state = "unreliable"
  else if (now.outcome === "fail") state = !before ? "unmatched" : before.outcome === "pass" ? "regressed" : "failing"
  else state = !before ? "first" : before.outcome === "fail" ? "recovered" : "steady"
  const lastPass = earlier.find((p) => p.outcome === "pass")
  let failingSince: Observed | undefined
  if (now.outcome === "fail") for (const p of matching) if (p.outcome === "fail") failingSince = p; else break
  return { state, mixed, changes, compared: matching.length, before, lastPass, failingSince }
}

function publish(p: Observed, identity: string | undefined): Point {
  const { report, started, run, outcome, recorded, reason } = p
  return { report, started, run, outcome, recorded, reason, comparable: !!identity && p.identity === identity }
}

type SavedState = (id: string, points: Observed[]) => Trend["saved"]
type SavedTests = { names: string[]; state: SavedState }
// The saved tests can move on without a new report. Never offer an old pass
// as evidence for the definition that would run today.
function savedTests(environment: string): SavedTests {
  const tests = caseInventory().available.filter((t) => t.request.target === environment)
  const state: SavedState = (id, points) => {
    const test = tests.find((t) => t.name === id)
    if (!test) return "removed"
    const last = points.find((p) => p.listing)?.listing
    if (!last) return
    const [row] = caseHistory([last], [test]).selection({ tests: [id], runs: [last.id] }).tests
    return row?.latest ? "current" : "changed"
  }
  return { names: tests.map((t) => t.name).sort(), state }
}

function trend(id: string, title: string, points: Observed[], latest: string, saved: SavedState): Trend {
  const present = points[0]!.report === latest
  const definitionState = saved(id, points)
  const { state, before, lastPass, failingSince, ...counts } = compare(points)
  const last = points.find(settled)
  // For a gap, name the last measured result without comparing it to anything.
  const identity = points[0]!.identity ?? last?.identity
  const show = (p?: Observed) => p && publish(p, identity)
  return {
    id,
    title,
    ...counts,
    state: present ? state : definitionState === "removed" && last?.outcome !== "fail" ? "retired" : "absent",
    before: show(present && points[0]!.identity ? before : last),
    lastPass: show(lastPass),
    failingSince: show(failingSince),
    saved: definitionState,
    points: points.map((p) => publish(p, identity)),
  }
}

const held = ({ original }: Entry) =>
  !!original?.rows.length && original.verdict !== "pass" && original.rows.every((r) => r.status === "pass")

function suiteOf({ listing, result }: Entry, subject: HistorySubject): HistoryReport["suite"] {
  const { targets } = listing
  if (targets.length < 2) return
  const others = targets.flatMap(({ kind, id }) => {
    const other = subjectSchema.safeParse({ kind, id }).data
    if (!other || covers(subject)(other)) return []
    return [{ ...other, recorded: result?.items.find(covers(other))?.verdict }]
  })
  return { targets: targets.length, recorded: result?.verdict, others }
}

function summarize(entries: Entry[], index: number, series: Map<string, Observed[]>, subject: HistorySubject): HistoryReport {
  const { listing, original, item, rows, issue } = entries[index]!
  const report: HistoryReport = {
    id: listing.id,
    title: portableText(listing.title),
    started: listing.started,
    phase: listing.phase,
    recorded: original?.verdict,
    issue,
    held: held(entries[index]!) || undefined,
    suite: suiteOf(entries[index]!, subject),
    tests: rows.size,
    compared: 0,
    unverified: [...rows.values()].filter((p) => p.outcome === "gap" && ["pass", "fail"].includes(p.recorded)).length,
    regressed: [],
    recovered: [],
    added: [],
    omitted: [],
    changed: [],
  }
  const previous = entries.slice(index + 1).find((e) => e.rows.size)
  if (item?.android) {
    const { version, sha256 } = item.android
    const prior = previous?.item?.android
    report.build = { version, sha256, same: prior && prior.sha256 === sha256 }
    if (prior && emulator(prior) !== emulator(item.android)) report.platform = true
  }
  for (const id of rows.keys()) {
    const points = series.get(id)!
    const { state, before } = compare(points.slice(points.indexOf(rows.get(id)!)))
    if (before && settled(rows.get(id)!)) report.compared++
    if (state === "regressed" || state === "recovered") report[state].push(id)
  }
  const journey = phoneIdentity(previous?.item?.android)
  if (journey && item?.android && journey !== phoneIdentity(item.android)) report.changed = [...rows.keys()]
  else if (previous && rows.size) {
    report.added = [...rows.keys()].filter((id) => !previous.rows.has(id))
    report.omitted = [...previous.rows.keys()].filter((id) => !rows.has(id))
    report.changed = [...rows].flatMap(([id, p]) => {
      const earlier = previous.rows.get(id)?.identity
      return p.identity && earlier && p.identity !== earlier ? [id] : []
    })
  }
  return report
}

export type Answer = "regressed" | "failing" | "unreliable" | "partial" | "clear" | "unknown"
const states: TrendState[] = [
  "regressed",
  "failing",
  "unmatched",
  "unreliable",
  "review",
  "gap",
  "absent",
  "recovered",
  "first",
  "steady",
  "retired",
]
function answer(count: Record<TrendState, number>, unfinished: boolean): Answer {
  if (count.regressed) return "regressed"
  if (count.failing || count.unmatched) return "failing"
  if (count.unreliable) return "unreliable"
  if (!count.recovered && !count.steady) return "unknown"
  return unfinished || count.review || count.gap || count.absent ? "partial" : "clear"
}

function webReady(id: string) {
  try {
    const { env } = resolve(id)
    return !env.localOnly && !env.builtin
  } catch {
    return false
  }
}

function recordedResult({ id, phase }: Listing) {
  if (phase !== "finished") return
  try {
    return record(id).result
  } catch {
    return
  }
}

const urgency: (Verdict | undefined)[] = ["fail", "inconclusive", "cancelled", "review", "pass"]
// Newest first. Targets of one suite finish together, so those that did not
// pass come first. The first entry is where the page opens.
export function historySubjects() {
  const seen = new Map<string, HistorySubject & Pick<Listing, "title" | "started" | "phase" | "recorded">>()
  for (const listing of deploymentRecords()) {
    const fresh: HistorySubject[] = []
    for (const { kind, id, title } of listing.targets) {
      if (kind !== "environment" && kind !== "android") continue
      const known = seen.get(kind + "/" + id)
      // A blocked journey is recorded under its ID. Use its last known title.
      if (known && kind === "android" && known.title === id) known.title = portableText(title)
      if (!known) fresh.push({ kind, id })
    }
    if (!fresh.length) continue
    const result = recordedResult(listing)
    fresh
      .map((s) => ({
        ...s,
        title: portableText(listing.targets.find(covers(s))!.title),
        started: listing.started,
        phase: listing.phase,
        recorded: result?.items.find(covers(s))?.verdict,
      }))
      .sort((a, b) => urgency.indexOf(a.recorded) - urgency.indexOf(b.recorded))
      .forEach((s) => seen.set(s.kind + "/" + s.id, s))
  }
  return { format: "qa.deployment.subjects/v1" as const, subjects: [...seen.values()] }
}
export type HistorySubjects = ReturnType<typeof historySubjects>

export function releaseHistory(input: HistorySubject) {
  const subject = subjectSchema.parse(input)
  const phone = subject.kind === "android"
  const listed = deploymentRecords(subject, reportLimit + 1)
  const entries: Entry[] = []
  let results = 0
  for (const listing of listed.slice(0, reportLimit)) {
    // The newest two finished reports are always read, whatever their size.
    if (results > resultLimit && entries.filter((e) => e.rows.size).length > 1) break
    const entry = readReport(listing, subject)
    results += entry.rows.size
    entries.push(entry)
  }
  const latest = entries.find((e) => e.listing.phase === "finished")
  const newer = latest ? entries.slice(0, entries.indexOf(latest)) : entries
  // Android rows are positions in one journey. A changed journey gives the
  // same position another meaning, so keep only the latest measured one. The
  // same applies to a journey that moved to another kind of emulator.
  const journey = phone ? phoneIdentity(entries.find((e) => e.item?.android)?.item?.android) : undefined
  const series = new Map<string, Observed[]>()
  const all = new Map<string, Observed[]>()
  for (const entry of entries)
    for (const [id, point] of entry.rows) {
      all.set(id, [...(all.get(id) ?? []), point])
      if (!phone || point.identity === journey) series.set(id, [...(series.get(id) ?? []), point])
    }
  const title = (id: string) => entries.find((e) => e.rows.has(id) && (!phone || phoneIdentity(e.item?.android) === journey))!.titles.get(id)!
  const saved: SavedTests = phone ? { names: [], state: () => undefined } : savedTests(subject.id)
  const tests = latest
    ? [...series]
        .map(([id, points]) => trend(id, title(id), points, latest.listing.id, saved.state))
        .sort((a, b) => states.indexOf(a.state) - states.indexOf(b.state) || (phone ? a.id.localeCompare(b.id) : 0))
    : []
  const count = Object.fromEntries(
    states.map((state) => [state, tests.filter((t) => t.state === state).length]),
  ) as Record<TrendState, number>
  const attempt = newer[0]?.listing
  // A blocked journey is recorded under its ID. Use its last known title.
  const titles = listed.map((r) => r.targets.find(covers(subject))!.title)
  const label = (phone && titles.find((t) => t !== subject.id)) || titles[0] || subject.id
  const registered: AndroidPlan | undefined = phone ? androidList().journeys.find((j) => j.name === subject.id) : undefined
  const tested = latest?.item?.android
  const moved = !!registered && !!tested && emulatorOf(registered) !== emulator(tested)
  const untested =
    registered && tested && (registered.sha256 !== tested.sha256 || registered.identity !== tested.identity || moved)
      ? {
          version: registered.version, sha256: registered.sha256, journey: registered.identity !== tested.identity,
          // The next run would use another kind of emulator than the latest result.
          ...(moved && { platform: true as const }),
        }
      : undefined
  // Work that changed after the latest report has no result yet. An older
  // pass can still be shown, but it cannot settle the answer on its own.
  const unchecked = latest ? saved.names.filter((id) => !series.has(id)) : []
  const edited = tests.filter((t) => t.saved === "changed").map((t) => t.id)
  const skipped: Row["status"][] = ["separate", "agent"]
  return {
    format: "qa.deployment.history/v1" as const,
    subject: { ...subject, title: portableText(label) },
    // Whether a preview can be opened now. Nothing here starts a check.
    configured: phone ? !!registered : webReady(subject.id),
    answer: answer(count, !!attempt || !!untested || (!!latest && held(latest)) || unchecked.length + edited.length > 0),
    count,
    latest: latest?.listing.id,
    attempt: attempt && {
      id: attempt.id,
      started: attempt.started,
      phase: attempt.phase,
      // Progress of this deployment. It is never a result.
      target: attempt.targets.find(covers(subject))!.phase,
      suite: attempt.targets.length > 1 || undefined,
      error: attempt.error && portableText(attempt.error),
    },
    untested,
    unchecked,
    edited,
    available: saved.names.length,
    affected: tests
      .filter(
        (t) =>
          !phone &&
          t.saved !== "removed" &&
          !skipped.includes(t.points[0]!.recorded) &&
          (t.saved === "changed" || !["recovered", "first", "steady", "retired"].includes(t.state)),
      )
      .map((t) => t.id)
      .concat(unchecked),
    tests,
    reports: entries.map((_, i) => summarize(entries, i, all, subject)),
    older: listed.length > entries.length,
  }
}
export type ReleaseHistory = ReturnType<typeof releaseHistory>
