import { interruption } from "./interruption.ts"
import { recheck } from "./recheck.ts"
import { coverageRef, observationRef, scheduled } from "./scopes.ts"
import type { Outcome, Row, Run } from "./model.ts"

export type SignalKind = "failure" | "review" | "blocked" | "incomplete"
type Source = { id: string; started: string; refs: string[] }
type Signal = { kind: SignalKind; title: string; target: string; sources: Source[] }

// Several widths or retries within a single run count as one occurrence.
// Group titles for investigation. The evidence determines whether the
// observations have a common cause and whether the issue still occurs.
export function signals(runs: Run[]) {
  const groups = new Map<string, Signal>()
  for (const run of [...runs].sort((a, b) => b.started.localeCompare(a.started))) {
    if (!run.ended || run.verdict === "cancelled") continue
    for (const row of run.rows) {
      const add = (kind: SignalKind, raw: string) => {
        const title = raw.trim().replace(/\s+/g, " ")
        if (!title) return
        const target = run.plan.target
        const key = JSON.stringify([target, kind, kind === "blocked" ? title : title.toLowerCase()])
        let group = groups.get(key)
        if (!group) {
          group = { kind, target, title, sources: [] }
          groups.set(key, group)
        }
        let source = group.sources.at(-1)
        if (!source || source.id !== run.id) {
          source = { id: run.id, started: run.started, refs: [] }
          group.sources.push(source)
        }
        const ref = observationRef(row)
        if (!source.refs.includes(ref)) source.refs.push(ref)
      }
      if (row.blockedDetails?.length) {
        for (const detail of row.blockedDetails) add("blocked", detail)
        continue
      }
      if (
        row.source === "completion" ||
        (row.check === "agent" && ["agent-outcome", "unreached"].includes(row.id))
      )
        continue
      if (row.status === "fail") add("failure", row.title)
      else if (row.status === "review") add("review", row.title)
      else if (row.status === "inconclusive") add("incomplete", row.title)
    }
  }
  return [...groups.values()]
    .filter((g) => g.sources.length > 1)
    .sort((a, b) => b.sources.length - a.sources.length)
}

// Only scheduled checks have a known opportunity for a measurement. A missing
// optional observation or an incidental warning is not a failed recheck.
function observations(run: Run) {
  const required = new Set(scheduled(run.plan).flatMap(({ check, width }) =>
    check.required.map((id) => observationRef({ check: check.id, id, width })),
  ))
  const rows = new Map<string, Row>()
  for (const row of run.rows) {
    const ref = observationRef(row)
    if (!required.has(ref) || row.quality || row.source === "completion" ||
      (row.check === "agent" && row.id === "agent-outcome")) continue
    // Two rows with one reference cannot provide an unambiguous evidence link.
    if (rows.has(ref)) {
      rows.delete(ref)
      required.delete(ref)
    } else {
      const gap = row.blockedBy || row.blockedDetails?.length ||
        run.coverage.missing.includes(coverageRef(row.check, row.id, row.width))
      rows.set(ref, gap ? { ...row, status: "inconclusive" } : row)
    }
  }
  return rows
}

type FollowUp = {
  change: "newFailure" | "stillFailing" | "unverified"
  title: string
  target: string
  width?: number
  earlier: { id: string; started: string; ref: string; status: "pass" | "fail" }
  latest: {
    id: string
    started: string
    ref?: string
    status: Outcome | "missing" | "blocked" | "interrupted" | "differentData"
  }
}

function reading(row?: Row) {
  if (!row) return "missing"
  if (row.blockedBy || row.blockedDetails?.length) return "blocked"
  return row.status
}

// Compare the newest attempt with the last decisive reading of each required
// check. A later gap cannot clear a failure or be counted as another failure.
export function followUp(runs: Run[], withdrawn: ReadonlySet<string>) {
  const groups = new Map<string, Run[]>()
  for (const r of runs) {
    const p = r.plan
    if (!r.ended || r.verdict === "cancelled" || !p.contextRevision || p.inputKeys?.length ||
      r.skills?.some((s) => s.kind === "live")) continue
    // Keep distinct saved tests, recorded actions and plans apart. Neither
    // private inputs nor the matching key are included in the exported report.
    const key = JSON.stringify([
      r.saved, p.target, p.goal, p.contextRevision, p.revision,
      p.widths, p.effect, p.account, p.fixture, p.request, p.agent,
    ])
    const group = groups.get(key) ?? []
    group.push(r)
    groups.set(key, group)
  }
  const issues: FollowUp[] = []
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => b.started.localeCompare(a.started))
    const latest = group[0]!
    if (withdrawn.has(latest.id) || latest.started === group[1]!.started) continue
    const current = observations(latest)
    const stopped = !!interruption(latest)
    const seen = new Set<string>()
    for (const prior of group.slice(1)) {
      if (withdrawn.has(prior.id)) break
      if (interruption(prior)) continue
      const before = observations(prior)
      for (const [ref, row] of before) {
        if (seen.has(ref) || (row.status !== "pass" && row.status !== "fail")) before.delete(ref)
        else seen.add(ref)
      }
      if (!before.size) continue
      const comparison = recheck(prior, latest, before, current)
      if (!comparison) continue
      for (const { change, title, width, beforeRef, afterRef } of comparison.items) {
        if (!beforeRef || (change !== "stillFailing" && change !== "newFailure" && change !== "unverified")) continue
        if (stopped && change !== "unverified") continue
        // A changed expectation is a different check even if its ID was reused.
        if (!afterRef && current.has(beforeRef)) continue
        const status = stopped ? "interrupted" : comparison.dataChanged ? "differentData" : reading(current.get(beforeRef))
        issues.push({
          change, title, target: latest.plan.target, width,
          earlier: { id: prior.id, started: prior.started, ref: beforeRef, status: change === "newFailure" ? "pass" : "fail" },
          latest: { id: latest.id, started: latest.started, ref: afterRef, status },
        })
      }
    }
  }
  const priority = { newFailure: 0, stillFailing: 1, unverified: 2 }
  return issues.sort((a, b) => priority[a.change] - priority[b.change] ||
    b.latest.started.localeCompare(a.latest.started))
}
