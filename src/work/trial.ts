import { InputError } from "../model.ts"
import { type PatchInput } from "./git.ts"
import { fingerprint, hash, prepareWork, project } from "./projects.ts"
import { latestLinked, patchFor, work } from "./store.ts"
import { openRequests } from "./requests.ts"
import { expectation } from "./trial-proof.ts"

export type Edit = PatchInput | "tracked" | { fromTrial: string }

export function prepareTrial(id: string, change: Edit, budget?: number, replayStamp?: string) {
  const prior = work(id)
  const { plan: before } = prior
  if (before.control || before.isolation || before.source.patch)
    throw new InputError(
      "Choose original committed work. A private trial cannot be the base for another patch.",
    )
  if (!prior.ended || prior.stopped || prior.verdict === "cancelled")
    throw new InputError("Choose finished, uncancelled work before checking a fix.")
  if (prior.integrity || prior.error || prior.results.length !== before.checks.length)
    throw new InputError(
      "The original work is incomplete or its proof is unavailable. Recheck that revision first.",
    )
  // Only an exact replay of retained inputs can revisit a superseded request.
  if (prior.request && replayStamp === undefined) {
    const latest = latestLinked(prior.id)
    if (latest.id !== prior.id)
      throw new InputError(
        "This request has a newer measurement. Use qa work trial " + latest.id + " instead.",
      )
  }
  const p = project(before.order.project)
  const changed = () =>
    new InputError(
      "The installed project profile changed. Review the current checks and start a fresh request.",
    )
  if (fingerprint(p) !== before.profile) throw changed()
  // Reuse only the reviewed bytes from the same unresolved request.
  // Treat those bytes like a supplied patch and measure the new base afresh.
  if (typeof change === "object" && "fromTrial" in change) {
    const earlier = openRequests(p.id).find((r) => r.id === prior.id)?.earlierCandidate
    if (!earlier || earlier.work !== change.fromTrial)
      throw new InputError("Choose the latest intact earlier trial of this request.")
    const saved = work(earlier.work)
    if (saved.plan.source.patch?.sha256 !== earlier.sha256) throw changed()
    change = { origin: "file", bytes: patchFor(saved).bytes }
  }
  const { plan, input } = prepareWork(
    {
      ...before.order,
      key: undefined,
      ref: before.source.commit,
      against: undefined,
      since: undefined,
      affected: p.profile.changes || before.order.affected || before.order.since ? true : undefined,
      confirm: true,
      budget: budget ?? before.order.budget,
      checks: before.checks.map((c) => c.id),
    },
    change,
  )
  if (plan.profile !== before.profile || plan.source.commit !== before.source.commit) throw changed()
  plan.trial = {
    id: prior.id,
    reference: before.reference?.commit,
    checks: before.checks.map(({ id }) =>
      expectation(
        id,
        prior.results.find((r) => r.id === id),
      ),
    ),
  }
  plan.stamp = hash(JSON.stringify([plan.stamp, plan.source.patch!.origin, before.stamp, plan.trial]))
  if (replayStamp !== undefined && replayStamp !== plan.stamp)
    throw new InputError("The original work, test selection or patch changed. Start a fresh trial.")
  return { plan, bytes: input!.bytes }
}
