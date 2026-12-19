import { observationRef } from "./scopes.ts"
import type { Run } from "./model.ts"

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
