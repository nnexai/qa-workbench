import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { key } from "../keys.ts"
import { InputError } from "../model.ts"
import { wait } from "./dispatch.ts"
import { regression, isolationProblem, type Signature } from "./isolation-proof.ts"
import { firstParents } from "./git.ts"
import { sameReplay } from "./replay.ts"
import { fingerprint, hash, planWork, project } from "./projects.ts"
import { enqueue, isolationProbes, pending, stopWork, work } from "./store.ts"
import type { CheckResult, Work } from "./types.ts"

const digest = /^[0-9a-f]{64}$/
const options = z.strictObject({
  check: key.optional(),
  limit: z.int().min(1).max(16).default(6),
  plan: z.boolean().optional(),
  expect: z.string().regex(digest).optional(),
})

type Point = { commit: string; id: string; view: string; kind: "reference" | "candidate" }
type Probe = Point & { outcome: "pass" | "fail" | "inconclusive" | "cancelled"; reason: string }
type Context = { signal?: AbortSignal; stopOnSignal?: boolean; onProbe?: (id: string, step: number) => void }
export type Isolation = {
  format: "qa.isolation/v1"
  id: string
  project: string
  check: string
  profile: string
  stamp: string
  limit: number
  status: "planned" | "isolated" | "limited" | "inconclusive" | "cancelled"
  reason: string
  tests: number
  failures: string[]
  distance: number
  remaining: number
  needed: number
  passing: Point
  failing: Point
  probes: Probe[]
}

function point(w: Work, kind: Point["kind"]): Point {
  const { commit } = kind === "reference" ? w.plan.reference! : w.plan.source
  return { commit, kind, id: w.id, view: "#projects/" + w.id }
}

function complete(r: CheckResult) {
  return r.attempts.every(
    (a) =>
      !a.issues?.length &&
      a.artifacts.length &&
      a.exit !== null &&
      !a.signal &&
      (a.outcome !== "pass" || a.exit === 0),
  )
}
export function regressionCheck(r: CheckResult) {
  if (complete(r)) return regression(r)
}

function classify(w: Work, check: string, target: Signature): Probe {
  const link = point(w, "candidate")
  if (w.stopped || w.verdict === "cancelled")
    return { ...link, outcome: "cancelled", reason: "The diagnostic run was cancelled." }
  const result = w.results[0]
  if (!w.ended || w.error || w.integrity || w.results.length !== 1 || result?.id !== check)
    return { ...link, outcome: "inconclusive", reason: "The diagnostic run or its evidence was incomplete." }
  const reason = complete(result)
    ? isolationProblem(result, target)
    : "An attempt did not produce complete evidence."
  if (reason) return { ...link, outcome: "inconclusive", reason }
  if (w.verdict === "pass" && result.outcome === "pass")
    return { ...link, outcome: "pass", reason: "The same named suite passed twice." }
  if (w.verdict === "fail" && result.outcome === "fail")
    return { ...link, outcome: "fail", reason: "The same set of tests failed twice." }
  return { ...link, outcome: "inconclusive", reason: "The diagnostic verdict was uncertain." }
}

// A disconnected web client owns this probe alone. Never install process
// signal handlers on its behalf or stop another project already in the queue.
async function runProbe(id: string, step: number, { signal, stopOnSignal = !signal, onProbe }: Context) {
  const cancel = () => {
    try {
      stopWork(id)
    } catch {
      // The worker may have finished before the abort event was delivered.
    }
  }
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    onProbe?.(id, step)
    if (signal?.aborted) cancel()
    return await wait(id, { stopOnSignal })
  } catch (e) {
    cancel()
    throw e
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}

// Replaying recorded measurements and running new ones use the same path,
// midpoint rule, validation and stopping conditions.
function search(id: string, args: z.infer<typeof options>) {
  const seed = work(id)
  const { order, profile, reference, source } = seed.plan
  if (
    !seed.ended ||
    seed.stopped ||
    seed.error ||
    seed.integrity ||
    seed.verdict !== "fail" ||
    !reference ||
    !order.confirm ||
    reference.patch ||
    source.patch ||
    seed.plan.control ||
    seed.plan.isolation
  )
    throw new InputError("Choose a finished, intact regression between two committed revisions.")
  const p = project(order.project)
  if (fingerprint(p) !== profile)
    throw new InputError("Project setup changed. Compare the commits again with the current profile.")
  const matches = seed.results.flatMap((r) => {
    if (args.check && r.id !== args.check) return []
    const match = regressionCheck(r)
    return match ? [match] : []
  })
  if (matches.length > 1) throw new InputError("Choose one regression by its registered check ID.")
  const match = matches[0]
  const spec = p.profile.checks.find((c) => c.id === match?.check)
  if (!match || !spec || spec.report === "exit")
    throw new InputError("Choose a reproduced failure of the same named suite with a passing reference.")
  const { check, target, failures } = match
  const original = seed.results.find((r) => r.id === check)?.attempts[0]
  const path = firstParents(p.root, reference.commit, source.commit)
  const distance = path.length - 1
  const { limit } = args
  const stamp = hash(JSON.stringify([seed.id, profile, check, target, path, limit]))
  if (args.expect && args.expect !== stamp)
    throw new InputError("The reviewed isolation changed. Preview the regression again.")
  const probes: Probe[] = []
  let low = 0,
    high = distance
  let passing = point(seed, "reference"),
    failing = point(seed, "candidate")
  const finish = (status: Isolation["status"], reason: string): Isolation => ({
    format: "qa.isolation/v1",
    id: seed.id,
    project: p.id,
    check,
    profile,
    stamp,
    limit,
    status,
    reason,
    tests: target.tests,
    failures,
    distance,
    remaining: high - low,
    needed: Math.ceil(Math.log2(distance)),
    passing,
    failing,
    probes,
  })
  function result() {
    const last = probes.at(-1)
    if (last && (last.outcome === "cancelled" || last.outcome === "inconclusive"))
      return finish(last.outcome, last.reason)
    if (high - low === 1)
      return finish("isolated", "These adjacent first-parent commits show one change from pass to failure.")
    if (probes.length >= limit)
      return finish("limited", "The probe limit was reached before the commits were adjacent.")
  }
  const midpoint = () => Math.floor((low + high) / 2)
  const next = () => path[midpoint()]!
  const marker = (run: string) => ({ id: seed.id, check, stamp, run, limit, step: probes.length + 1 })
  function record(w: Work, run: string) {
    const { plan } = w
    if (
      result() ||
      !w.ended ||
      !isDeepStrictEqual(plan.isolation, marker(run)) ||
      plan.profile !== profile ||
      plan.order.project !== p.id ||
      plan.source.commit !== next() ||
      plan.order.ref !== next() ||
      plan.source.patch ||
      plan.control ||
      plan.reference ||
      plan.checks.length !== 1 ||
      plan.checks[0]?.id !== check
    )
      throw new InputError("This diagnostic does not match the next planned midpoint.")
    const probe = classify(w, check, target)
    if (
      (probe.outcome === "pass" || probe.outcome === "fail") &&
      !sameReplay(original, w.results[0]?.attempts[0], seed.id)
    ) {
      probe.outcome = "inconclusive"
      probe.reason = "The intermediate check did not use the original test input."
    }
    probes.push(probe)
    if (probe.outcome === "pass") {
      low = midpoint()
      passing = point(w, "candidate")
    } else if (probe.outcome === "fail") {
      high = midpoint()
      failing = point(w, "candidate")
    }
  }
  return { id: seed.id, project: p.id, profile, spec, finish, result, next, marker, record, probes }
}

export async function isolate(id: string, raw: unknown = {}, context: Context = {}): Promise<Isolation> {
  const args = options.parse(raw)
  if (args.plan && args.expect) throw new InputError("Choose either a preview or a reviewed isolation.")
  const s = search(id, args)
  if (pending().some((w) => w.project === s.project)) throw new InputError("Work already pending.")
  const cancelled = () => s.finish("cancelled", "The diagnostic search was cancelled.")
  if (context.signal?.aborted) return cancelled()
  if (args.plan)
    return s.finish(
      "planned",
      s.result()
        ? "The passing and failing commits are adjacent. No intermediate checks are needed."
        : "No probes started. Each midpoint uses two isolated attempts.",
    )
  const run = randomUUID()
  for (;;) {
    const result = s.result()
    if (result) return result
    let item: Work | undefined
    try {
      const plan = planWork({
        project: s.project,
        ref: s.next(),
        checks: [s.spec.id],
        title: "Isolate regression · " + s.spec.id,
        budget: s.spec.timeout * 2 + 30,
      })
      if (plan.profile !== s.profile || plan.source.commit !== s.next())
        throw new InputError("The project or planned revision changed before the probe.")
      plan.isolation = s.marker(run)
      plan.stamp = hash(JSON.stringify([plan.stamp, plan.isolation]))
      item = enqueue(plan, undefined, true)
      const observed = await runProbe(item.id, s.probes.length + 1, context)
      const supporting = [s.id, ...s.probes.map((q) => q.id)]
      if (fingerprint(project(s.project)) !== s.profile || supporting.some((id) => work(id).integrity)) {
        const reason = "The project setup or supporting evidence changed during isolation."
        s.probes.push({ ...point(item, "candidate"), outcome: "inconclusive", reason })
        return s.finish("inconclusive", reason)
      }
      s.record(observed, run)
      if (context.signal?.aborted && observed.verdict !== "cancelled") return cancelled()
    } catch (error) {
      if (!item && !s.probes.length) throw error
      const reason = "The search stopped because work or evidence became unavailable."
      if (item && s.probes.at(-1)?.id !== item.id)
        s.probes.push({ ...point(item, "candidate"), outcome: "inconclusive", reason })
      if (context.signal?.aborted) return cancelled()
      return s.finish("inconclusive", reason)
    }
  }
}

// The combined report owns an exact sequence. A later manual search for
// the same failure must never replace a missing measurement in that sequence.
export function replayIsolation(id: string, check: string, limit: number, stamp: string, ids: string[]) {
  const s = search(id, options.parse({ check, limit, expect: stamp }))
  const probes = ids.map((id) => work(id))
  const run = probes[0]?.plan.isolation?.run
  for (const w of probes) {
    if (!run || !z.uuidv4().safeParse(run).success || w.integrity)
      throw new InputError("The diagnostic proof is missing or changed.")
    s.record(w, run)
  }
  return { result: s.result(), probes }
}

// A retry may share a stamp, but never a run ID. Never fill a gap in its
// evidence with an older run of the same search.
export function latestIsolation(id: string, check?: string): Isolation | undefined {
  try {
    const ids = isolationProbes(id, check)
    if (!ids.length) return
    const latest = work(ids[0]!)
    const marker = latest.plan.isolation
    if (!marker || marker.id !== id || (check && marker.check !== check)) return
    const { run, step, limit, stamp } = marker
    if (!z.uuidv4().safeParse(run).success || !Number.isInteger(step) || step < 1 || step > ids.length) return
    return replayIsolation(id, marker.check, limit, stamp, ids.slice(0, step).reverse()).result
  } catch {
    // Missing commits, registration changes and missing probes invalidate a
    // historical boundary. Reloading a report must never queue replacement work.
    return
  }
}
