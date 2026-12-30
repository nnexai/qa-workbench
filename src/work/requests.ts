import { z } from "zod"
import { InputError } from "../model.ts"
import { assessed } from "./artifacts.ts"
import { pinnedBase } from "./change-types.ts"
import { assignmentHold, qualification } from "./qualification.ts"
import { requests, work, reviewed, reviewContext, latestLinked, redelivery } from "./store.ts"
import { acceptance } from "./summary.ts"
import { suggestions } from "./proposal.ts"
import { repairedRequest } from "./repairs.ts"
import { criterion, links, orderSchema, refName, type Work } from "./types.ts"

const changes = z.strictObject({
  criteria: z.array(criterion).min(1).max(40),
  ref: refName.optional(),
  against: refName.optional(),
  key: orderSchema.shape.key,
})

// Changing the mapping cannot remove a failed check from an open request.
// Keep its original text, order, scope and reference, with a new receipt.
export function revise(id: string, raw: unknown) {
  return reviseRequest(work(id), raw)
}

// The compact CLI form is additive. Bind the ordinal to the selected
// receipt once, including when the caller uses "latest".
export function assign(id: string, additions: string[]) {
  const prior = work(id)
  const criteria = structuredClone(prior.plan.order.criteria)
  if (!criteria) throw new InputError("Choose a committed request with acceptance criteria.")
  let changed = false
  for (const pair of additions) {
    const match = /^([1-9][0-9]?)=(.+)$/.exec(pair)
    if (!match || !links.safeParse([match[2]]).success)
      throw new InputError("Assign numbered criteria with --assign 1=check,2=check/case.")
    const target = criteria[Number(match[1]) - 1]
    if (!target) throw new InputError("No criterion " + match[1] + " on this request.")
    const check = match[2]!
    if (target.checks?.includes(check)) continue
    target.checks = [...(target.checks ?? []), check]
    changed = true
  }
  if (!changed) throw new InputError("Those checks are already assigned. Use retry to rerun this request.")
  return reviseRequest(prior, { criteria })
}

function reviseRequest(prior: Work, raw: unknown) {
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
  if (prior.request && prior.verdict !== "cancelled" && !redelivery(order, prior.id)) {
    const latest = latestLinked(prior.id)
    if (latest.id !== prior.id)
      throw new InputError("A newer follow-up exists. Revise " + latest.id + " instead.")
  }
  return { order, previous: prior.id }
}

function inspect(group: Work[], read: (w: Work) => Work, context: ReturnType<typeof reviewContext>) {
  const w = reviewed(read(group[0]!), group.slice(1), context)
  const held = qualification(group, w.plan.profile)
  const challenge = held.values().next().value
  const criteria = acceptance(w)!.map((c) =>
    c.outcome === "pass" && assignmentHold(held, c.checks) ? { ...c, outcome: "review" as const } : c,
  )
  const open = criteria.filter((c) => c.outcome !== "pass")
  const conflict = w.concerns?.[0]
  if (w.verdict === "pass" && !open.length && !conflict && !challenge) return
  const pending = !w.ended || challenge?.pending
  const gaps = w.plan.gaps
  const action = pending
    ? "wait"
    : conflict || (challenge && w.verdict === "pass")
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
      (w.verdict === "pass" ? challenge?.reason : undefined) ??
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
    verdict: conflict || (challenge && w.verdict === "pass") ? ("review" as const) : w.verdict,
    action,
    ...(action === "fix" && !challenge ? suggestions(w, group, context.history(w.plan.order.project)) : {}),
    reason,
    total: criteria.length,
    passed: criteria.length - open.length,
    open,
    conflict,
    challenge,
    attempts: group.length,
    view: "#projects/" + w.id,
  }
}

export function requestStatus(project?: string, read = assessed, context = reviewContext()) {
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
  const pending = [],
    repairs = []
  for (const group of groups.values()) {
    const r = inspect(group, read, context)
    if (r) pending.push(r)
    else {
      const fixed = repairedRequest(group, read)
      if (fixed) repairs.push(fixed)
    }
  }
  return { requests: pending, repairs }
}
export function openRequests(project?: string, read = assessed, context = reviewContext()) {
  return requestStatus(project, read, context).requests
}
export type OpenRequest = ReturnType<typeof openRequests>[number]
