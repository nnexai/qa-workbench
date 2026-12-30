import { z } from "zod"
import { InputError, explain, key } from "../model.ts"
import { finishBatch } from "./batch-wait.ts"
import { controlResult } from "./control-result.ts"
import { wake } from "./dispatch.ts"
import { controlPatch, source } from "./git.ts"
import { fingerprint, hash, prepareWork, project, projectList } from "./projects.ts"
import { enqueue, pending, projectHistory, work } from "./store.ts"
import type { Control, ControlPlan, Project, Work, WorkPlan } from "./types.ts"

export function describeControl(c: Control): ControlPlan {
  return {
    id: c.id,
    title: c.title,
    check: c.check,
    failure: c.failure,
    fingerprint: hash(JSON.stringify(c)),
  }
}

// Use the very same one-file experiment for an independent calibration and
// for a challenge inside a combined verification. Only the installed
// substitution can supply patch bytes.
export function prepareControl(p: Project, commit: string, c: Control) {
  const check = p.profile.checks.find((t) => t.id === c.check)!
  const patch = controlPatch(p.root, commit, c)
  const { plan } = prepareWork(
    { project: p.id, ref: commit, checks: [c.check], title: c.title, budget: check.timeout * 3 + 30 },
    patch,
  )
  if (
    plan.source.commit !== commit ||
    plan.profile !== fingerprint(p) ||
    !plan.source.patch ||
    plan.source.patch.files !== 1
  )
    throw new InputError("Project changed. Inspect it again.")
  plan.control = describeControl(c)
  plan.stamp = hash(JSON.stringify([plan.stamp, plan.control]))
  return { plan, bytes: patch.bytes }
}

export function sensitivities(p: Project, commit: string, history: Work[]) {
  const profile = fingerprint(p)
  return (p.profile.controls ?? []).map((c) => {
    const tracked = describeControl(c)
    const previous = history.find((w) => w.plan.control?.id === c.id && w.verdict !== "cancelled")
    const current = history.find(
      (w) =>
        w.plan.control?.fingerprint === tracked.fingerprint &&
        w.plan.profile === profile &&
        w.plan.source.commit === commit &&
        w.verdict !== "cancelled",
    )
    if (current) {
      const w = work(current.id)
      return { ...controlResult(w)!, work: w.id, commit }
    }
    return {
      ...tracked,
      state: "untested" as const,
      work: previous?.id,
      commit: previous?.plan.source.commit,
      reason: previous
        ? "The earlier result used another commit, profile or fault."
        : "No measurement of this fault yet.",
    }
  })
}

const input = z.strictObject({
  project: key.optional(),
  controls: z
    .array(key)
    .min(1)
    .max(40)
    .refine((ids) => new Set(ids).size === ids.length, "Select a control only once.")
    .optional(),
  again: z.boolean().optional(),
  plan: z.boolean().optional(),
  expect: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
})
type Target = { project: string; control?: string; work?: string; reason: string }
function item(w: Work) {
  return {
    id: w.id,
    project: w.plan.order.project,
    commit: w.plan.source.commit,
    verdict: w.verdict,
    view: "#projects/" + w.id,
    calibration: controlResult(w)!,
  }
}

function currentTargets(id: string) {
  const p = project(id)
  return {
    commit: source(p.root, p.ref).commit,
    profile: fingerprint(p),
    controls: new Map(p.profile.controls?.map((c) => [c.id, describeControl(c).fingerprint])),
  }
}

// Calibration can select only registered literal substitutions. Its patch,
// reference and exact failure target are generated together by the bench.
export async function calibrate(raw: unknown, background = false) {
  const args = input.parse(raw)
  if (args.plan && args.expect) throw new InputError("Choose either a preview or a reviewed calibration.")
  if (args.controls && !args.project)
    throw new InputError("Choose a project when selecting individual controls.")
  const found = projectList()
  const ids = args.project ? [args.project] : [...found.projects.map((p) => p.id), ...found.unavailable]
  if (!ids.length) throw new InputError("Register a project first with qa project add PATH.")
  const active = new Set(pending().map((w) => w.project))
  const blocked: Target[] = []
  const skipped: Target[] = []
  let retained: ReturnType<typeof item>[] = []
  const selected: { plan: WorkPlan; bytes: Buffer }[] = []
  for (const id of ids) {
    try {
      const p = project(id)
      const controls = p.profile.controls ?? []
      if (!controls.length) {
        if (args.project) throw new InputError("No controls are registered for this project.")
        skipped.push({ project: id, reason: "No controls registered." })
        continue
      }
      if (args.controls?.some((id) => !controls.some((c) => c.id === id)))
        throw new InputError("Choose only registered controls.")
      if (active.has(id)) throw new InputError("Work already pending.")
      const base = source(p.root, p.ref)
      const measured = sensitivities(p, base.commit, projectHistory(id))
      for (const c of controls) {
        if (args.controls && !args.controls.includes(c.id)) continue
        try {
          const prior = measured.find((r) => r.id === c.id)
          if (!args.again && prior?.state === "caught") {
            const verified = item(work(prior.work!))
            if (verified.calibration.state === "caught") {
              retained.push(verified)
              continue
            }
          }
          if (selected.length >= 100) throw new InputError("Choose up to 100 controls at once.")
          selected.push(prepareControl(p, base.commit, c))
        } catch (e) {
          blocked.push({ project: id, control: c.id, reason: explain(e) })
        }
      }
    } catch (e) {
      blocked.push({ project: id, reason: explain(e) })
    }
  }
  const plans = selected.map(({ plan }) => ({
    project: plan.order.project,
    commit: plan.source.commit,
    budget: plan.order.budget,
    patch: plan.source.patch!.sha256,
    control: plan.control!,
    stamp: plan.stamp,
  }))
  const stamp = hash(JSON.stringify({ plans, retained: retained.map((w) => w.id), blocked, skipped }))
  if (args.expect && args.expect !== stamp)
    throw new InputError("This calibration changed. Preview the controls again before submitting.")
  let items: ReturnType<typeof item>[] = []
  const admitted = new Set<string>()
  if (!args.plan) {
    for (const { plan, bytes } of selected) {
      try {
        const w = enqueue(plan, undefined, admitted, bytes)
        admitted.add(w.id)
        items.push(item(w))
      } catch (e) {
        blocked.push({ project: plan.order.project, control: plan.control!.id, reason: explain(e) })
      }
    }
    if (items.length) await wake()
    if (!background) {
      const kept = new Set(retained.map((w) => w.id))
      const current = new Map<string, ReturnType<typeof currentTargets>>()
      const checked = await finishBatch(
        [...items, ...retained],
        (w) => {
          const result = item(w)
          const { project, calibration } = result
          if (kept.has(w.id) && calibration.state !== "caught") throw new InputError(calibration.reason)
          if (calibration.state === "cancelled") return result
          const target = current.get(project) ?? currentTargets(project)
          current.set(project, target)
          if (
            target.commit !== result.commit ||
            target.profile !== w.plan.profile ||
            target.controls.get(calibration.id) !== calibration.fingerprint
          )
            throw new InputError(
              "The project or control changed during calibration. Review the current target.",
            )
          return result
        },
        (w, reason) => blocked.push({ project: w.project, control: w.calibration.id, work: w.id, reason }),
      )
      items = checked.filter((w) => !kept.has(w.id))
      retained = checked.filter((w) => kept.has(w.id))
    }
  }
  const results = [...retained, ...items]
  const caught = results.filter((w) => w.calibration.state === "caught").length
  const total = results.length + blocked.length + (args.plan ? plans.length : 0)
  return {
    format: "qa.calibration/v1" as const,
    preview: !!args.plan,
    stamp,
    plans,
    items,
    retained,
    blocked,
    skipped,
    caught,
    total,
  }
}
export type Calibration = Awaited<ReturnType<typeof calibrate>>
