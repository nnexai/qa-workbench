import type { Handoff } from "../handoff.ts"
import { explain, InputError } from "../model.ts"
import { rank } from "../results.ts"
import { open } from "../verify/jobs.ts"
import { latestRecords } from "../verify/records.ts"
import { overall, type Target } from "../verify/result.ts"
import type { Verified } from "../verify/run.ts"
import { portableText } from "../work/export.ts"
import { headline, limits, seriesAdvice, testAdvice } from "./advice.ts"
import { planSeries, reportScope } from "./scope.ts"
import type { Attempt, Series } from "./series.ts"
import type {
  CheckReadings,
  Finding,
  Measurement,
  Outside,
  Reading,
  Stability,
  Status,
  TestAgreement,
  TestResult,
  Verdict,
} from "./types.ts"

const checkLimit = 8
const outsideLimit = 10
const historyLimit = 500
const view = (id: string) => "#runs/report/" + id
function text(value: string, limit = 240) {
  const line = portableText(value).replace(/[\s\p{Cc}]+/gu, " ").trim()
  return line.length > limit ? line.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "") + "…" : line
}

type Loaded = { measurement: Measurement; item?: Target; proofs: Map<string, Handoff> }

// Always read the saved report again. A result that was fine when it finished
// can lose its proof or its expectation before the last measurement ends.
async function load(number: number, attempt: Attempt): Promise<Loaded> {
  const { id, reason, stopped } = attempt
  const measurement: Measurement = {
    number,
    state: "not-run",
    verdict: stopped ? "cancelled" : "inconclusive",
    issues: reason ? [reason] : [],
  }
  const proofs = new Map<string, Handoff>()
  if (!id) return { measurement, proofs }
  Object.assign(measurement, { id, view: view(id) })
  try {
    const { verified, progress } = await open(id)
    measurement.started = progress.started
    measurement.ended = progress.ended
    if (!verified) {
      measurement.state = progress.ended ? "interrupted" : "running"
      const issue = progress.error ?? "This verification has not finished."
      if (issue !== reason) measurement.issues.push(issue)
      return { measurement, proofs }
    }
    const { result } = verified
    const item = result.items[0]!
    measurement.state = "finished"
    measurement.verdict = result.verdict
    if (progress.recorded !== result.verdict) measurement.recorded = progress.recorded
    measurement.issues.push(...item.issues)
    if (item.release) measurement.release = { before: item.release.before, after: item.release.after }
    for (const [run, proof] of handoffs(verified)) proofs.set(run, proof)
    return { measurement, item, proofs }
  } catch (e) {
    measurement.state = "unavailable"
    const issue = explain(e)
    if (issue !== reason) measurement.issues.push(issue)
    return { measurement, proofs }
  }
}

function handoffs({ proofs }: Verified): [string, Handoff][] {
  return proofs.flatMap((p) =>
    "saved" in p ? p.saved.results.map(({ result }): [string, Handoff] => [result.run.id, result]) : [],
  )
}

// A pass counts only with intact proof and, if a release was requested, a
// matching reading on both sides. A failure is never discounted this way.
function testResult(name: string, { measurement, item }: Loaded): TestResult {
  const row = item?.rows.find((r) => r.id === name)
  const number = measurement.number
  if (!item || !row || (!row.run && row.status !== "cancelled"))
    return {
      measurement: number,
      status: "missing",
      reason: row?.reason ?? measurement.issues[0] ?? "This test has no result.",
    }
  const result: TestResult = {
    measurement: number,
    status: ["pass", "fail", "review", "cancelled"].includes(row.status) ? (row.status as Status) : "inconclusive",
    run: row.run,
    recorded: row.recorded,
    reason: row.reason,
  }
  if (result.status !== "pass") return result
  const release = item.release
  if (!item.proof || (release && (release.before.status !== "match" || release.after?.status !== "match")))
    return {
      ...result,
      status: "inconclusive",
      recorded: "pass",
      reason: item.proof ? "The expected release was not confirmed." : "The original proof is unavailable.",
    }
  return row.reason ? { ...result, status: "review" } : result
}

type Observed = Omit<Reading, "measurement"> & { title: string; width?: number; kind: "browser" | "http" }
function observations(proof: Handoff) {
  const found = new Map<string, Observed>()
  for (const group of [...proof.findings, ...proof.passed])
    for (const o of group.observations) {
      const earlier = found.get(o.ref)
      if (earlier && rank.indexOf(earlier.status as (typeof rank)[number]) <= rank.indexOf(o.status)) continue
      found.set(o.ref, {
        status: o.status,
        title: text(group.title, 160),
        width: o.width,
        kind: o.proof?.kind === "http" ? "http" : "browser",
        actual: text(o.actual) || undefined,
        http: o.proof?.status,
        ms: o.proof?.ms,
      })
    }
  return found
}

function compareChecks(results: TestResult[], loaded: Loaded[]) {
  const samples = results.flatMap((r, i) => {
    const proof = r.run && loaded[i]!.proofs.get(r.run)
    return proof ? [{ measurement: r.measurement, seen: observations(proof) }] : []
  })
  const refs = new Set(samples.flatMap((s) => [...s.seen.keys()]))
  const checks: CheckReadings[] = []
  for (const ref of refs) {
    const readings = samples.map(({ measurement, seen }): Reading => {
      const o = seen.get(ref)
      return o
        ? { measurement, status: o.status, actual: o.actual, http: o.http, ms: o.ms }
        : { measurement, status: "absent" }
    })
    if (readings.every((r) => r.status === "pass" || r.status === "absent")) continue
    const known = samples.flatMap((s) => s.seen.get(ref) ?? [])
    const { title, width, kind } = known.find((o) => o.status !== "pass")!
    checks.push({ ref, title, width, kind, differs: new Set(readings.map((r) => r.status)).size > 1, readings })
  }
  const weight = (c: CheckReadings) =>
    Number(flipped(c)) * 4 + Number(c.readings.some((r) => r.status === "fail")) * 2 + Number(c.differs)
  checks.sort((a, b) => weight(b) - weight(a) || a.ref.localeCompare(b.ref))
  const widths = [...new Set(samples.flatMap((s) => [...s.seen.values()].flatMap((o) => o.width ?? [])))]
  return { checks, widths, complete: samples.length === results.length }
}
const flipped = (c: CheckReadings) => {
  const seen = new Set(c.readings.map((r) => r.status))
  return seen.has("pass") && seen.has("fail")
}

function compareTest(name: string, loaded: Loaded[], pinned: boolean): TestAgreement {
  const results = loaded.map((l) => testResult(name, l))
  const counts = { pass: 0, fail: 0, review: 0, inconclusive: 0, cancelled: 0, missing: 0 }
  for (const r of results) counts[r.status]++
  const { checks, widths, complete } = compareChecks(results, loaded)
  const outcomes = (["pass", "fail", "review"] as const).filter((s) => counts[s])
  const measured = counts.pass + counts.fail + counts.review
  // Failing every time is not agreement if a different check failed each time.
  const moved =
    counts.fail > 1 &&
    counts.fail === measured &&
    complete &&
    !checks.some((c) => c.readings.every((r) => r.status === "fail"))
  const contradictory = outcomes.length > 1 || moved || checks.some(flipped)
  const agreement = contradictory ? "contradictory" : measured === results.length ? "same" : "incomplete"
  const test: TestAgreement = {
    name,
    agreement,
    outcome: outcomes.length === 1 && !contradictory ? outcomes[0] : undefined,
    counts,
    results,
    checks: checks.slice(0, checkLimit),
    moreChecks: checks.length > checkLimit ? checks.length - checkLimit : undefined,
    next: [],
  }
  test.next = testAdvice(test, pinned, widths)
  return test
}

// A series of passes can still be a selective account. Look for other local
// reports with exactly the same definitions, host and expected release.
function outsideReports(series: Series, loaded: Loaded[]) {
  const included = new Set(series.attempts.flatMap((a) => a.id ?? []))
  const known = latestRecords(historyLimit)
  const stamps = new Set(known.filter((r) => included.has(r.id)).map((r) => r.stamp))
  const reports = known.flatMap((r): Outside[] => {
    if (included.has(r.id) || r.targets[0]?.kind !== "environment" || r.targets[0].id !== series.request.environment)
      return []
    if (!stamps.has(r.stamp)) {
      try {
        if (reportScope(r.id).key !== series.scope) return []
      } catch {
        return []
      }
    }
    const verdict = r.recorded ?? (r.ended ? "interrupted" : "running")
    return [{ id: r.id, view: view(r.id), started: r.started, verdict }]
  })
  const starts = loaded.flatMap((l) => l.measurement.started ?? []).sort()
  const ends = loaded.flatMap((l) => l.measurement.ended ?? []).sort()
  const between = reports.filter((r) => starts.length && r.started >= starts[0]! && r.started <= (ends.at(-1) ?? ""))
  return { reports, between, limited: known.length === historyLimit }
}

export async function summarize(series: Series): Promise<Stability> {
  const { request, runs, attempts } = series
  const loaded: Loaded[] = []
  for (const [i, attempt] of attempts.entries()) loaded.push(await load(i + 1, attempt))
  if (loaded.some((l) => [...l.proofs.values()].some((p) => p.run.signedInRequested)))
    throw new InputError("Signed-in tests are not supported here. Choose reports of guest tests.")
  const measurements = loaded.map((l) => l.measurement)
  const issues: string[] = []

  // Check the definitions once more without contacting the site. Reports of
  // an earlier version of a test cannot vouch for the one saved now.
  const current = await planSeries(request, runs)
  if (current.scope !== series.scope)
    issues.push("The saved tests, site or release settings changed after these measurements.")
  else if (!current.ready) issues.push(...current.blockers.slice(0, 3))

  const { reports, between, limited } = outsideReports(series, loaded)
  if (between.length)
    issues.push(
      between.length +
        (between.length === 1 ? " other report" : " other reports") +
        " of this exact scope started during this period and " +
        (between.length === 1 ? "is" : "are") +
        " not included. Include every measurement.",
    )
  const failed = reports.filter((r) => r.verdict === "fail").length

  const names = [...new Set(loaded.flatMap((l) => l.item?.rows.map((r) => r.id) ?? []))]
  const tests = (names.length ? names : current.tests.map((t) => t.name)).map((name) =>
    compareTest(name, loaded, !!request.release),
  )
  const verdicts: Verdict[] = measurements.map((m) => m.verdict)
  if (issues.length) verdicts.push("inconclusive")
  // For one pinned build an earlier failure is a contradiction. Without a
  // pinned build a fix could explain it, so it is reported but not counted.
  const disputed = !!request.release && failed > 0 && !verdicts.includes("fail")
  if (disputed || tests.some((t) => t.agreement === "contradictory")) verdicts.push("review")
  const verdict = overall(verdicts)

  const finished = measurements.filter((m) => m.state === "finished").length
  const complete =
    !issues.length &&
    tests.every((t) => t.agreement !== "incomplete") &&
    measurements.every((m) => m.state === "finished" && m.verdict !== "inconclusive" && m.verdict !== "cancelled")
  const finding: Finding = tests.some((t) => t.agreement === "contradictory")
    ? "unstable"
    : !complete
      ? "unconfirmed"
      : verdict === "fail"
        ? "failing"
        : verdict === "pass"
          ? "stable"
          : "review"
  const ids = attempts.flatMap((a) => a.id ?? [])
  const summary: Stability = {
    format: "qa.stability/v1",
    title: loaded.find((l) => l.item)?.item?.title ?? current.title,
    environment: request.environment,
    release: request.release,
    finding,
    verdict,
    ready: finding === "stable",
    headline: "",
    planned: runs,
    finished,
    started: measurements.flatMap((m) => m.started ?? []).sort()[0],
    ended: measurements.flatMap((m) => m.ended ?? []).sort().at(-1),
    measurements,
    tests,
    issues,
    outside: reports.length
      ? { total: reports.length, failed, reports: reports.slice(0, outsideLimit) }
      : undefined,
    next: [],
    limits: limits(runs, finding, limited),
    recheck: ids.length ? "qa stability --results " + ids.join(",") + " --runs " + runs + " --brief" : undefined,
  }
  if (request.title) summary.title = request.title
  summary.headline = headline(summary, disputed)
  summary.next = seriesAdvice(summary, disputed)
  return summary
}
