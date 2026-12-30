import { z } from "zod"
import { InputError } from "../model.ts"
import { assessed } from "./artifacts.ts"
import { pinnedBase } from "./change-types.ts"
import { requests, work, reviewed, reviewContext } from "./store.ts"
import { acceptance } from "./summary.ts"
import { criterion, orderSchema, refName, type Work } from "./types.ts"

const changes = z.strictObject({
  criteria: z.array(criterion).min(1).max(40),
  ref: refName.optional(),
  against: refName.optional(),
  key: orderSchema.shape.key,
})

// Changing the mapping cannot remove a failed check from an open request.
// Keep its original text, order, scope and reference, with a new receipt.
export function revise(id: string, raw: unknown) {
  const prior = work(id)
  const { plan } = prior
  if (!prior.ended) throw new InputError("The original work is still in progress.")
  if (plan.source.patch || !plan.order.criteria)
    throw new InputError("Choose a committed request with acceptance criteria.")
  const input = changes.parse(raw)
  if (plan.reference && input.against && input.against !== plan.reference.commit)
    throw new InputError("Keep the original reference commit for this request. Omit against to reuse it.")
  if (
    plan.order.criteria.length !== input.criteria.length ||
    plan.order.criteria.some((c, i) => c.text !== input.criteria[i]!.text)
  )
    throw new InputError("Keep every original criterion in order. Change only the check assignments.")
  const order = orderSchema.parse({
    ...plan.order,
    ref: input.ref ?? plan.source.commit,
    against: input.against ?? plan.reference?.commit,
    since: pinnedBase(plan.changes),
    checks: plan.checks.map((c) => c.id),
    criteria: input.criteria,
    key: input.key,
  })
  return { order, previous: prior.id }
}

function inspect(group: Work[], read: (w: Work) => Work, context: ReturnType<typeof reviewContext>) {
  const w = reviewed(read(group[0]!), group.slice(1), context)
  const criteria = acceptance(w)!
  const open = criteria.filter((c) => c.outcome !== "pass")
  const conflict = w.concerns?.[0]
  if (w.verdict === "pass" && !open.length && !conflict) return
  const gaps = w.plan.gaps
  const action = !w.ended
    ? "wait"
    : conflict
      ? "review"
      : gaps.length
        ? "assign"
        : w.verdict === "fail"
          ? "fix"
          : w.verdict === "review"
            ? "review"
            : "inspect"
  const reason = !w.ended
    ? "Waiting for verification."
    : (conflict?.reason ??
      (gaps.length
        ? gaps.length + (gaps.length === 1 ? " criterion needs evidence." : " criteria need evidence.")
        : (w.error ??
          w.results.find((r) => r.outcome === "fail")?.reason ??
          w.results.find((r) => r.outcome !== "pass")?.reason ??
          (w.plan.changes?.review
            ? "Review the changed files and test selection."
            : "Review the unfinished checks."))))
  return {
    id: w.id,
    request: w.request ?? group.at(-1)!.id,
    previous: w.previous,
    title: w.plan.title,
    project: w.plan.order.project,
    name: w.plan.project,
    commit: w.plan.source.commit,
    profile: w.plan.profile,
    submitted: w.submitted,
    verdict: conflict ? ("review" as const) : w.verdict,
    action,
    reason,
    total: criteria.length,
    passed: criteria.length - open.length,
    open,
    conflict,
    attempts: group.length,
    view: "#projects/" + w.id,
  }
}

export function openRequests(project?: string, read = assessed, context = reviewContext()) {
  const items = requests(project)
  // Older receipts predate explicit request IDs. Follow their recorded
  // predecessor links so a retained retry remains visible after an upgrade.
  const roots = new Map<string, string>()
  for (const item of [...items].reverse()) {
    const parent = item.previous && roots.get(item.previous)
    roots.set(item.id, parent || item.request || item.id)
  }
  const groups = new Map<string, Work[]>()
  for (const item of items) {
    const id = roots.get(item.id)!
    const group = groups.get(id)
    if (!group && item.removed) continue
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return [...groups.values()].map((g) => inspect(g, read, context)).filter((r) => r !== undefined)
}
export type OpenRequest = ReturnType<typeof openRequests>[number]
