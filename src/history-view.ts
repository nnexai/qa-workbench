import type { Listing, RunMode, SavedCase, Verdict } from "./model.ts"
import { byRequirement } from "./requirements.ts"

export const statuses: Record<Verdict, string> = {
  pass: "Passed",
  fail: "Failed",
  review: "Review",
  inconclusive: "Inconclusive",
  running: "Running",
  cancelled: "Cancelled",
}

export const modes: Record<RunMode, string> = {
  checks: "Checks",
  agent: "Agent",
  recording: "Recording",
  retest: "Recheck",
}

export function needsAttention(verdict: Verdict) {
  return verdict === "fail" || verdict === "review" || verdict === "inconclusive"
}

export function search(query?: string) {
  const terms = query?.trim().toLowerCase().split(/\s+/)
  return (fields: (string | undefined)[]) => {
    if (!terms?.[0]) return true
    const text = fields.join(" ").toLowerCase()
    return terms.every((term) => text.includes(term))
  }
}

export function matchesCase(query?: string) {
  const matches = search(query)
  return ({ name, request }: Pick<SavedCase, "name" | "request">) =>
    matches([name, request.target, request.goal, ...(request.checks ?? [])])
}

type Filter = { status?: string; target?: string; query?: string; pinned?: boolean }

export function selectRuns(runs: Listing[], { status, target, query, pinned }: Filter, pinsFirst = false) {
  const matches = search(query)
  const selected = runs.filter((r) => {
    if ((target !== undefined && r.target !== target) || (pinned && !r.mark?.pinned)) return false
    if (
      status === "attention" ? !needsAttention(r.verdict) : status && status !== "all" && r.verdict !== status
    )
      return false
    return matches([
      r.target,
      r.id,
      r.saved,
      r.goal,
      r.mark?.title,
      r.mark?.note,
      statuses[r.verdict],
      r.mode && modes[r.mode],
      r.previous && "Recheck",
    ])
  })
  return pinsFirst ? selected.sort((a, b) => Number(!!b.mark?.pinned) - Number(!!a.mark?.pinned)) : selected
}

// Filter the latest complete evidence for each target, keeping all its earlier
// links. Filtering before grouping would resurrect failures after a fix.
export function selectRequirements(runs: Listing[], selected: Listing[]) {
  const visible = new Set(selected.map((r) => r.id))
  return byRequirement(runs)
    .map((group) => ({ ...group, latest: group.latest.filter((r) => visible.has(r.id)) }))
    .filter((group) => group.latest.length)
}
