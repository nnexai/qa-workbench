import { lstatSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { z } from "zod"
import { previewBatch, previewDeployment, type Deployment } from "../batch.ts"
import { doctor } from "../android/driver.ts"
import { configured, describe, previewAndroid, type AndroidPlan } from "../android/registry.ts"
import { deploymentsSchema, selections, testNames, waitSeconds, type DeploymentEntry } from "./deployments.ts"
import { prepareRelease, releaseSchema, type ReleasePlan } from "./release-guard.ts"
import { getCollection } from "../collections.ts"
import { explain, InputError, key } from "../model.ts"
import { draft } from "../work/intake.ts"
import { fingerprint, hash, prepareWork, project, projectList } from "../work/projects.ts"
import { advances, type PatchInput } from "../work/git.ts"
import { orderSchema, type WorkPlan } from "../work/types.ts"
import { previewChallenge, type ChallengePlan } from "./challenge.ts"
import { investigationBase } from "./investigation.ts"
import type { InvestigationPlan } from "./investigation-types.ts"
import { planWindow, type ReleaseWindowPlan } from "./release-window.ts"
import type { Previous } from "./result.ts"

const title = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}]+$/u)
// Every verification measures each subject afresh. Do not accept a delivery
// key that could reuse another submission's receipt.
const { key: _key, ...fields } = orderSchema.shape
const entry = z.strictObject({
  ...fields,
  challenge: z.literal(true).optional(),
  investigate: z.literal(true).optional(),
  // A verification always confirms failures. The project runner is available
  // separately for cheaper, unconfirmed observations.
  confirm: z.literal(true).optional(),
})
export const verificationSchema = z
  .strictObject({
    format: z.literal("qa.verify/v1"),
    title: title.optional(),
    projects: z.array(entry).max(40).default([]),
    collections: z.array(key).max(40).default([]),
    environment: key.optional(),
    android: key.optional(),
    release: releaseSchema.optional(),
    waitSeconds: waitSeconds.optional(),
    tests: testNames.optional(),
    deployments: deploymentsSchema.optional(),
    releaseWindow: z
      .literal(true)
      .describe("Start a suite only when every release check in it matches. Read them all again at the end.")
      .optional(),
  })
  .superRefine((request, ctx) => {
    const { projects, collections, environment, tests, android } = request
    if (request.deployments) {
      if (projects.length || collections.length || environment || android || tests || request.release || request.waitSeconds)
        ctx.addIssue({
          code: "custom",
          message: "List every target, test and release inside deployments. Verify projects and collections separately.",
        })
      if (request.releaseWindow && !request.deployments.some((s) => "environment" in s && s.release))
        ctx.addIssue({ code: "custom", path: ["releaseWindow"], message: "Add a release check to at least one environment in the suite." })
      return
    }
    if (request.releaseWindow)
      ctx.addIssue({ code: "custom", path: ["releaseWindow"], message: "A suite-wide release check needs a deployments list." })
    if (request.release && !environment)
      ctx.addIssue({ code: "custom", message: "A release check needs a website environment." })
    if (request.waitSeconds && !request.release)
      ctx.addIssue({ code: "custom", message: "Specify a release before waiting for a deployment." })
    if (android) {
      if (projects.length || collections.length || environment || tests)
        ctx.addIssue({ code: "custom", message: "Verify one Android journey separately from other targets." })
      return
    }
    if (environment) {
      if (projects.length || collections.length)
        ctx.addIssue({ code: "custom", message: "Verify one deployment separately from other targets." })
      if (tests && new Set(tests).size !== tests.length)
        ctx.addIssue({ code: "custom", message: "Select each saved test once." })
      return
    }
    if (tests) ctx.addIssue({ code: "custom", message: "Choose an environment for the saved tests." })
    if (projects.length + collections.length < 1 || projects.length + collections.length > 40)
      ctx.addIssue({ code: "custom", message: "Select between 1 and 40 projects or saved test collections." })
    if (
      new Set(collections).size !== collections.length ||
      new Set(projects.map((p) => p.project)).size !== projects.length
    )
      ctx.addIssue({ code: "custom", message: "Select each project or collection once." })
  })

export type Change = PatchInput | "tracked"
export type Input = z.infer<typeof verificationSchema>
export function currentProject(cwd = process.cwd()) {
  // Never fall through a nested repository or worktree into a parent's suite.
  let here = realpathSync(cwd)
  while (dirname(here) !== here && !lstatSync(join(here, ".git"), { throwIfNoEntry: false }))
    here = dirname(here)
  const matches = projectList().projects.filter(({ id }) => project(id).root === here)
  if (matches.length !== 1)
    throw new InputError(
      matches.length
        ? "This folder matches more than one project. Specify the registered project ID."
        : "No registered project matches this folder. Run qa project list or register a trusted checkout first.",
    )
  return matches[0]!.id
}

export type History = {
  previous: Previous
  links: { identity?: string; controls?: string; work?: string; commit?: string; blocked?: string }[]
}
export type Subject =
  | {
      kind: "project"
      id: string
      title: string
      plan: WorkPlan
      previous?: string
      challenge?: ChallengePlan
      investigation?: InvestigationPlan
    }
  | { kind: "collection"; id: string; title: string; plan: Awaited<ReturnType<typeof previewBatch>> }
  | { kind: "environment"; id: string; title: string; plan: Deployment; release?: ReleasePlan; waitSeconds?: number }
  | { kind: "android"; id: string; title: string; plan: AndroidPlan }
  | { kind: "project" | "collection" | "environment" | "android"; id: string; title: string; blocked: string; package?: string }
export type Preview = {
  format: "qa.verify.plan/v1"
  title: string
  stamp: string
  subjects: Subject[]
  previous?: Previous
  // Derived from the request and subjects, which the stamp already covers.
  releaseWindow?: ReleaseWindowPlan
  excludedTrials?: { project: string; work: string; commit: string }[]
}
type BrowserPlan = Awaited<ReturnType<typeof previewBatch>> | Deployment
export function savedIdentity(plan: BrowserPlan, release?: ReleasePlan) {
  if ("environment" in plan)
    return hash(JSON.stringify([plan.host, plan.tests.map((t) => [t.name, t.updated, t.identity]),
      ...(release ? [release.binding] : [])]))
  return hash(JSON.stringify(plan.tests.map((t) => [t.name, t.updated])))
}
export function readyTests(plan: BrowserPlan) {
  return plan.tests.flatMap((t) =>
    t.status === "ready" && t.updated ? [{ name: t.name, updated: t.updated }] : [],
  )
}

function projectPlan(request: Input["projects"][number], change?: Change) {
  const p = project(request.project)
  const { challenge: _, investigate, ...order } = request
  if (change && investigate) throw new InputError("Use a committed revision to investigate a regression.")
  const base = investigate ? investigationBase(p, request) : undefined
  const inferred =
    request.brief && !request.criteria
      ? draft({ project: p.id, brief: request.brief }, request.ref).order
      : undefined
  const { plan } = prepareWork(
    {
      ...inferred,
      ...order,
      against: order.against ?? base?.against,
      title: request.title ?? inferred?.title,
      checks: request.checks ?? inferred?.checks,
      criteria: request.criteria ?? inferred?.criteria,
    },
    change,
  )
  if (plan.profile !== fingerprint(p)) throw new InputError("The installed project changed during planning.")
  if (
    base &&
    (plan.source.commit !== base.head ||
      plan.reference?.commit !== base.against ||
      (base.plan.origin === "since" && plan.changes?.base !== base.against))
  )
    throw new InputError("The selected revision changed while preparing the comparison.")
  return { plan, investigation: base?.plan }
}

type Link = History["links"][number] | undefined
async function phoneSubject(id: string, link: Link, check: typeof doctor): Promise<Subject> {
  // A check that cannot start still belongs to its app. A repeat of other steps
  // can have been about another app that used this name before.
  let app: string | undefined
  try {
    const registered = describe(configured(id))
    if (!link?.identity || link.identity === registered.identity) app = registered.package
    const plan = await previewAndroid(id, check)
    if (link?.identity && link.identity !== plan.identity)
      throw new InputError("The Android journey changed. Review it in a new selection.")
    return { kind: "android", id, title: plan.title, plan }
  } catch (e) {
    return { kind: "android", id, title: id, blocked: explain(e), ...(app && { package: app }) }
  }
}
// A suite stands for one release of each app. Journeys that would test two
// builds of it can all pass while no single build did, so none of them starts.
function oneBuild(subjects: Subject[]) {
  const phones = subjects.flatMap((s) => (s.kind === "android" && "plan" in s ? [s.plan] : []))
  return subjects.map((s): Subject => {
    if (s.kind !== "android" || !("plan" in s)) return s
    const group = phones.filter((p) => p.package === s.plan.package)
    if (new Set(group.map((p) => p.sha256)).size < 2) return s
    const builds = group.map((p) => p.name + " " + p.version + " (" + p.sha256.slice(0, 10) + ")").join(", ")
    return {
      kind: s.kind, id: s.id, title: s.title, package: s.plan.package,
      blocked: "The selected journeys use different builds of " + s.plan.package + " · " + builds +
        ". Move them to one APK with qa android update, or test each build in its own suite.",
    }
  })
}
async function siteSubject(s: Extract<DeploymentEntry, { environment: string }>, link: Link): Promise<Subject> {
  const id = s.environment
  try {
    const plan = await previewDeployment(id, s.tests)
    const release = s.release && prepareRelease(id, s.release)
    if (link?.identity && link.identity !== savedIdentity(plan, release))
      throw new InputError("The host or saved journeys changed. Review a new deployment check.")
    const scope = s.tests ? " · " + s.tests.length + " of " + plan.available + " selected" : ""
    return { kind: "environment", id, title: id + " · " + plan.host + scope, plan, release, waitSeconds: s.waitSeconds }
  } catch (e) {
    return { kind: "environment", id, title: id, blocked: explain(e) }
  }
}

// All mutable choices are identified here, before any work runs. Only
// registered projects and previously saved tests may be named by a brief.
export async function previewVerification(
  raw: unknown,
  change?: Change,
  history?: History,
): Promise<Preview> {
  const input = verificationSchema.parse(raw)
  if (change && (input.projects.length !== 1 || input.collections.length))
    throw new InputError("Test tracked edits or a supplied patch on a single project.")
  let subjects: Subject[] = []
  // Phones in one preview share the first readiness check. It starts only if
  // a phone needs it and ends with this preview. Every start checks again.
  let ready: ReturnType<typeof doctor> | undefined
  const check = () => ready ??= doctor()
  for (const s of selections(input)) {
    const link = history?.links[subjects.length]
    subjects.push("android" in s ? await phoneSubject(s.android, link, check) : await siteSubject(s, link))
  }
  subjects = oneBuild(subjects)
  for (const request of input.projects) {
    const id = request.project
    const link = history?.links[subjects.length]
    try {
      if (link?.blocked) throw new InputError(link.blocked)
      const { plan, investigation } = projectPlan(request, change)
      if (link?.identity && link.identity !== plan.profile)
        throw new InputError("The installed checks changed. Review this project in a new selection.")
      if (
        link?.commit &&
        link.commit !== plan.source.commit &&
        !advances(project(id).root, link.commit, plan.source.commit)
      )
        throw new InputError(
          "The ref no longer follows the tested commit. Use a new selection for a different branch.",
        )
      const challenge = request.challenge ? previewChallenge(plan, link?.controls) : undefined
      subjects.push({
        kind: "project",
        id,
        title: plan.title,
        plan,
        previous: link?.work,
        challenge,
        investigation,
      })
    } catch (e) {
      subjects.push({ kind: "project", id, title: request.title ?? id, blocked: explain(e) })
    }
  }
  for (const id of input.collections) {
    try {
      const group = getCollection(id)
      const plan = await previewBatch(id, group.revision)
      const link = history?.links[subjects.length]
      if (link?.identity && link.identity !== savedIdentity(plan))
        throw new InputError(
          "The saved test list or a test definition changed. Review this collection in a new selection.",
        )
      subjects.push({ kind: "collection", id, title: group.title, plan })
    } catch (e) {
      subjects.push({ kind: "collection", id, title: id, blocked: explain(e) })
    }
  }
  if (subjects.reduce((n, s) => n + ("challenge" in s ? (s.challenge?.faults.length ?? 0) : 0), 0) > 40)
    throw new InputError(
      "Choose up to 40 deliberate faults per verification. Split the selection into smaller groups.",
    )
  const title =
    input.title ??
    (subjects.length === 1
      ? subjects[0]!.title
      : input.deployments
        ? "Release suite · " + subjects.length + " targets"
        : "Verification across " + subjects.length + " targets")
  const binding = subjects.map((s) =>
    "blocked" in s || s.kind !== "project"
      ? s
      : {
          kind: s.kind,
          id: s.id,
          stamp: s.plan.stamp,
          challenge: s.challenge,
          investigation: s.investigation,
        },
  )
  const stamp = hash(JSON.stringify([input, title, binding, ...(history ? [history] : [])]))
  const releaseWindow = planWindow(input, subjects)
  return {
    format: "qa.verify.plan/v1", title, stamp, subjects, previous: history?.previous,
    ...(releaseWindow && { releaseWindow }),
  }
}
export function previewGaps(preview: Preview) {
  return preview.subjects.some(
    (s) =>
      "blocked" in s ||
      (s.kind === "project"
        ? s.plan.gaps.length > 0 || !!s.challenge?.faults.some((c) => c.blocked)
        : s.kind !== "android" && (!s.plan.tests.length || s.plan.tests.some((t) => t.status !== "ready"))),
  )
}
