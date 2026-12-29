import { z } from "zod"
import { key } from "../keys.ts"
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
const path = z
  .string()
  .min(1)
  .max(240)
  .regex(/^(?!\.{1,2}(?:\/|$))[\w.-]+(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)*$/)
const unique = <T>(a: T[]) => new Set(a).size === a.length
const ids = z.array(key).min(1).max(40).refine(unique, "Choose each check only once.")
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
  command,
  setup: z.array(command).max(8).optional(),
  cwd: path.optional(),
  report: z.enum(["tap", "unittest", "flutter", "vitest", "exit"]),
  minimum: z.int().min(1).max(100000).optional(),
  timeout: z.int().min(1).max(1800).default(180),
  artifacts: z.array(proofName).max(40).refine(unique).optional(),
  modules: z
    .array(z.union([z.literal("."), path]))
    .max(8)
    .refine(unique)
    .optional(),
  browser: z.boolean().optional(),
  flutter: z.boolean().optional(),
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,60}$/), arg).optional(),
})
export const profileSchema = z
  .strictObject({
    format: z.literal("qa.project/v1"),
    name: text,
    description: z.string().trim().min(1).max(1000).optional(),
    checks: z.array(checkSchema).min(1).max(40),
    defaults: ids.optional(),
    nodeMajor: z.int().min(18).max(99).optional(),
  })
  .superRefine((p, ctx) => {
    const keys = p.checks.map((c) => c.id)
    if (!unique(keys)) ctx.addIssue({ code: "custom", message: "Give each project check a unique ID." })
    if (p.defaults?.some((k) => !keys.includes(k)))
      ctx.addIssue({ code: "custom", message: "A default check is missing from this project." })
    for (const c of p.checks) {
      if (c.minimum && c.report === "exit")
        ctx.addIssue({ code: "custom", message: "A minimum count requires a test report." })
    }
  })
export const projectSchema = z.strictObject({
  id: key,
  root: arg,
  ref: refName,
  profile: profileSchema,
  node: arg.optional(),
  flutter: arg.optional(),
  pub: arg.optional(),
  recipe: key.optional(),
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

const criterion = z.strictObject({
  text: z.string().trim().min(1).max(1000),
  checks: ids.optional(),
})
export const orderSchema = z.strictObject({
  project: key,
  title: text.optional(),
  ref: refName.optional(),
  against: refName.optional(),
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
  order: Order
  project: string
  title: string
  profile: string
  source: Source
  reference?: Source
  checks: Pick<CheckSpec, "id" | "title" | "timeout" | "report" | "artifacts" | "minimum">[]
  omitted: string[]
  gaps: string[]
}
export type Tests = {
  passed: number
  failed: number
  skipped: number
  failures: string[]
  diagnostics?: { test: string; message: string; location?: string }[]
  namesHash?: string
  failuresHash?: string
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
  confirmation?: "reproduced" | "changed" | "unverified"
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
    verdict,
    stopped,
    error,
    project: order.project,
    name: plan.project,
    title,
    profile,
    commit: source.commit,
    patch: source.patch,
    total: plan.checks.length,
    finished: results.length,
    passed: results.filter((r) => r.outcome === "pass").length,
    failures: results.filter((r) => r.outcome === "fail").map((r) => r.id),
  }
}
