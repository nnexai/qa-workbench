import { z } from "zod"
import { explain, InputError, key } from "../model.ts"
import { wait, wake } from "./dispatch.ts"
import { board } from "./insights.ts"
import { planWork } from "./projects.ts"
import { enqueue } from "./store.ts"
import { summary, type Summary } from "./types.ts"

const sweepSchema = z.strictObject({
  mode: z.enum(["all", "missing", "attention"]).default("all"),
  projects: z.array(key).min(1).max(100).optional(),
})

// A broken project must not prevent a second project from being checked.
export async function sweep(input: unknown, background: boolean) {
  const { mode, projects } = sweepSchema.parse(input)
  const data = board()
  const ids = new Set(projects ?? [...data.projects.map((p) => p.id), ...data.unavailable])
  if (!ids.size) throw new InputError("Register a project first with qa project add PATH.")
  const items: Summary[] = []
  const skipped: { id: string; reason: string }[] = []
  const blocked: { id: string; reason: string }[] = []
  for (const id of ids) {
    const p = data.projects.find((p) => p.id === id)
    if (!p?.current || p.problem || p.active.length) {
      blocked.push({
        id,
        reason: p?.problem ?? (p?.active.length ? "Work already pending." : "Project unavailable."),
      })
      continue
    }
    const checks =
      mode === "missing"
        ? p.missing
        : mode === "attention"
          ? p.checks.filter((c) => c.required && c.outcome !== "pass").map((c) => c.id)
          : p.defaults
    if (!checks.length) {
      skipped.push({ id, reason: "No matching checks on this commit." })
      continue
    }
    try {
      const plan = planWork({ project: id, checks })
      if (p.current.commit !== plan.source.commit || p.profile !== plan.profile)
        throw new InputError("The project changed. Inspect it again.")
      items.push(summary(enqueue(plan, undefined, true)))
    } catch (e) {
      blocked.push({ id, reason: explain(e) })
    }
  }
  if (items.length) await wake()
  if (!background) for (const [i, item] of items.entries()) items[i] = summary(await wait(item.id))
  // An empty selection or a green subset cannot sign off a project whose
  // defaults are still failing. Re-read refs to catch movement while queued.
  const status = background
    ? undefined
    : board()
        .projects.filter((p) => ids.has(p.id))
        .map(({ id, current, verdict, missing, active }) => ({
          id,
          commit: current?.commit,
          verdict,
          missing,
          active,
        }))
  return { format: "qa.sweep/v1" as const, mode, items, skipped, blocked, status }
}
