import { InputError, explain } from "../model.ts"
import { auditEvidence } from "../work/artifacts.ts"
import { describeControl, prepareControl } from "../work/calibrate.ts"
import { controlResult } from "../work/control-result.ts"
import { sameReplay } from "../work/replay.ts"
import { wait } from "../work/dispatch.ts"
import { fingerprint, hash, project } from "../work/projects.ts"
import { enqueue, stopWork, work } from "../work/store.ts"
import type { Project, Work, WorkPlan } from "../work/types.ts"
import type { Challenge } from "./challenge-types.ts"
import { controlFolder } from "./challenge-types.ts"

type Fault = Challenge["faults"][number]
type Planned = Pick<Fault, "id" | "check" | "title" | "fingerprint" | "patch"> & {
  stamp?: string
  budget?: number
  blocked?: string
}
export type ChallengePlan = { identity: string; faults: Planned[]; uncovered: string[] }
export type Challenging = { id: string; trial: number; total: number; work?: string }

export function controlIdentity(p: Project) {
  return hash(JSON.stringify(p.profile.controls ?? []))
}

function sameProfile(plan: WorkPlan, expected?: string) {
  const p = project(plan.order.project)
  if (fingerprint(p) !== plan.profile || (expected && controlIdentity(p) !== expected))
    throw new InputError("The installed checks or deliberate faults changed. Review a new selection.")
  return p
}

export function previewChallenge(plan: WorkPlan, expected?: string): ChallengePlan {
  if (plan.source.patch)
    throw new InputError("Challenge the tests on a commit separately from a private patch.")
  const p = sameProfile(plan, expected)
  const checks = plan.checks.map((c) => c.id)
  const faults = (p.profile.controls ?? [])
    .filter((c) => checks.includes(c.check))
    .map((c) => {
      const { id, check, title, fingerprint } = describeControl(c)
      const fields = { id, check, title, fingerprint }
      try {
        const { plan: trial } = prepareControl(p, plan.source.commit, c)
        return {
          ...fields,
          patch: trial.source.patch!.sha256,
          budget: trial.order.budget,
          stamp: trial.stamp!,
        }
      } catch (e) {
        return { ...fields, blocked: explain(e) }
      }
    })
  return {
    identity: controlIdentity(p),
    faults,
    uncovered: checks.filter((id) => !faults.some((c) => c.check === id)),
  }
}

// A challenge always runs fresh. Never discard an earlier missed fault just
// because some historical version of the check caught it.
export async function challenge(
  original: Work,
  planned: ChallengePlan,
  progress: (p: Challenging) => void,
  signal?: AbortSignal,
) {
  const faults: Fault[] = []
  const { plan } = original
  for (const [index, entry] of planned.faults.entries()) {
    const { id, check, title, fingerprint, patch } = entry
    const fault: Fault = {
      id,
      check,
      title,
      fingerprint,
      patch,
      state: "blocked",
      reason: "The original check must pass before testing a deliberate fault.",
    }
    faults.push(fault)
    if (signal?.aborted || original.verdict === "cancelled" || faults.some((f) => f.state === "cancelled")) {
      fault.state = "cancelled"
      fault.reason = "Stopped before this fault was tested."
      continue
    }
    if (entry.blocked) {
      fault.reason = entry.blocked
      continue
    }
    const clean = original.results.find((r) => r.id === check)
    if (original.integrity || clean?.outcome !== "pass" || !clean.attempts[0]?.tests?.namesHash) continue
    let pending: string | undefined
    try {
      const p = sameProfile(plan, planned.identity)
      const c = p.profile.controls!.find((c) => c.id === id)!
      const prepared = prepareControl(p, plan.source.commit, c)
      if (!entry.stamp || prepared.plan.stamp !== entry.stamp)
        throw new InputError("The previewed fault changed.")
      const source = prepared.plan.checks.some((c) => c.replayArtifact) ? original.id : undefined
      const item = enqueue(prepared.plan, source, false, prepared.bytes)
      fault.work = pending = item.id
      progress({ id, trial: index + 1, total: planned.faults.length, work: item.id })
      const observed = await wait(item.id, { signal })
      pending = undefined
      const result = controlResult(observed)
      if (!result || result.state === "waiting") throw new InputError("The fault was not measured.")
      fault.state = result.state
      fault.reason = result.reason
    } catch (e) {
      if (pending) stopWork(pending)
      fault.reason = explain(e)
    }
  }
  return { profile: plan.profile, faults, uncovered: planned.uncovered }
}

export function unchangedControls(plan: WorkPlan, planned: ChallengePlan) {
  sameProfile(plan, planned.identity)
}

// Re-read all three attempts and the private patch at completion and whenever
// the result is reopened. The original, clean check must name the same tests.
export function checkChallenge(c: Challenge, original: Work, index: number, reopening = false) {
  const proofs: { folder: string; work: Work }[] = []
  for (const [i, fault] of c.faults.entries()) {
    if (!fault.work || fault.state === "blocked" || (reopening && !fault.proof)) continue
    try {
      const w = work(fault.work)
      const observed = controlResult(w)
      const audit = auditEvidence(w)
      const clean = original.results.find((r) => r.id === fault.check)?.attempts[0]
      const suite = clean?.tests?.namesHash
      const folder = controlFolder(index, i)
      if (
        original.integrity ||
        !w.ended ||
        !observed ||
        w.plan.order.project !== original.plan.order.project ||
        w.plan.profile !== c.profile ||
        c.profile !== original.plan.profile ||
        w.plan.source.commit !== original.plan.source.commit ||
        !w.patchIntact ||
        !fault.patch ||
        w.plan.source.patch?.sha256 !== fault.patch ||
        observed.id !== fault.id ||
        observed.check !== fault.check ||
        observed.fingerprint !== fault.fingerprint ||
        observed.title !== fault.title ||
        observed.state !== fault.state ||
        observed.reason !== fault.reason ||
        !audit.intact ||
        !audit.checked ||
        (fault.proof && (fault.proof.verified !== audit.checked || fault.proof.folder !== folder)) ||
        (["caught", "missed", "different"].includes(fault.state) &&
          (!suite ||
            suite !== w.results[0]?.attempts[0]?.tests?.namesHash ||
            !sameReplay(clean, w.results[0]?.attempts[0], original.id)))
      )
        throw new InputError("The challenge did not match the clean check or its original proof.")
      fault.proof = { folder, verified: audit.checked }
      proofs.push({ folder, work: w })
    } catch {
      delete fault.proof
      if (fault.state !== "cancelled") {
        fault.state = "inconclusive"
        fault.reason = "The test identities, deliberate change or proof could not be verified."
      }
    }
  }
  return proofs
}
