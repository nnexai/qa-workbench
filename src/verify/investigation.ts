import { isDeepStrictEqual as equal } from "node:util"
import { explain, InputError } from "../model.ts"
import { ancestors, source } from "../work/git.ts"
import { auditEvidence } from "../work/artifacts.ts"
import { isolate, regressionCheck, replayIsolation } from "../work/isolate.ts"
import { fingerprint } from "../work/projects.ts"
import { forSignoff, projectHistory, work } from "../work/store.ts"
import type { Project, Work } from "../work/types.ts"
import { maximumProbes } from "./investigation-notes.ts"
import { probeFolder, type InvestigationPlan, type Investigation } from "./investigation-types.ts"

type Selection = { ref?: string; against?: string; since?: string }
type Proof = { folder: string; work: Work }
export type Investigating = { check: string; step: number; maximum: number; work: string }

// Earlier results choose a comparison only. Re-execute that revision in this
// job, including any newly selected optional checks, even on a prior pass.
function lastPass(p: Project, path: string[]) {
  const identity = fingerprint(p)
  const defaults = p.profile.defaults ?? p.profile.checks.map((c) => c.id)
  const positions = new Map(path.map((id, i) => [id, i]))
  const candidates = projectHistory(p.id).filter(
    (w) =>
      w.ended &&
      w.verdict === "pass" &&
      w.plan.profile === identity &&
      !w.plan.control &&
      !w.plan.isolation &&
      !w.plan.source.patch &&
      !!positions.get(w.plan.source.commit) &&
      defaults.every((k) => w.results.some((r) => r.id === k && r.outcome === "pass")),
  )
  candidates.sort((a, b) => positions.get(a.plan.source.commit)! - positions.get(b.plan.source.commit)!)
  for (const candidate of candidates) {
    try {
      const w = forSignoff(work(candidate.id))
      if (w.verdict === "pass" && auditEvidence(w).intact) return w
    } catch {
      // Ignore a removed or unreadable receipt. Never use its commit as a known pass.
    }
  }
}

export function investigationBase(p: Project, request: Selection) {
  const head = source(p.root, request.ref ?? p.ref).commit
  const path = ancestors(p.root, head)
  const chosen = request.against ?? request.since
  if (chosen === ":empty") throw new InputError("Choose a committed comparison for a regression search.")
  const prior = chosen ? undefined : lastPass(p, path)
  const against = chosen ? source(p.root, chosen).commit : (prior?.plan.source.commit ?? path[1])
  if (!against || path.indexOf(against) < 1)
    throw new InputError(
      "Investigation requires an earlier revision on the local first-parent path within 65,536 commits.",
    )
  const plan: InvestigationPlan = {
    origin: request.against ? "chosen" : request.since ? "since" : prior ? "pass" : "parent",
    baseline: prior?.id,
    distance: path.indexOf(against),
    limit: 6,
  }
  return { head, against, plan }
}

function scope(d: InvestigationPlan): InvestigationPlan {
  return { origin: d.origin, baseline: d.baseline, distance: d.distance, limit: d.limit }
}
export function lostInvestigation(d: Investigation): Investigation {
  return {
    ...scope(d),
    check: d.check,
    status: "inconclusive",
    reason: "The recorded regression range could not be verified. Inspect the original failure.",
  }
}

export async function investigate(
  w: Work,
  plan: InvestigationPlan,
  index: number,
  progress: (v: Investigating) => void,
  signal?: AbortSignal,
): Promise<Investigation> {
  const check = w.results.find((r) => regressionCheck(r))?.id
  const stopped = (): Investigation => ({
    ...plan,
    check,
    status: "cancelled",
    reason: "The investigation was stopped.",
  })
  if (signal?.aborted || w.stopped) return stopped()
  if (!check || w.verdict !== "fail")
    return {
      ...plan,
      status: "not-needed",
      reason: "No named regression was reproduced against a passing reference.",
    }
  try {
    const found = await isolate(
      w.id,
      { check, limit: plan.limit },
      {
        signal,
        stopOnSignal: false,
        onProbe: (work, step) => progress({ work, check, step, maximum: maximumProbes(plan) }),
      },
    )
    if (found.status === "cancelled" || signal?.aborted) return stopped()
    if (found.status !== "isolated" && found.status !== "limited")
      return { ...plan, check, status: "inconclusive", reason: found.reason }
    if (found.distance !== plan.distance) throw new InputError("The reviewed first-parent path changed.")
    // Bind only the exact IDs returned by this search. The final evidence
    // review replays this sequence after every target has finished.
    return {
      ...plan,
      check,
      status: found.status,
      stamp: found.stamp,
      probes: found.probes.map((p, i) => {
        if (p.outcome !== "pass" && p.outcome !== "fail")
          throw new InputError("An intermediate result was uncertain.")
        return {
          id: p.id,
          commit: p.commit,
          outcome: p.outcome,
          proof: { folder: probeFolder(index, i), verified: auditEvidence(work(p.id)).checked },
        }
      }),
    }
  } catch (e) {
    if (signal?.aborted) return stopped()
    return { ...plan, check, status: "inconclusive", reason: explain(e).slice(0, 4096) }
  }
}

// A damaged or withdrawn midpoint invalidates the range alone. The failed
// product and its evidence stay available independently of this diagnostic.
export function checkInvestigation(
  d: Investigation,
  w: Work,
  index: number,
): { detail: Investigation; proofs: Proof[] } {
  if (!("probes" in d)) return { detail: d, proofs: [] }
  try {
    const { result, probes } = replayIsolation(
      w.id,
      d.check,
      d.limit,
      d.stamp,
      d.probes.map((p) => p.id),
    )
    if (!result || result.status !== d.status || result.distance !== d.distance) throw new Error()
    const proofs = probes.map((item, i) => {
      const saved = d.probes[i]!,
        measured = result.probes[i]!
      const audit = auditEvidence(item)
      const proof = { folder: probeFolder(index, i), verified: audit.checked }
      if (
        !audit.intact ||
        measured.outcome !== saved.outcome ||
        measured.commit !== saved.commit ||
        !equal(proof, saved.proof)
      )
        throw new Error()
      return { folder: proof.folder, work: item }
    })
    return { detail: d, proofs }
  } catch {
    return { detail: lostInvestigation(d), proofs: [] }
  }
}
