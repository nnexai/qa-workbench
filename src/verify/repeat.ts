import { z } from "zod"
import { InputError, explain } from "../model.ts"
import { parseJson } from "../request-json.ts"
import { hash, project } from "../work/projects.ts"
import { controlIdentity } from "./challenge.ts"
import { selections } from "./deployments.ts"
import { pinnedBase } from "../work/change-types.ts"
import { latestLinked } from "../work/store.ts"
import { readyTests, savedIdentity, verificationSchema, type History, type Preview, type Subject } from "./plan.ts"
import { plannedSchema, record, seal, unseal, type Planned } from "./records.ts"

const binding = z.strictObject({
  controls: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  identity: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  work: z.uuidv4().optional(),
  // The Runs index compares these. A repeat relies on the identity above.
  tests: plannedSchema.optional(),
})
const mismatched = "The saved selection no longer matches the original verification."
const stored = z.strictObject({
  input: verificationSchema,
  bindings: z.array(binding).min(1).max(40),
})

// Name what this target covers and how each test is defined now. A test that
// cannot run as saved has no definition, because it is never measured.
function planned(s: Subject, named?: string[]): Planned | undefined {
  if (s.kind === "android") return [{ id: "journey", definition: "blocked" in s ? undefined : s.plan.identity }]
  if ("blocked" in s) return named?.map((id) => ({ id }))
  if (s.kind === "project") return
  if (s.kind === "collection") {
    const ready = new Map(readyTests(s.plan).map((t) => [t.name, hash(t.updated)]))
    return s.plan.tests.map((t) => ({ id: t.name, definition: ready.get(t.name) }))
  }
  return s.plan.tests.map((t) => ({ id: t.name, definition: t.status === "ready" ? t.identity : undefined }))
}

// Keep the actual checks, including any inferred assignments. Resolve the
// candidate ref afresh next time, but keep the exact reference commit. A
// blocked repeat must not forget a previously verified scope or predecessor.
export function capture(id: string, raw: unknown, p: Preview, history?: History) {
  const input = verificationSchema.parse(raw)
  const deployed = selections(input)
  const bindings = p.subjects.map((s, i) => {
    const earlier = history?.links[i]
    const site = deployed[i]
    const tests = planned(s, site && "tests" in site ? site.tests : undefined)
    if ("blocked" in s)
      return { identity: earlier?.identity, controls: earlier?.controls, work: earlier?.work, tests }
    if (s.kind === "android") return { identity: s.plan.identity, tests }
    if (s.kind !== "project") return { identity: savedIdentity(s.plan, s.kind === "environment" ? s.release : undefined), tests }
    const { plan } = s
    input.projects[i] = {
      ...input.projects[i]!,
      ref: plan.source.ref,
      against: plan.reference?.commit,
      since: pinnedBase(plan.changes),
      checks: plan.checks.map((c) => c.id),
      title: plan.order.title,
      criteria: plan.order.criteria,
    }
    return { identity: plan.profile, controls: s.challenge?.identity, work: s.previous }
  })
  const json = JSON.stringify(stored.parse({ input, bindings }))
  return seal(id, p.stamp, json)
}

export function savedSelection(id: string, stamp: string, selection?: string) {
  if (!selection) throw new InputError("No reusable selection was saved. Start a new verification.")
  const json = unseal(id, stamp, selection)
  if (json === undefined) throw new InputError(mismatched)
  return stored.parse(parseJson(json))
}

export function repeatRequest(id: string, addControls = false) {
  const { result, selection, progress } = record(id)
  if (!result) throw new InputError("Choose a completed verification to repeat.")
  const trial = result.items.find((t) => t.patch)
  if (trial)
    throw new InputError(
      "This was a private change. Replay the exact patch with qa work retry " + trial.work + ".",
    )
  const { input, bindings } = savedSelection(result.id, result.stamp, selection)
  const mismatch = () => {
    throw new InputError(mismatched)
  }
  const deployed = selections(input)
  if (
    input.projects.length + input.collections.length + deployed.length !== result.items.length ||
    bindings.length !== result.items.length
  )
    mismatch()
  const history: History = {
    previous: {
      id: result.id,
      verdict: result.verdict,
      targets: result.items.map(({ kind, id, verdict, commit, android, release }) => ({
        kind, id, verdict, commit, apk: android?.sha256, release: release?.plan.expected,
      })),
    },
    links: [],
  }
  let additions = 0
  for (const [i, target] of progress.targets.entries()) {
    const { tests: _, ...link }: History["links"][number] & { tests?: Planned } = { ...bindings[i] }
    history.links.push(link)
    const request = input.projects[i]
    if (!request) {
      const selected = deployed[i]
      if (selected) {
        const [kind, name] = "android" in selected ? ["android", selected.android] : ["environment", selected.environment]
        if (target.kind !== kind || target.id !== name || link.work) mismatch()
        continue
      }
      if (
        target.kind !== "collection" ||
        input.collections[i - input.projects.length] !== target.id ||
        link.work
      )
        mismatch()
      continue
    }
    if (target.kind !== "project" || target.id !== request.project) mismatch()
    link.work = target.work ?? link.work
    if (!link.work) continue
    try {
      const current = latestLinked(link.work)
      const w = current.plan
      if (!current.ended) throw new InputError("A linked request is still in progress.")
      if (
        w.control ||
        w.isolation ||
        w.source.patch ||
        w.order.project !== target.id ||
        w.profile !== link.identity ||
        w.order.brief !== request.brief ||
        JSON.stringify(w.order.criteria?.map((c) => c.text)) !==
          JSON.stringify(request.criteria?.map((c) => c.text))
      )
        throw new InputError("The linked project or its scope changed. Review it as a new request.")
      request.criteria = w.order.criteria
      request.checks = [...new Set([...(request.checks ?? []), ...w.checks.map((c) => c.id)])]
      request.against = w.reference?.commit
      // Only a genuinely empty challenge can adopt a new control set.
      // Repeating another target must never drop an inconvenient fault.
      const original = result.items[i]!
      if (addControls && request.challenge && original.challenge?.faults.length === 0) {
        if (
          !link.controls ||
          !original.proof ||
          current.id !== target.work ||
          current.challenge?.verification !== result.id
        )
          throw new InputError("Choose the latest intact verification with an empty challenge.")
        const installed = project(target.id)
        const checks = current.challenge.checks
        if (!installed.profile.controls?.some((c) => checks.includes(c.check)))
          throw new InputError("Install a control for an original check first.")
        link.controls = controlIdentity(installed)
        additions++
      }
      link.work = current.id
      link.commit = w.source.commit
    } catch (e) {
      link.blocked = explain(e) + " Check the linked project work before repeating."
    }
  }
  if (addControls && !additions)
    throw new InputError(
      history.links.find((l) => l.blocked)?.blocked ??
        "Use --add-controls only for a verification that requested a challenge but had no matching controls.",
    )
  return { input, history }
}
