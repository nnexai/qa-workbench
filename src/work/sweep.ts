import { z } from "zod"
import { explain, InputError, key } from "../model.ts"
import { finishBatch } from "./batch-wait.ts"
import { wake } from "./dispatch.ts"
import { advances } from "./git.ts"
import { board, projectStatus } from "./insights.ts"
import { hash, planWork, project } from "./projects.ts"
import type { RepairedRequest } from "./repairs.ts"
import { revise } from "./requests.ts"
import { enqueue, reviewContext, work } from "./store.ts"
import { summary, type Summary, type WorkPlan } from "./types.ts"
import { projectUpdate, type UpdateHold, type UpdateScope } from "./updates.ts"

const sweepSchema = z.strictObject({
  mode: z.enum(["all", "missing", "attention", "requests", "updates"]).default("all"),
  projects: z.array(key).min(1).max(100).optional(),
  plan: z.boolean().optional(),
  expect: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
})
type Ticket = { previous?: string; repair?: RepairedRequest["repair"] }
type Notice = { id: string; reason: string; work?: string } & Ticket & Partial<UpdateScope>
type Choice = { plan: WorkPlan; from?: string; scope?: UpdateScope } & Ticket

// Changed files can select several long-running suites in one project.
// Leave space for a first pass and one repeat of the longest check. A
// linked request keeps the time limit its owner specified on intake.
function withUpdateBudget(plan: WorkPlan) {
  const limits = plan.checks.map((c) => c.timeout)
  const seconds = Math.min(14400, limits.reduce((a, b) => a + b, 0) + Math.max(...limits))
  // Re-plan so the execution budget is bound to the reviewed stamp.
  return seconds > plan.order.budget ? planWork({ ...plan.order, budget: seconds }) : plan
}

// A broken project must not prevent a second project from being checked.
export async function sweep(input: unknown, background: boolean) {
  const { mode, projects, plan: preview, expect } = sweepSchema.parse(input)
  if (preview && expect) throw new InputError("Choose either a preview or a reviewed sweep.")
  const context = reviewContext()
  const data = board(0, context)
  const ids = new Set(projects ?? [...data.projects.map((p) => p.id), ...data.unavailable])
  const updates = mode === "updates"
  const tickets = mode === "requests" || updates
  const requests = updates ? [...data.requests, ...data.repairs] : data.requests
  if (tickets && !projects) for (const r of requests) ids.add(r.project)
  if (!ids.size) throw new InputError("Register a project first with qa project add PATH.")
  let items: Summary[] = []
  const skipped: Notice[] = []
  const blocked: Notice[] = []
  const held: UpdateHold[] = []
  const choices: Choice[] = []
  for (const id of ids) {
    const p = data.projects.find((p) => p.id === id)
    const linked = tickets ? requests.filter((r) => r.project === id) : []
    if (mode === "requests" && !linked.length && p) {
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
    const add = (plan: WorkPlan, source: Omit<Choice, "plan"> = {}) => {
      if (commit !== plan.source.commit || p.profile !== plan.profile)
        throw new InputError("The project changed. Inspect it again.")
      choices.push({ plan, ...source })
    }
    if (updates) {
      try {
        const next = projectUpdate(p, context)
        if ("held" in next) held.push(next.held)
        else if ("skipped" in next) skipped.push(next.skipped)
        else add(withUpdateBudget(next.plan), { scope: next.scope })
      } catch (e) {
        blocked.push({ id, reason: explain(e) })
      }
    }
    if (tickets) {
      for (const r of linked) {
        const repair = "repair" in r ? r.repair : undefined
        const ticket = { previous: r.id, repair }
        try {
          if (r.profile !== p.profile) throw new InputError("The profile changed. Review coverage first.")
          if ("action" in r) {
            if (r.challenge)
              throw new InputError([r.challenge.reason, r.challenge.repeat].filter(Boolean).join(" "))
            if (r.action === "assign" || r.action === "review" || r.action === "wait")
              throw new InputError(r.reason)
          }
          if (r.commit === commit) {
            if (updates && "action" in r) {
              // A green independent pass cannot restore this request's
              // missing evidence. Keep its unresolved result in the preview.
              if (!held.some((h) => h.work === r.id))
                held.push({
                  id,
                  commit,
                  work: r.id,
                  origin: "request",
                  request: r.request,
                  verdict: r.verdict === "fail" ? "fail" : "inconclusive",
                  reason: r.reason,
                })
            } else skipped.push({ id, ...ticket, reason: "Already checked on this commit." })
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
          // A repair's first follow-up pins the last known pass when the
          // ticket did not already have a comparison. Retain it on repeats.
          const { order } = revise(r.id, {
            ref: p.ref,
            criteria: prior.plan.order.criteria,
            against: prior.plan.reference?.commit ?? (repair ? r.commit : undefined),
          })
          add(planWork(order), { ...ticket, from: r.commit })
        } catch (e) {
          blocked.push({ id, ...ticket, reason: explain(e) })
        }
      }
      continue
    }
    const checks = mode === "missing" ? p.missing : mode === "attention" ? p.attention : p.defaults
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
  const plans = choices.map(({ plan, previous, from, scope, repair }) => ({
    project: plan.order.project,
    title: plan.title,
    previous,
    repair,
    from,
    commit: plan.source.commit,
    against: plan.reference?.commit,
    checks: plan.checks.map((c) => c.id),
    budget: plan.order.budget,
    stamp: plan.stamp,
    changes: plan.changes,
    ...scope,
  }))
  const stamp = hash(JSON.stringify(updates ? [mode, plans, skipped, held, blocked] : [mode, plans]))
  if (expect && expect !== stamp)
    throw new InputError("This sweep changed. Preview it again before submitting.")
  const admitted = new Set<string>()
  if (!preview)
    for (const { plan, previous, repair } of choices) {
      try {
        const w = enqueue(plan, previous, admitted)
        admitted.add(w.id)
        items.push(summary(w))
      } catch (e) {
        blocked.push({ id: plan.order.project, previous, repair, reason: explain(e) })
      }
    }
  if (items.length) await wake()
  if (!background && items.length)
    items = await finishBatch(items, summary, (entry, reason) =>
      blocked.push({ id: entry.project, previous: entry.previous, work: entry.id, reason }),
    )
  // An empty selection or a green subset cannot sign off a project whose
  // defaults are still failing. Re-read refs to catch movement while queued.
  const finalContext = reviewContext()
  const final = preview || background ? undefined : board(0, finalContext)
  const status = final?.projects.filter((p) => ids.has(p.id)).map(projectStatus)
  const remaining = tickets
    ? final?.requests
        .filter((r) => ids.has(r.project))
        .map(({ project, id, verdict, action }) => ({ project, id, verdict, action }))
    : undefined
  if (final)
    for (const id of ids) {
      if (
        mode === "requests" &&
        !data.requests.some((r) => r.project === id) &&
        !remaining?.some((r) => r.project === id)
      )
        continue
      const latest = final.projects.find((p) => p.id === id)
      const original = data.projects.find((p) => p.id === id)
      const changed =
        !latest?.current ||
        latest.current.commit !== original?.current?.commit ||
        original.profile !== latest.profile
      if (changed && !blocked.some((b) => b.id === id))
        blocked.push({ id, reason: "Project changed or disappeared during the sweep." })
      if (updates && !changed && !blocked.some((b) => b.id === id && !b.previous)) {
        try {
          const next = projectUpdate(latest, finalContext)
          if ("plan" in next)
            blocked.push({ id, reason: "The evidence changed during the sweep. Preview the updates again." })
          else if (
            "held" in next &&
            !held.some((h) => h.work === next.held.work) &&
            !items.some((w) => w.id === next.held.work && w.verdict === next.held.verdict)
          )
            held.push(next.held)
        } catch (e) {
          blocked.push({ id, reason: explain(e) })
        }
      }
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
    held: updates ? held : undefined,
    status,
    remaining,
  }
}
