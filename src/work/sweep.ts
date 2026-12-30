import { z } from "zod"
import { explain, InputError, key } from "../model.ts"
import { finishBatch } from "./batch-wait.ts"
import { wake } from "./dispatch.ts"
import { advances } from "./git.ts"
import { board } from "./insights.ts"
import { hash, planWork, project } from "./projects.ts"
import { revise } from "./requests.ts"
import { enqueue, work } from "./store.ts"
import { summary, type Summary, type WorkPlan } from "./types.ts"

const sweepSchema = z.strictObject({
  mode: z.enum(["all", "missing", "attention", "requests"]).default("all"),
  projects: z.array(key).min(1).max(100).optional(),
  plan: z.boolean().optional(),
  expect: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
})
type Notice = { id: string; reason: string; previous?: string; work?: string }
type Choice = { plan: WorkPlan; previous?: string; from?: string }

// A broken project must not prevent a second project from being checked.
export async function sweep(input: unknown, background: boolean) {
  const { mode, projects, plan: preview, expect } = sweepSchema.parse(input)
  if (preview && expect) throw new InputError("Choose either a preview or a reviewed sweep.")
  const data = board()
  const ids = new Set(projects ?? [...data.projects.map((p) => p.id), ...data.unavailable])
  const tickets = mode === "requests"
  if (tickets && !projects) for (const r of data.requests) ids.add(r.project)
  if (!ids.size) throw new InputError("Register a project first with qa project add PATH.")
  let items: Summary[] = []
  const skipped: Notice[] = []
  const blocked: Notice[] = []
  const choices: Choice[] = []
  for (const id of ids) {
    const p = data.projects.find((p) => p.id === id)
    const open = tickets ? data.requests.filter((r) => r.project === id) : []
    if (tickets && !open.length && p) {
      skipped.push({ id, reason: "No open requests." })
      continue
    }
    if (!p?.current || p.problem || p.active.length) {
      blocked.push({
        id,
        reason: p?.problem ?? (p?.active.length ? "Work already pending." : "Project unavailable."),
      })
      continue
    }
    const { commit } = p.current
    const add = (plan: WorkPlan, previous?: string, from?: string) => {
      if (commit !== plan.source.commit || p.profile !== plan.profile)
        throw new InputError("The project changed. Inspect it again.")
      choices.push({ plan, previous, from })
    }
    if (tickets) {
      for (const r of open) {
        try {
          if (r.profile !== p.profile) throw new InputError("The profile changed. Review coverage first.")
          if (r.challenge)
            throw new InputError([r.challenge.reason, r.challenge.repeat].filter(Boolean).join(" "))
          if (r.action === "assign" || r.action === "review" || r.action === "wait")
            throw new InputError(r.reason)
          if (r.commit === commit) {
            skipped.push({ id, previous: r.id, reason: "Already checked on this commit." })
            continue
          }
          if (!advances(project(id).root, r.commit, commit))
            throw new InputError(
              "The registered revision does not advance this request. Choose a revision manually.",
            )
          const prior = work(r.id)
          if (
            prior.integrity ||
            prior.results.some((c) => c.confirmation === "changed" || c.comparison === "uncertain")
          )
            throw new InputError("Review the earlier measurements before rechecking this request.")
          const { order } = revise(r.id, { ref: p.ref, criteria: prior.plan.order.criteria })
          add(planWork(order), r.id, r.commit)
        } catch (e) {
          blocked.push({ id, previous: r.id, reason: explain(e) })
        }
      }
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
      add(planWork({ project: id, checks }))
    } catch (e) {
      blocked.push({ id, reason: explain(e) })
    }
  }
  const plans = choices.map(({ plan, previous, from }) => ({
    project: plan.order.project,
    title: plan.title,
    previous,
    from,
    commit: plan.source.commit,
    against: plan.reference?.commit,
    checks: plan.checks.map((c) => c.id),
    budget: plan.order.budget,
    stamp: plan.stamp,
  }))
  const stamp = hash(JSON.stringify([mode, plans]))
  if (expect && expect !== stamp)
    throw new InputError("This sweep changed. Preview it again before submitting.")
  const admitted = new Set<string>()
  if (!preview)
    for (const { plan, previous } of choices) {
      try {
        const w = enqueue(plan, previous, admitted)
        admitted.add(w.id)
        items.push(summary(w))
      } catch (e) {
        blocked.push({ id: plan.order.project, previous, reason: explain(e) })
      }
    }
  if (items.length) await wake()
  if (!background && items.length)
    items = await finishBatch(items, summary, (entry, reason) =>
      blocked.push({ id: entry.project, previous: entry.previous, work: entry.id, reason }),
    )
  // An empty selection or a green subset cannot sign off a project whose
  // defaults are still failing. Re-read refs to catch movement while queued.
  const final = preview || background ? undefined : board()
  const status = final?.projects
    .filter((p) => ids.has(p.id))
    .map(({ id, current, verdict, missing, active }) => ({
      id,
      commit: current?.commit,
      verdict,
      missing,
      active,
    }))
  const remaining = tickets
    ? final?.requests
        .filter((r) => ids.has(r.project))
        .map(({ project, id, verdict, action }) => ({ project, id, verdict, action }))
    : undefined
  if (final)
    for (const id of ids) {
      if (
        tickets &&
        !data.requests.some((r) => r.project === id) &&
        !remaining?.some((r) => r.project === id)
      )
        continue
      const current = status!.find((p) => p.id === id)
      const original = data.projects.find((p) => p.id === id)
      const changed =
        !current?.commit ||
        current.commit !== original?.current?.commit ||
        original.profile !== final.projects.find((p) => p.id === id)?.profile
      if (changed && !blocked.some((b) => b.id === id))
        blocked.push({ id, reason: "Project changed or disappeared during the sweep." })
    }
  return {
    format: "qa.sweep/v1" as const,
    mode,
    preview: !!preview,
    stamp,
    plans,
    items,
    skipped,
    blocked,
    status,
    remaining,
  }
}
