import { checkChallenge } from "../verify/challenge.ts"
import { record } from "../verify/records.ts"
import { assessed } from "./artifacts.ts"
import { describeControl } from "./calibrate.ts"
import { controlResult } from "./control-result.ts"
import { source } from "./git.ts"
import { ancestry } from "./history.ts"
import { work } from "./store.ts"
import type { Project, Work } from "./types.ts"

type Hold = {
  verification?: string
  commit?: string
  control?: string
  work?: string
  reason: string
  view?: string
  repeat?: string
  pending?: true
  productFailed?: true
}

type Recovered = (check: string, control?: string) => boolean

// A clean product measurement can be correct even if the test missed a
// deliberate defect. Recheck that separate proof before teaching another
// ticket its assignments or considering a challenged request complete.
function inspect(
  original: Work,
  checks: string[],
  held: Map<string, Hold>,
  scopeCaught: boolean,
  recovered?: Recovered,
) {
  const { verification } = original.challenge!
  const origin = recovered ? { verification, commit: original.plan.source.commit } : { verification }
  const view = "#projects/verify/" + verification
  function all(reason: string, extra?: Partial<Hold>) {
    for (const id of checks) if (!recovered?.(id)) held.set(id, { ...origin, reason, ...extra })
  }
  try {
    if (original.removed && !recovered)
      return all("The product measurement was removed. Run a fresh challenge.")
    const { progress, result } = record(verification)
    if (!progress.ended) return all("Waiting for the deliberate fault checks.", { view, pending: true })
    const i = result?.items.findIndex((t) => t.work === original.id) ?? -1
    const target = result?.items[i]
    const c = target?.challenge
    if (
      !target ||
      (!target.proof && !recovered) ||
      !c ||
      c.profile !== original.plan.profile ||
      target.commit !== original.plan.source.commit
    )
      return all("The requested challenge is incomplete. Review the original verification.", { view })
    if (!c.faults.length) {
      // Only a formerly empty challenge can be satisfied by testing one
      // original check and leaving its uncovered companions informational.
      if (scopeCaught) return
      return all(
        "No control applied. Install a control for a named test in this scope and run a fresh challenge · " +
          checks.join(", "),
        { view },
      )
    }
    // Keep recovery tied to the missed control while its identity survives.
    // A catch of another fault on the same check cannot erase that miss.
    const needed = c.faults.filter((f) => checks.includes(f.check) && !recovered?.(f.check, f.id))
    if (recovered && !needed.length) return
    if (original.removed || !target.proof) {
      const reason = original.removed ? "The product measurement was removed." : "The product proof is missing."
      for (const f of needed) held.set(f.check, { ...origin, control: f.id, reason })
      return
    }
    const clean = assessed(original)
    checkChallenge(c, clean, i, true)
    for (const check of checks) {
      const trials = needed.filter((f) => f.check === check)
      const fault = trials.find((f) => f.state !== "caught" || !f.proof)
      if (!fault && (recovered || trials.length)) continue
      const productFailed =
        recovered &&
        !clean.integrity &&
        clean.results.some((r) => r.id === check && r.outcome === "fail") &&
        trials.every((f) => f.state === "blocked" && !f.work)
      held.set(check, {
        ...origin,
        view,
        control: recovered ? fault?.id : undefined,
        productFailed: productFailed ? true : undefined,
        repeat: progress.repeatable ? "qa verify --repeat " + verification : undefined,
        reason: !fault
          ? "No deliberate fault tested this check. Review the challenge."
          : fault.state === "missed"
            ? "The check missed a deliberate fault · " + fault.title
            : "Review the deliberate fault · " + fault.title + ". " + fault.reason,
      })
    }
    return needed
  } catch {
    // Removing a combined report or damaging evidence cannot promote an
    // unsupported assignment to a verified precedent.
    all("The challenge proof is unavailable. Submit a fresh verification with deliberate faults.")
  }
}

// Newest first. A plain pass cannot settle a missed challenge. A fresh
// challenge can release one check without changing the others. Testing
// an older or unrelated branch cannot clear a later missed defect.
// Project updates supply the current tip and can mix separately chosen
// controls. Linked repeats normally pin the original control selection.
export function qualification(history: Work[], profile: string, tip?: string) {
  const passed = new Map<string, { commit: string; control: string; request?: string }[]>()
  const later = ancestry()
  const held = new Map<string, Hold>()
  for (const w of history) {
    if (!w.challenge || w.plan.profile !== profile) continue
    const commit = w.plan.source.commit
    const recovered = (check: string, control?: string, request?: string) =>
      !!passed.get(check)?.some(
        (p) =>
          (!request || p.request === request) &&
          (!control || p.control === control) &&
          (p.commit === commit || later(w.plan.order.project, commit, p.commit)),
      )
    const checks = w.challenge.checks.filter(
      (id) => (!held.has(id) || held.get(id)?.productFailed) && (tip !== undefined || !recovered(id)),
    )
    if (!checks.length) continue
    const scopeCaught =
      !!(tip || w.request) && w.challenge.checks.some((id) => recovered(id, undefined, w.request))
    const faults = inspect(w, checks, held, scopeCaught, tip ? recovered : undefined)
    if (!faults || (tip && commit !== tip && !later(w.plan.order.project, commit, tip))) continue
    for (const f of faults) {
      if (f.state !== "caught" || !f.proof) continue
      const seen = passed.get(f.check) ?? []
      seen.push({ commit, control: f.id, request: w.request })
      passed.set(f.check, seen)
    }
  }
  return held
}

// Independent calibrations affect only new automatic assignments. They cannot
// reopen an ordinary ticket or satisfy a challenge explicitly requested there.
export function assignmentQualifications(history: Work[], profile: string, p: Project, ref = p.ref) {
  const held = qualification(history, profile)
  const controls = new Map(p.profile.controls?.map((c) => [c.id, describeControl(c)]))
  const later = ancestry()
  const includes = (a: string, b: string) => a === b || later(p.id, a, b)
  type Miss = {
    control: NonNullable<Work["withdrawnControl"]>
    commit: string
    work?: string
    state: "missed" | "different" | "removed"
  }
  let head: string | undefined
  function inHistory(commit: string) {
    try {
      head ??= source(p.root, ref).commit
      return !!head && includes(commit, head)
    } catch {
      head = ""
      return false
    }
  }
  let pending: Miss[] = []
  for (const w of history.toReversed()) {
    const c = w.plan.control ?? w.withdrawnControl
    if (!c || w.plan.profile !== profile || held.has(c.check)) continue
    const commit = w.plan.source.commit
    const state = w.withdrawnControl ? "removed" : controlResult(w)?.state
    if (state === "missed" || state === "different" || state === "removed") {
      pending.push({ control: c, commit, work: w.removed ? undefined : w.id, state })
      continue
    }
    if (state !== "caught" || controls.get(c.id)?.fingerprint !== c.fingerprint) continue
    const clears = (m: Miss) =>
      m.control.id === c.id && m.control.check === c.check && includes(m.commit, commit)
    if (!pending.some(clears) || !inHistory(commit)) continue
    try {
      // Only a verified later catch on the path to this draft can clear a miss.
      if (controlResult(work(w.id))?.state === "caught") pending = pending.filter((m) => !clears(m))
    } catch {
      // A missing receipt cannot establish recovery.
    }
  }
  for (const m of pending.reverse()) {
    const { id, check } = m.control
    if (held.has(check)) continue
    const at = m.commit.slice(0, 10)
    const installed = controls.get(id)?.check === check
    const reachable = installed && inHistory(m.commit)
    const reason =
      m.state === "missed"
        ? `Check ${check} missed a deliberate fault at ${at}.`
        : m.state === "different"
          ? `Check ${check} did not isolate the expected failure at ${at}.`
          : `A failed calibration of ${check} at ${at} was removed.`
    const action = !installed
      ? `Restore and recheck control ${id}.`
      : !reachable
        ? `Recheck control ${id} on a revision containing ${at}.`
        : `Recheck control ${id} before reuse.`
    held.set(check, {
      control: id,
      work: m.work,
      view: m.work && "#projects/" + m.work,
      repeat: reachable && ref === p.ref ? `qa work calibrate ${p.id} --controls ${id} --again` : undefined,
      reason: reason + " " + action,
    })
  }
  return held
}

export function assignmentHold(held: Map<string, Hold>, links?: string[]) {
  for (const link of links ?? []) {
    const hold = held.get(link.split("/")[0]!)
    if (hold) return hold
  }
}
