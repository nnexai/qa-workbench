import { behaviorVerdict, measures, runMode } from "./metrics.ts"
import { coverageRef, scheduled } from "./scopes.ts"
import { provesMatch } from "./page-api-spec.ts"
import { networkHighlight } from "./network-summary.ts"
import type { Aim, Coverage, Listing, Outcome, Row, Run, Verdict } from "./model.ts"

export const wordingLabels = {
  supports: "Supports the request",
  contradicts: "Conflicts with the request",
  unclear: "Meaning is unclear",
}

export function followUps(r: Pick<Run, "plan" | "activity">) {
  const planned = new Set(r.plan.agent?.checkpoints.map((c) => c.id))
  const seen = new Set<string>()
  return (r.activity ?? []).flatMap((a) => {
    if (
      !["follow_up", "carried_check"].includes(a.tool) ||
      !a.width ||
      !a.checkpoint ||
      planned.has(a.checkpoint.id)
    )
      return []
    const key = a.width + "/" + a.checkpoint.id
    if (seen.has(key)) return []
    seen.add(key)
    return [{ width: a.width, checkpoint: a.checkpoint }]
  })
}
// A measured initial number can be wrong and still be valid evidence for
// a later comparison. A failed attempt to read it cannot establish a base.
export function measuredBaseline(row: Pick<Row, "status" | "live">) {
  return (
    !!row.live?.op.startsWith("read-") &&
    (row.status === "pass" || (row.status === "fail" && row.live.equals !== undefined))
  )
}

export function coverage(r: Pick<Run, "plan" | "rows" | "activity">): Coverage {
  const expected = scheduled(r.plan).flatMap(({ check, width }) =>
    check.required.map((id) => coverageRef(check.id, id, width)),
  )
  for (const { width, checkpoint } of followUps(r))
    expected.push("agent/" + checkpoint.id + " @ " + width + "px")
  const criteria = new Map<string, Aim>(
    (r.plan.agent?.checkpoints ?? r.plan.request?.recording?.checkpoints ?? []).map((c) => [c.id, c]),
  )
  const observed = new Set(
    r.rows
      .filter((row) => row.status !== "inconclusive")
      .filter((row) => {
        if (row.check === "sources") return !!row.proof?.snapshot && !row.proof.blockedBy
        if (row.check !== "agent" && row.check !== "recording") return true
        const criterion = criteria.get(row.id)
        if (criterion?.api || row.apiProof) return !!criterion?.api && provesMatch(row, criterion.api)
        const live = criterion?.live
        const download = criterion?.download
        const against = live?.against ?? download?.against
        if (
          against &&
          !r.rows.some(
            (base) =>
              base.id === against &&
              base.check === row.check &&
              base.width === row.width &&
              measuredBaseline(base) &&
              base.source === "browser" &&
              base.live?.equals === criteria.get(base.id)?.live?.equals &&
              base.live?.op === criteria.get(base.id)?.live?.op,
          )
        )
          return false
        if (live?.op === "same-list" || download?.op === "same-list") {
          if (!row.listProof || row.listProof.order !== (live?.order ?? download?.order)) return false
          const proof = row.listProof
          const equal =
            proof.initial === proof.observed &&
            proof.matched === proof.initial &&
            !proof.firstMissing &&
            !proof.firstUnexpected &&
            !proof.firstMoved
          if ((row.status === "pass") !== equal) return false
        }
        if (live) {
          if (
            row.source !== "browser" ||
            !row.live ||
            row.live.op !== live.op ||
            row.live.delta !== live.delta ||
            row.live.equals !== live.equals ||
            row.live.order !== live.order ||
            row.live.against !== live.against
          )
            return false
        }
        if (download)
          return (
            row.source === "browser" &&
            !!row.downloadProof?.snapshot &&
            row.downloadProof.op === download.op &&
            row.downloadProof.against === download.against &&
            row.downloadProof.itemPath === download.itemPath &&
            row.downloadProof.path === download.path &&
            row.downloadProof.outcome === "captured" &&
            row.downloadProof.format === download.format &&
            row.downloadProof.group === (download.group ?? "export")
          )
        if (criterion?.condition === "price-sum") {
          const proof = row.sumProof
          if (
            row.source !== "browser" ||
            !proof ||
            !proof.lines.length ||
            !["pass", "fail"].includes(row.status)
          )
            return false
          const amounts = [...proof.lines, proof.sum, proof.displayed]
          if (amounts.some((value) => !/^\d{1,68}\.\d{2}$/.test(value))) return false
          const cents = (value: string) => BigInt(value.replace(".", ""))
          return (
            proof.lines.reduce((sum, v) => sum + cents(v), 0n) === cents(proof.sum) &&
            (row.status === "pass") === (cents(proof.sum) === cents(proof.displayed))
          )
        }
        if (criterion?.condition !== "reversed-responses") return true
        return (
          row.order?.outcome === "reordered" &&
          [row.order.firstStatus, row.order.secondStatus].every((s) => s !== undefined && s >= 200 && s < 300)
        )
      })
      .map((row) => coverageRef(row.check, row.id, row.width)),
  )
  const missing = expected.filter((key) => !observed.has(key))
  return { reached: expected.length - missing.length, required: expected.length, missing }
}
export function outcome(
  r: Pick<Run, "plan" | "rows" | "activity">,
  finished = true,
  cancelled = false,
): Verdict {
  if (cancelled) return "cancelled"
  if (r.rows.some((row) => row.status === "fail")) return "fail"
  const c = coverage(r)
  if (
    !finished ||
    c.required === 0 ||
    c.missing.length ||
    r.plan.coverageGaps.length ||
    r.rows.some((row) => row.status === "inconclusive")
  )
    return "inconclusive"
  return r.rows.some((row) => row.status === "review") ? "review" : "pass"
}
export function summary(run: Run): Listing {
  const { id, started, ended, verdict, previous, coverage } = run
  const counts = { pass: 0, fail: 0, review: 0, inconclusive: 0 }
  for (const row of run.rows) counts[row.status]++
  const { target, goal, widths, effect } = run.plan
  return {
    id,
    started,
    ended,
    verdict,
    behavior: behaviorVerdict(run.rows, verdict),
    coverage,
    target,
    goal,
    counts,
    widths,
    effect,
    previous,
    saved: run.saved,
    mode: runMode(run.plan),
    durationMs: ended ? measures(run).durationMs : undefined,
  }
}
export function code(v: Verdict) {
  return v === "pass" ? 0 : v === "fail" ? 1 : v === "review" ? 3 : v === "cancelled" ? 130 : 2
}

export const rank: Outcome[] = ["fail", "inconclusive", "review", "pass"]
export type Screen = { rows: Row[]; primary: Row; hash: string }
export function storyboard(run: Pick<Run, "rows" | "imageHashes">, width: number) {
  const screens: Screen[] = []
  const captures = new Map<string, Screen>()
  // Rows arrive in capture order. The findings below are sorted by severity,
  // and a return to a previous page is a new step in the journey.
  let previous: Screen | undefined
  for (const row of run.rows) {
    if (row.width !== width || !row.evidence) continue
    const hash = run.imageHashes ? run.imageHashes[row.evidence] : row.evidence
    if (!hash) {
      previous = undefined
      continue
    }
    // A reviewer can cite an earlier image after the browser has moved on.
    // Keep that observation with the exact capture it references.
    const linked = row.quality && captures.get(row.evidence)
    const screen = linked || (previous?.hash === hash ? previous : undefined)
    if (screen) {
      screen.rows.push(row)
      if (
        rank.indexOf(row.status) < rank.indexOf(screen.primary.status) ||
        (row.status === screen.primary.status && row.regions?.length && !screen.primary.regions?.length)
      )
        screen.primary = row
      captures.set(row.evidence, screen)
    } else {
      previous = { rows: [row], primary: row, hash }
      captures.set(row.evidence, previous)
      screens.push(previous)
    }
  }
  return screens
}

export type Group = { name: string; status: Outcome; rows: Row[] }
// Browser checkpoint titles describe what a test set out to prove. They can
// read like a successful assertion even when the observation disagrees.
export function findingHeading(row: Row) {
  if (row.id === "health" && row.network?.length) return networkHighlight(row)!.title
  const expected =
    row.source === "browser" && !row.quality && (row.status === "fail" || row.status === "review")
  return expected && !/^expected\b/i.test(row.title) ? "Expected · " + row.title : row.title
}

export function primaryObservation(g: Group) {
  const relevant = g.rows.filter((row) => row.status === g.status)
  if (relevant.some((row) => row.id === "health" && row.network?.length)) {
    const rank = (row: Row) => networkHighlight(row)?.priority ?? -1
    return relevant.reduce((a, b) => (rank(b) > rank(a) ? b : a))
  }
  return relevant.find((row) => row.wordingReview?.conclusion === "contradicts") ?? relevant[0]!
}

export function groupHeading(g: Group, row = primaryObservation(g)) {
  const title = findingHeading(row)
  return row.id === "health" && row.width && g.rows.some((other) => findingHeading(other) !== title)
    ? title + " (" + row.width + " px)"
    : title
}

function wordingOrder(group: Group) {
  if (group.status !== "review") return 0
  const rows = group.rows.filter((row) => row.status === "review")
  if (rows.some((row) => row.wordingReview?.conclusion === "contradicts")) return -1
  return rows.every((row) => row.wordingReview?.conclusion === "supports") ? 1 : 0
}
export function groups(r: Run) {
  const all = new Map<string, Group>()
  for (const row of r.rows) {
    const isNetwork = row.id === "restricted" && row.title === "Network scope"
    const k = isNetwork ? "restricted" : row.check + "/" + row.id
    const g = all.get(k) ?? { name: k, status: row.status, rows: [] }
    if (rank.indexOf(row.status) < rank.indexOf(g.status)) g.status = row.status
    if (isNetwork) {
      const existing = g.rows.find((r) => r.width === row.width)
      if (existing) {
        const paths = [...new Set([...(existing.blockedDetails ?? []), ...(row.blockedDetails ?? [])])]
        if (paths.length) {
          existing.blockedDetails = paths
          existing.actual = "Blocked requests · " + paths.join(" · ")
        } else if (!existing.actual.includes(row.actual)) existing.actual += " · " + row.actual
      } else g.rows.push({ ...row })
    } else g.rows.push(row)
    all.set(k, g)
  }
  return [...all.values()].sort(
    (a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || wordingOrder(a) - wordingOrder(b),
  )
}
