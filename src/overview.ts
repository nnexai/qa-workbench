import type { Row, Run, Verdict } from "./model.ts"
import { followUps, groups, rank } from "./results.ts"
import { behaviorVerdict, qualityStats } from "./metrics.ts"
import { plannedCriteria } from "./scopes.ts"
import { interruption } from "./interruption.ts"
import { networkHighlight } from "./network-summary.ts"
import { blockers, blockerLabels } from "./run-context.ts"

// Keep review status for triage. Distinguish a measured success with
// incidental findings from required behavior that still needs a decision.
export function testOutcomes(items: { verdict?: Verdict; behavior?: Verdict }[]) {
  const counts = { pass: 0, quality: 0, fail: 0, review: 0, inconclusive: 0, cancelled: 0 }
  for (const item of items) {
    if (!item.verdict || item.verdict === "running") return
    if (item.verdict === "review" && item.behavior === "pass") counts.quality++
    else counts[item.verdict]++
  }
  if (!items.length) return
  return [
    counts.fail && counts.fail + " failed",
    counts.review && counts.review + " need" + (counts.review === 1 ? "s" : "") + " review",
    counts.inconclusive && counts.inconclusive + " inconclusive",
    counts.cancelled && counts.cancelled + " cancelled",
    counts.pass && counts.pass + " passed",
    counts.quality && counts.quality + " passed with quality findings",
  ]
    .filter(Boolean)
    .join(" · ")
}

export function requirementTitle(goal: string) {
  if (goal.length <= 100) return goal
  const first = goal.split(/(?<=[.!?])\s|\n/)[0]!
  return first.length <= 112 ? first : first.slice(0, 104).replace(/\s+\S*$/, "") + "…"
}

// A short navigation sentence rarely includes the assertion. Keep enough of
// the request to distinguish saved tests that begin the same way.
export function requirementExcerpt(goal: string) {
  const text = goal.trim().replace(/\s+/g, " ")
  if (text.length <= 210) return text
  const prefix = text.slice(0, 207)
  const space = prefix.lastIndexOf(" ")
  return (space > 155 ? prefix.slice(0, space) : prefix) + "…"
}

// These rows describe how the run finished. Their full text is useful when
// inspecting the trace, but is not a customer-facing explanation of the result.
export function diagnostic(row: Row) {
  return (
    row.id === "unreached" ||
    (row.id === "restricted" && row.title === "Network scope") ||
    (row.check === "agent" && row.id === "agent-outcome")
  )
}

// Count a planned check only once, and only if it passed at every selected width.
// Completion markers are runner diagnostics, not user acceptance criteria.
export function journeyOverview(r: Run) {
  const quality = qualityStats(r)
  if (!quality || !r.ended) return
  const behavior = behaviorVerdict(r.rows, r.verdict)
  const checks = plannedCriteria(r.plan)
  const all = groups(r)
  const requested = checks.map(({ checkpoint: c, check, widths }) => {
    const group = all.find((g) => g.name === check + "/" + c.id)
    const rows = group?.rows ?? []
    const status =
      rank.find((s) =>
        widths.some((w) => (rows.find((row) => row.width === w)?.status ?? "inconclusive") === s),
      ) ?? "inconclusive"
    return { title: c.title, status, row: rows.find((row) => row.status === status) ?? rows[0] }
  })
  const passed = requested.filter((c) => c.status === "pass").length
  const findings = all.filter((g) => g.rows.some((row) => row.quality))
  const n = findings.length
  const { samples, missed } = quality
  const headline = n
    ? `${n} quality finding${n === 1 ? "" : "s"} to review`
    : samples
      ? behavior === "pass"
        ? "No quality issues flagged"
        : "No additional quality findings"
      : "Quality checks unavailable"
  const detail = samples
    ? `Checked for unexpected scrolling, overlapping controls and unnamed controls in ${samples} page sample${samples === 1 ? "" : "s"}. Also monitored browser errors, unsuccessful HTTP responses and page timing.`
    : "No page samples were available for the layout and accessible name checks."
  return {
    behavior,
    passed,
    planned: checks.length,
    headline,
    findings,
    requested,
    detail: detail + (missed ? ` ${missed} sample${missed === 1 ? " was" : "s were"} skipped.` : ""),
  }
}

export function smokeRun(run: Run) {
  return run.plan.checks.length === 1 && run.plan.checks[0]?.id === "smoke"
}

function issuePhrase(row: Row) {
  if (row.status === "inconclusive") {
    if (row.id === "render" && row.actual.includes("blocked a request during startup"))
      return "Workbench blocked a startup request and could not verify the opening screen"
    if (row.id === "render" && row.actual.includes("No rendered content"))
      return "The opening screen stayed blank"
    if (row.id === "hit-test" && row.actual.startsWith("No visible controls"))
      return "There were no visible controls to sample"
    if (row.id === "keyboard" && row.actual.includes("no page focus"))
      return "The keyboard sample didn’t reach a control"
    return "The browser couldn’t verify " + row.title.toLowerCase()
  }
  switch (row.id) {
    case "render":
      return row.actual.replace(/\.$/, "")
    case "layout":
      return /Overflow of /.test(row.actual)
        ? "The page extends past the screen"
        : "A control has an unexpected scrollbar"
    case "hit-test":
      return /· 0 of/.test(row.actual)
        ? "The page had too many controls to check every target"
        : "Some controls may be hard to click"
    case "accessibility":
      return "The accessibility scan flagged potential barriers"
    case "keyboard":
      return "Keyboard focus may be hidden"
    case "health":
      return networkHighlight(row)?.title ?? "The browser reported a script or network error"
    case "timing":
      return row.actual.startsWith("Content shifted")
        ? "Content moved unexpectedly during loading"
        : "The page was slow to load or respond"
    default:
      return row.title
  }
}

function smokeSummary(run: Run) {
  if (run.verdict === "pass")
    return "The opening page passed all seven checks at " + run.plan.widths.join(" and ") + " px."
  const problems = new Map<string, Set<number>>()
  for (const g of groups(run)) {
    for (const row of g.rows) {
      if (row.width === undefined || row.check !== "smoke" || row.status === "pass" || diagnostic(row))
        continue
      const phrase = issuePhrase(row)
      const widths = problems.get(phrase) ?? new Set()
      widths.add(row.width)
      problems.set(phrase, widths)
    }
  }
  const lines = Array.from(
    problems,
    ([text, widths]) => text + " at " + Array.from(widths).join(" and ") + " px.",
  )
  if (lines.length > 2)
    return (
      lines.slice(0, 2).join(" ") +
      " " +
      (lines.length - 2) +
      " more " +
      (lines.length === 3 ? "issue needs" : "issues need") +
      " attention."
    )
  return lines.join(" ")
}

// Combine only identical observations at the same set of widths. A
// failure on one device should never be attributed to another.
function recordedFailures(failed: Row[]) {
  const criteria = new Map<string, { row: Row; widths: Set<number> }>()
  for (const row of failed) {
    const key = JSON.stringify([row.id, row.title, row.actual])
    const item = criteria.get(key) ?? { row, widths: new Set<number>() }
    if (row.width !== undefined) item.widths.add(row.width)
    criteria.set(key, item)
  }
  const causes = new Map<string, { actual: string; titles: string[]; sizes: string[] }>()
  for (const { row, widths } of criteria.values()) {
    const sizes = [...widths].sort((a, b) => a - b).map(String)
    const key = JSON.stringify([sizes, row.actual])
    const cause = causes.get(key) ?? { actual: row.actual, titles: [], sizes }
    cause.titles.push(row.title)
    causes.set(key, cause)
  }
  const list = new Intl.ListFormat("en")
  const lines = [...causes.values()].slice(0, 2).map(({ actual, titles, sizes }) => {
    const others = titles.length - 2
    const names = others > 0 ? [...titles.slice(0, 2), others + " more"] : titles
    const where = sizes.length ? " at " + list.format(sizes) + " px" : ""
    const detail = actual.trim()
    return list.format(names) + " failed" + where + ". " + detail + (/[.!?…”]$/u.test(detail) ? "" : ".")
  })
  if (causes.size > 2) lines.push("Other failures are listed below.")
  const message = lines.join(" ")
  return message.length > 520 ? message.slice(0, 515).replace(/\s+\S*$/, "") + "…" : message
}

// A local check can fail and a later step can still be blocked. Keep those
// observations separate. Only attribute identical readings to several widths.
function reading(r: Run, row: Row) {
  const group = r.rows.filter(
    (other) =>
      other.check === row.check &&
      other.id === row.id &&
      other.status === row.status &&
      other.blockedBy === row.blockedBy,
  )
  const widths = new Set<string>()
  const other = new Set<string>()
  for (const item of group) {
    if (item.width === undefined) continue
    const sizes = item.actual === row.actual ? widths : other
    sizes.add(String(item.width))
  }
  const list = new Intl.ListFormat("en")
  const label = widths.size ? list.format(widths) + " px · " : ""
  const text = row.actual.trim().replace(/\s+/g, " ")
  const example = text.length <= 420 ? text : text.slice(0, 415).replace(/\s+\S*$/, "") + "…"
  const more = [...other].filter((width) => !widths.has(width))
  if (!more.length || row.status !== "fail") return label + example
  const punctuation = /[.!?…”]$/u.test(example) ? "" : "."
  return label + example + punctuation + " The same check also failed at " + list.format(more) + " px."
}

export function separateBlockers(r: Run) {
  if (r.verdict !== "fail" || !r.ended) return []
  return blockers(r).map((reason) => {
    const row = r.rows.find((item) => item.blockedBy === reason && !diagnostic(item))
    return { label: blockerLabels[reason], detail: row ? reading(r, row) : "" }
  })
}

export function overview(r: Run) {
  const { plan } = r
  const stop = interruption(r)
  const byWidth = new Map<number, string[]>()
  const missing = r.ended ? r.coverage.missing : []
  const goals = (plan.agent ?? plan.request.recording)?.checkpoints ?? []
  const extra = followUps(r)
  for (const key of missing) {
    const [, check, id, pixels] = /^([^/]+)\/(.+) @ (?:(\d+)px|run)$/.exec(key) ?? []
    const width = Number(pixels) || 0
    const task = plan.checks.find((c) => c.id === check)
    const criterion =
      check === "agent" || check === "recording"
        ? (goals.find((c) => c.id === id) ??
          extra.find((a) => a.width === width && a.checkpoint.id === id)?.checkpoint)
        : undefined
    const assertion =
      check === "assertions" ? plan.request.assertions?.[task?.required.indexOf(id!) ?? -1] : undefined
    const title =
      criterion?.title ??
      task?.probes?.find((p) => p.id === id)?.title ??
      assertion?.title ??
      r.rows.find((row) => row.width === width && row.check === check && row.id === id)?.title ??
      (id === "agent-outcome"
        ? stop?.pending === "reviewer"
          ? "Review did not finish"
          : "Test completion"
        : undefined) ??
      (task && task.required.length === 1 ? task.title : undefined) ??
      (id ? id.replace(/[-_]/g, " ") : key)
    const group = byWidth.get(width) ?? []
    group.push(title)
    byWidth.set(width, group)
  }

  const gaps = [...new Set(plan.coverageGaps)]
  const note = (r.updatedSummary ?? r.notes.reporter)?.trim() || ""
  if (stop) return { lead: "", rest: note, fallback: stop.message, gaps, count: missing.length, byWidth }
  // Older reports often put the outcome first, followed by reproduction
  // instructions and a list of IDs. Keep the complete note available.
  const first = note.split(/\r?\n\s*\n/)[0]!
  const split = first.length > 500 ? first.lastIndexOf(" ", 480) : first.length
  const end = split < 1 ? Math.min(480, first.length) : split
  const lead = note.slice(0, end) + (end < first.length ? "…" : "")
  const rest = note.slice(end).trimStart()
  let fallback = ""
  if (!lead && r.ended) {
    if (r.verdict === "cancelled") fallback = "The run was cancelled before it could finish."
    else if (r.verdict === "inconclusive" && r.rows.some((row) => row.blockedBy && row.id !== "restricted")) {
      const first = r.rows.find((row) => row.blockedBy && row.id !== "restricted")!
      fallback = first.actual
    } else if (r.plan.request.recording) {
      const stopped = r.rows.find(
        (row) =>
          row.check === "recording" &&
          row.id === "unreached" &&
          row.actual.startsWith("Recording stopped at step "),
      )
      if (stopped)
        fallback =
          stopped.actual + " Review the page at " + stopped.width + " px before updating the recording."
      else {
        const failed = r.rows.filter(
          (row) => row.check === "recording" && row.status === "fail" && !row.quality,
        )
        if (failed.length) fallback = recordedFailures(failed)
      }
    } else if (
      smokeRun(r) &&
      !gaps.length &&
      (!r.rows.some((row) => row.id === "restricted") ||
        r.rows.some((row) => row.id === "render" && row.status !== "pass"))
    )
      fallback = smokeSummary(r)
    if (!fallback && r.plan.checks.some((c) => c.scope === "run")) {
      const observed = r.rows.filter((row) => row.proof)
      const bad =
        observed.find((o) => o.status === "fail") ??
        (r.verdict !== "fail" ? observed.find((o) => o.status === "inconclusive") : undefined)
      if (bad)
        fallback =
          bad.title +
          " · " +
          bad.proof!.title +
          ". " +
          bad.actual +
          (bad.status === "fail" ? " Expected " + bad.expected : "")
      else if (observed.length && r.verdict === "pass" && !plan.widths.length) {
        const n = new Set(observed.map((o) => o.proof!.name)).size
        fallback =
          (observed.length === 1 ? "One check passed" : observed.length + " checks passed") +
          " using " +
          (n === 1 ? observed[0]!.proof!.title : n + " independent sources") +
          "."
      }
    }
    if (!fallback && r.verdict === "fail") {
      const failed = r.rows.find(
        (row) => row.status === "fail" && !row.quality && !row.blockedBy && !diagnostic(row),
      )
      if (failed) fallback = reading(r, failed)
    }
    if (!fallback && r.verdict === "inconclusive") {
      const blocked = r.rows.some((row) => row.id === "restricted" && row.title === "Network scope")
      fallback = blocked
        ? "Workbench blocked requests outside the allowed network scope. Some of the requested behavior remains unverified."
        : !r.coverage.reached
          ? "The test ended before it could verify the requested behavior."
          : "The test could verify only part of the requirement."
    }
  }
  return { lead, rest, fallback, gaps, count: missing.length, byWidth }
}
