import type { Row, Run } from "./model.ts"
import { followUps } from "./results.ts"

export function requirementTitle(goal: string) {
  if (goal.length <= 100) return goal
  const first = goal.split(/(?<=[.!?])\s|\n/)[0]!
  return first.length <= 112 ? first : first.slice(0, 104).replace(/\s+\S*$/, "") + "…"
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

export function overview(r: Run) {
  const { plan } = r
  const byWidth = new Map<number, string[]>()
  const missing = r.ended ? r.coverage.missing : []
  const goals = (plan.agent ?? plan.request.recording)?.checkpoints ?? []
  const extra = followUps(r)
  for (const key of missing) {
    const [, check, id, pixels] = /^([^/]+)\/(.+) @ (\d+)px$/.exec(key) ?? []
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
      assertion?.title ??
      r.rows.find((row) => row.width === width && row.check === check && row.id === id)?.title ??
      (id === "agent-outcome" ? "Test completion" : undefined) ??
      (task && task.required.length === 1 ? task.title : undefined) ??
      (id ? id.replace(/[-_]/g, " ") : key)
    const group = byWidth.get(width) ?? []
    group.push(title)
    byWidth.set(width, group)
  }

  const gaps = [...new Set(plan.coverageGaps)]
  const note = (r.updatedSummary ?? r.notes.reporter)?.trim() || ""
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
    else if (r.verdict === "inconclusive") {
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
