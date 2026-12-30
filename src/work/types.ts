import { z } from "zod"
import { key } from "../keys.ts"
import { changeRules, type ChangeSummary } from "./change-types.ts"
import { androidToolsSchema } from "./android-tools.ts"
import type { Trial } from "./trial-proof.ts"
import type { Replay } from "./replay.ts"
import type { Outcome, Verdict } from "../model.ts"

const text = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}]+$/u)
const arg = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\0]+$/)
const command = z.array(arg).min(1).max(100)
const proofName = z
  .string()
  .max(240)
  .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}\/){0,3}[a-zA-Z0-9][a-zA-Z0-9._-]{0,114}\.(png|txt|json|csv)$/)
export const replayName = proofName.regex(/\.json$/)
const path = z
  .string()
  .min(1)
  .max(240)
  .regex(/^(?!\.{1,2}(?:\/|$))[\w.-]+(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)*$/)
const unique = <T>(a: T[]) => new Set(a).size === a.length
const ids = z.array(key).min(1).max(40).refine(unique, "Choose each check only once.")
const names = z.array(proofName).max(40).refine(unique)
const fragment = z
  .string()
  .max(2000)
  .regex(/^[^\r\n\0]*$/)
const identity = z.union([text, z.array(text).min(2).max(12)])
const controlSchema = z.strictObject({
  id: key,
  title: text,
  check: key,
  path,
  before: fragment.min(1),
  after: fragment,
  failure: identity,
})
export type Control = z.infer<typeof controlSchema>
export type ControlPlan = Pick<Control, "id" | "title" | "check" | "failure"> & { fingerprint: string }
const namedCase = z.strictObject({
  id: key,
  title: text,
  // Use segments for nested names so a literal separator in a title cannot
  // be confused with a test inside a describe block.
  test: identity,
  artifacts: names.optional(),
})
export const links = z
  .array(
    z
      .string()
      .max(97)
      .regex(/^[a-z][a-z0-9-]{0,47}(?:\/[a-z][a-z0-9-]{0,47})?$/),
  )
  .min(1)
  .max(40)
  .refine(unique, "Choose each check or case only once.")
export const refName = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./~-]*(?:\^\d*)?$/, "Choose a local Git ref or commit ID.")

// Only an installed profile can name an executable or a mount. An incoming
// work order can refer to checks by ID and cannot extend their permissions.
const checkSchema = z.strictObject({
  id: key,
  title: text,
  keywords: z.array(text).max(24).optional(),
  command,
  setup: z.array(command).max(8).optional(),
  cwd: path.optional(),
  report: z.enum(["tap", "unittest", "flutter", "vitest", "exit"]),
  minimum: z.int().min(1).max(100000).optional(),
  timeout: z.int().min(1).max(1800).default(180),
  artifacts: names.optional(),
  replayArtifact: replayName.optional(),
  cases: z.array(namedCase).min(1).max(40).optional(),
  modules: z
    .array(z.union([z.literal("."), path]))
    .max(8)
    .refine(unique)
    .optional(),
  browser: z.boolean().optional(),
  flutter: z.boolean().optional(),
  bun: z.boolean().optional(),
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,60}$/), arg).optional(),
})
export const profileSchema = z
  .strictObject({
    format: z.literal("qa.project/v1"),
    name: text,
    description: z.string().trim().min(1).max(1000).optional(),
    checks: z.array(checkSchema).min(1).max(40),
    defaults: ids.optional(),
    changes: changeRules.optional(),
    controls: z.array(controlSchema).min(1).max(40).optional(),
    nodeMajor: z.int().min(18).max(99).optional(),
  })
  .superRefine((p, ctx) => {
    const keys = p.checks.map((c) => c.id)
    if (p.changes?.suites.some((s) => !keys.includes(s.check)))
      ctx.addIssue({ code: "custom", message: "A change rule names an unknown project check." })
    if (p.controls && !unique(p.controls.map((c) => c.id)))
      ctx.addIssue({ code: "custom", message: "Give every calibration control its own ID." })
    for (const control of p.controls ?? []) {
      const check = p.checks.find((c) => c.id === control.check)
      if (!check || check.report === "exit")
        ctx.addIssue({
          code: "custom",
          message: "Control " + control.id + " needs a registered check with named test results.",
        })
      if (control.before === control.after)
        ctx.addIssue({ code: "custom", message: "Control " + control.id + " must change a source fragment." })
      if (Array.isArray(control.failure) && check && !["tap", "vitest"].includes(check.report))
        ctx.addIssue({ code: "custom", message: "Only TAP and Vitest support nested test names." })
    }
    if (!unique(keys)) ctx.addIssue({ code: "custom", message: "Give each project check a unique ID." })
    if (p.defaults?.some((k) => !keys.includes(k)))
      ctx.addIssue({ code: "custom", message: "A default check is missing from this project." })
    for (const c of p.checks) {
      if (c.replayArtifact && (!c.artifacts?.includes(c.replayArtifact) || c.env?.QA_REPLAY_INPUT))
        ctx.addIssue({
          code: "custom",
          message: "Declare the replay JSON in artifacts and leave QA_REPLAY_INPUT to the runner.",
        })
      if (c.minimum && c.report === "exit")
        ctx.addIssue({ code: "custom", message: "A minimum count requires a test report." })
      if (!c.cases) continue
      if (c.report === "exit") ctx.addIssue({ code: "custom", message: "Named cases require a test report." })
      if (!unique(c.cases.map((t) => t.id)) || !unique(c.cases.map((t) => JSON.stringify(t.test))))
        ctx.addIssue({
          code: "custom",
          message: "Give each case a unique ID and test name within its check.",
        })
      for (const t of c.cases) {
        if (typeof t.test !== "string" && !["tap", "vitest"].includes(c.report))
          ctx.addIssue({ code: "custom", message: "Only TAP and Vitest support nested test names." })
        if (t.artifacts?.some((name) => !c.artifacts?.includes(name)))
          ctx.addIssue({
            code: "custom",
            message: "A case can only link to required evidence for its check.",
          })
      }
    }
  })
const scriptHash = z.string().regex(/^[0-9a-f]{64}$/)
export const projectSchema = z.strictObject({
  id: key,
  root: arg,
  ref: refName,
  profile: profileSchema,
  node: arg.optional(),
  bun: arg.optional(),
  flutter: arg.optional(),
  pub: arg.optional(),
  numpy: z
    .strictObject({
      venv: arg,
      python: z.string().regex(/^3\.12\.\d+$/),
      version: z.literal("2.5.5"),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional(),
  recipe: key.optional(),
  detectedUnittest: z.literal(true).optional(),
  detectedScripts: z
    .strictObject({ pretest: scriptHash.optional(), test: scriptHash, posttest: scriptHash.optional() })
    .optional(),
  android: z
    .strictObject({ tools: androidToolsSchema, driver: z.string().regex(/^[0-9a-f]{64}$/) })
    .optional(),
  fixtures: z
    .record(
      z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}\.(mjs|py|dart|sh)$/),
      z.string().max(512 * 1024),
    )
    .optional(),
  installed: z.iso.datetime(),
})
export type Project = z.infer<typeof projectSchema>
export type Profile = z.infer<typeof profileSchema>
export type CheckSpec = Profile["checks"][number]

export const criterion = z.strictObject({
  text: z.string().trim().min(1).max(1000),
  checks: links.optional(),
})
export const briefText = z
  .string()
  .trim()
  .min(1)
  .max(12000)
  .regex(/^[^\0]+$/)
export const orderSchema = z
  .strictObject({
    project: key,
    title: text.optional(),
    brief: briefText.optional(),
    ref: refName.optional(),
    against: refName.optional(),
    affected: z.literal(true).optional(),
    since: z.union([refName, z.literal(":empty")]).optional(),
    checks: ids.optional(),
    criteria: z.array(criterion).min(1).max(40).optional(),
    // A repeated delivery of the same request returns its existing receipt.
    key: z
      .string()
      .regex(/^[a-zA-Z0-9_.-]{1,100}$/)
      .optional(),
    confirm: z.boolean().default(true),
    budget: z.int().min(1).max(14400).default(1800),
  })
  .refine((o) => !o.brief || o.criteria?.length, "Give the request at least one acceptance criterion.")
export type Order = z.infer<typeof orderSchema>
export type Patch = {
  origin: "file" | "tracked"
  sha256: string
  size: number
  tree: string
  files: number
}
export type Source = {
  ref: string
  commit: string
  checkout: string
  trackedChanges: boolean
  patch?: Patch
}
export type WorkPlan = {
  stamp?: string
  trial?: Trial
  control?: ControlPlan
  isolation?: { id: string; check: string; stamp: string; run: string; limit: number; step: number }
  order: Order
  project: string
  title: string
  profile: string
  source: Source
  reference?: Source
  changes?: ChangeSummary
  checks: Pick<
    CheckSpec,
    "id" | "title" | "timeout" | "report" | "artifacts" | "replayArtifact" | "minimum" | "cases"
  >[]
  omitted: string[]
  gaps: string[]
}
export type Tests = {
  passed: number
  failed: number
  skipped: number
  failures: string[]
  /** Failures reported by the harness during setup or cleanup. */
  hookFailures?: number
  /** Full parser identities parallel to the bounded display names. */
  failureIds?: string[]
  diagnostics?: {
    test: string
    message: string
    location?: string
    hook?: true
    frame?: string
    values?: { expected: string; actual: string }
  }[]
  namesHash?: string
  failuresHash?: string
  expected?: Outcome
  cases?: { id: string; outcome: Outcome; reason?: string }[]
}
export type Artifact = {
  name: string
  size: number
  sha256: string
}
export type Attempt = {
  check: string
  kind: "candidate" | "confirmation" | "reference"
  started: string
  durationMs: number
  outcome: Outcome
  reason: string
  exit: number | null
  signal?: string
  tests?: Tests
  replay?: Replay
  artifacts: Artifact[]
  issues?: string[]
}
export type CheckResult = {
  id: string
  title: string
  outcome: Outcome
  reason: string
  attempts: Attempt[]
  recordedOutcome?: Outcome
  confirmation?: "reproduced" | "consistent" | "changed" | "unverified"
  comparison?: "regression" | "improved" | "still-failing" | "unchanged" | "uncertain"
}
export type Work = {
  format: "qa.work/v1"
  id: string
  plan: WorkPlan
  submitted: string
  started?: string
  ended?: string
  stopped?: boolean
  previous?: string
  request?: string
  /** A separate verification must establish that these checks detect known faults. */
  challenge?: { verification: string; checks: string[] }
  concerns?: { kind: "changed" | "mixed"; id: string; check: string; reason: string; removed?: boolean }[]
  /** A stripped failure marker, only available to comparison history. */
  removed?: true
  withdrawn?: { check: string; signature?: string }[]
  /** Identifiers only. Removing a failed control must not teach an automatic assignment. */
  withdrawnControl?: Pick<ControlPlan, "id" | "check" | "fingerprint">
  previousRemoved?: true
  trialRemoved?: true
  /** Local replay input, checked separately from the measured artifacts. */
  patchIntact?: boolean
  verdict: Verdict | "queued"
  current?: Pick<Attempt, "check" | "kind" | "started">
  results: CheckResult[]
  /** Present on read if any recorded evidence could no longer be verified. */
  integrity?: { recorded: Verdict; damaged: string[] }
  error?: string
}
export type Summary = ReturnType<typeof summary>
export function summary(w: Work) {
  const { id, submitted, started, ended, current, previous, verdict, stopped, error, plan, results } = w
  const { title, order, profile, source } = plan
  return {
    id,
    view: "#projects/" + id,
    submitted,
    started,
    ended,
    current,
    previous,
    request: w.request,
    verdict,
    stopped,
    error,
    project: order.project,
    name: plan.project,
    title,
    profile,
    commit: source.commit,
    patch: source.patch,
    trial: plan.trial?.id,
    control: plan.control?.id,
    isolation: plan.isolation?.id,
    total: plan.checks.length,
    finished: results.length,
    passed: results.filter((r) => r.outcome === "pass").length,
    failures: results.filter((r) => r.outcome === "fail").map((r) => r.id),
  }
}
