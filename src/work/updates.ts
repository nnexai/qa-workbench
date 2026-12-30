import { InputError } from "../model.ts"
import { pinnedBase } from "./change-types.ts"
import type { ProjectStatus } from "./insights.ts"
import { planWork } from "./projects.ts"
import { qualification } from "./qualification.ts"
import { forSignoff, type reviewContext } from "./store.ts"
import type { Work, WorkPlan } from "./types.ts"

export type UpdateScope = {
  origin: "baseline" | "range"
  anchor?: { work: string; commit: string }
  rechecks?: string[]
}
export type UpdateHold = (UpdateScope | { origin: "request"; request: string }) & {
  id: string
  work: string
  commit: string
  verdict: "fail" | "review" | "inconclusive"
  reason: string
  changes?: WorkPlan["changes"]
}
type Decision =
  | { scope: UpdateScope; plan: WorkPlan }
  | { held: UpdateHold }
  | { skipped: UpdateScope & { id: string; work: string; reason: string } }
type Context = ReturnType<typeof reviewContext>

function covers(w: Work, ids: string[]) {
  return ids.every((id) => w.plan.checks.some((c) => c.id === id))
}

function sameOrigin(w: Work, original: Work) {
  return (
    w.plan.source.commit === original.plan.source.commit &&
    pinnedBase(w.plan.changes) === pinnedBase(original.plan.changes)
  )
}

// Only an ordinary, complete project scope can start a range. A ticket,
// patch trial or isolated rerun has different obligations and its own history.
function candidate(w: Work, p: ProjectStatus) {
  return (
    w.plan.profile === p.profile &&
    w.ended &&
    !w.stopped &&
    !w.removed &&
    w.verdict !== "cancelled" &&
    !w.plan.source.patch &&
    !w.plan.control &&
    !w.plan.trial &&
    !w.plan.isolation &&
    !w.request &&
    !w.plan.order.criteria &&
    covers(w, p.defaults)
  )
}

function hold(p: ProjectStatus, scope: UpdateScope, w: Work): UpdateHold {
  return {
    ...scope,
    id: p.id,
    work: w.id,
    commit: w.plan.source.commit,
    changes: w.plan.changes,
    verdict: w.verdict === "fail" || w.verdict === "inconclusive" ? w.verdict : "review",
    reason:
      w.concerns?.[0]?.reason ??
      w.error ??
      w.results.find((r) => r.outcome !== "pass")?.reason ??
      "Review the changed files and test selection.",
  }
}

// When an earlier receipt was removed, a surviving --since range can still
// name its origin. A plain pass partway through that range cannot replace it.
function startingPoint(id: string, runs: Work[], context: Context) {
  const first = runs[0]!.plan
  let start = first.changes?.from === "since" ? first.changes.base! : first.source.commit
  // An unsuccessful first measurement can deliberately carry its parent
  // range forward. The parent itself needed no earlier receipt.
  const known = new Set(
    runs
      .filter((w) => w.plan.source.commit === start && w.plan.changes?.from !== "since")
      .map((w) => w.plan.changes?.base),
  )
  for (const { plan } of runs) {
    const c = plan.changes
    if (c?.from !== "since" || !c.base || c.base === start) continue
    if (!known.has(c.base) && context.later(id, c.base, start)) start = c.base
  }
  const at = runs.filter((w) => w.plan.source.commit === start && w.plan.changes?.from !== "since")
  // Prefer an explicitly reviewed range to an unscoped pass on the same tip.
  const initial = at.find((w) => w.plan.changes?.review) ?? at.find((w) => w.plan.changes) ?? at[0]
  const seed =
    initial &&
    runs.slice(runs.indexOf(initial)).find(
      (w) =>
        sameOrigin(w, initial) &&
        covers(
          w,
          initial.plan.checks.map((c) => c.id),
        ) &&
        !context.observe(w).integrity,
    )
  if (!seed)
    throw new InputError(
      "Missing baseline evidence. Measure the original project scope at " + start + " first.",
    )
  return seed
}

// Reconstruct progress from receipts, not from a mutable last-run pointer.
// An ordinary pass at B or a B→C diff cannot close a missing A→B interval.
export function projectUpdate(p: ProjectStatus, context: Context): Decision {
  const head = p.current!.commit
  const history = context.history(p.id)
  const runs = history.filter((w) => candidate(w, p))
  // Only complete project scopes can advance progress. A narrower challenge
  // can still reveal a missed fault or prove recovery from a retained miss.
  const challenges = history.filter(
    (w) => w.challenge && !w.request && !w.plan.order.criteria && w.verdict !== "cancelled",
  )
  for (const [id, hold] of qualification(challenges, p.profile!, head)) {
    if (hold.commit && hold.commit !== head && !context.later(p.id, hold.commit, head))
      throw new InputError(
        hold.reason + " Recheck " + id + " on a revision containing " + hold.commit.slice(0, 10) + ".",
      )
    const check = p.checks.find((c) => c.id === id)
    // The failed product must be measurable before its fault can be tried.
    if (hold.productFailed && (check?.outcome ?? check?.earlier?.outcome) === "fail") continue
    if (hold.control) {
      if (!p.controls.some((c) => c.id === hold.control && c.check === id))
        throw new InputError("Restore control " + hold.control + " for " + id + " and recheck it. " + hold.reason)
      const reason = hold.productFailed
        ? "A product failure prevented testing control " + hold.control + "."
        : hold.reason
      throw new InputError(reason + " · qa verify " + p.id + " --checks " + id + " --challenge")
    }
    throw new InputError([hold.reason, hold.repeat].filter(Boolean).join(" "))
  }
  runs.reverse()
  const check = (w: Work) => forSignoff(context.observe(w), context)
  const checks = new Set([...p.defaults, ...p.attention])
  const rechecks = p.attention.filter((id) => !p.defaults.includes(id))
  const plan = (scope: UpdateScope, since?: string) => ({
    scope: rechecks.length ? { ...scope, rechecks } : scope,
    plan: planWork({ project: p.id, checks: [...checks], ...(since ? { since } : { affected: true }) }),
  })
  if (!runs.length) return plan({ origin: "baseline" })

  const seed = startingPoint(p.id, runs, context)
  let anchor = check(seed)
  let current = anchor.plan.source.commit === head ? anchor : undefined
  // A measured failure may be the first observation. Keep its original
  // parent range and repeat all its checks. Never widen silently to :empty.
  let baseline = anchor.verdict !== "pass"
  let base = (baseline && anchor.plan.changes?.base) || anchor.plan.source.commit
  const snapshot = anchor.plan.changes?.review && !anchor.plan.changes.base
  for (const w of runs.slice(runs.indexOf(seed) + 1)) {
    const commit = w.plan.source.commit
    const repeat = baseline && sameOrigin(w, seed)
    const matches = baseline && snapshot ? w.plan.changes?.from === "snapshot" : w.plan.changes?.base === base
    if (
      !(repeat || matches) ||
      (baseline &&
        !covers(
          w,
          anchor.plan.checks.map((c) => c.id),
        ))
    )
      continue
    if (commit !== anchor.plan.source.commit && !context.later(p.id, anchor.plan.source.commit, commit))
      continue
    const observed = check(w)
    if (commit === head) current = observed
    if (observed.verdict !== "pass") continue
    anchor = observed
    base = commit
    baseline = false
  }
  if (baseline && snapshot && !current)
    throw new InputError("The initial snapshot needs review. Verify the full scope explicitly.")
  const scope: UpdateScope = {
    origin: baseline ? "baseline" : "range",
    anchor: { work: anchor.id, commit: anchor.plan.source.commit },
  }
  if (head !== anchor.plan.source.commit && !context.later(p.id, anchor.plan.source.commit, head))
    throw new InputError("The current revision does not advance the baseline. Check the Git history.")
  if (baseline) for (const c of anchor.plan.checks) checks.add(c.id)
  if (current && !current.integrity && !p.checks.some((c) => !c.outcome && c.lesson?.kind === "stale")) {
    if (current.verdict !== "pass") return { held: hold(p, scope, current) }
    const issue = p.checks.find((c) => c.work && c.outcome === p.verdict && c.outcome !== "pass")
    if (issue && p.verdict !== "untested" && p.verdict !== "pass")
      return {
        held: {
          ...scope,
          id: p.id,
          commit: head,
          work: issue.work!,
          verdict: p.verdict,
          reason: issue.lesson?.title ?? issue.title,
        },
      }
    return { skipped: { ...scope, id: p.id, work: current.id, reason: "Already measured on this commit." } }
  }
  return plan(scope, base)
}
