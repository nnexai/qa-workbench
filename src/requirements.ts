import type { Listing, Outcome } from "./model.ts"

type Latest = Pick<Listing, "id" | "target" | "verdict" | "mode" | "widths" | "started" | "effect"> & {
  runs: number
  earlier: string[]
  otherResults: Partial<Record<Outcome, string>>
  earlierWidths?: { id: string; widths: number[] }
}

// Group by the entire brief, including its acceptance criteria. The same
// opening sentence or display title does not establish an identical goal.
// Each link is one actual result, never a pass combined from several tests.
export function byRequirement(runs: Listing[]) {
  const groups = new Map<string, Map<string, Latest>>()
  const completed = runs
    .filter((r) => r.ended && r.verdict !== "cancelled" && r.verdict !== "running")
    .sort((a, b) => b.started.localeCompare(a.started))
  for (const { goal, target, id, verdict, mode, widths, started, effect } of completed) {
    const text = goal.trim().replace(/\r\n/g, "\n")
    const sites = groups.get(text) ?? new Map<string, Latest>()
    const last = sites.get(target)
    if (last) {
      last.runs++
      last.earlier.push(id)
      // These are links to separate results, never a verdict per width. The
      // most recent earlier plan with additional widths can be several runs back.
      if (verdict !== last.verdict && verdict !== "running" && verdict !== "cancelled")
        last.otherResults[verdict] ??= id
      if (!last.earlierWidths) {
        const extra = widths.filter((w) => !last.widths.includes(w))
        if (extra.length) last.earlierWidths = { id, widths: extra }
      }
    } else
      sites.set(target, {
        target,
        id,
        verdict,
        mode,
        widths,
        started,
        effect,
        runs: 1,
        earlier: [],
        otherResults: {},
      })
    groups.set(text, sites)
  }
  return Array.from(groups, ([goal, sites]) => ({ goal, latest: [...sites.values()] }))
}
