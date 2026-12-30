import {
  skillSettings,
  skillUses,
  type Blocker,
  type HostVisit,
  type SkillInfo,
  type SkillUse,
  type SkillResult,
} from "./skill-spec.ts"
import { z } from "zod"
import type { Span, usageTotals } from "./metrics.ts"
import type { NetworkEvidence } from "./http-observations.ts"
import { regionLimit } from "./regions.ts"
import {
  actionSchema,
  liveRuleSchema,
  type LiveRule,
  type ListProof,
  type OrderProof,
  type PriceProof,
  type SumProof,
} from "./actions.ts"
import { acceptanceItems, unmappedItems } from "./criteria.ts"

import { key } from "./keys.ts"
import {
  downloadSchema,
  type DownloadProof,
  readSchema,
  sitePath,
  sourceId,
  sourceSchema,
  type SourceProof,
  type SourceInfo,
} from "./evidence-spec.ts"
import { apiMatchSchema, type ApiMatch, type ApiProof } from "./page-api-spec.ts"

export { key }

const label = z.string().trim().min(1).max(240)
const setupName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}]+$/u)
export const dataDetails = z.strictObject({
  title: setupName,
  note: z.string().trim().min(1).max(1200).optional(),
  access: z.enum(["available", "restricted"]).optional(),
})
export type DataDetails = z.infer<typeof dataDetails>
export const accountDetails = z.strictObject({
  title: setupName,
  text: z.string().trim().min(1).max(160).optional(),
  credential: z.uuidv4().optional(),
}).refine((info) => !!info.text !== !!info.credential, "Choose one sign-in method.")
const dataSelection = z.union([
  key,
  z
    .array(key)
    .max(12)
    .refine((a) => new Set(a).size === a.length, "Choose each set of test data once."),
])
export type DataSelection = z.infer<typeof dataSelection>
export const widths = z
  .array(z.number().int().min(280).max(2560))
  .min(1)
  .max(5)
  .refine((a) => new Set(a).size === a.length, "Remove duplicate widths.")
export const httpUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((raw) => {
    try {
      const url = new URL(raw)
      return (
        /^https?:\/\//i.test(raw) &&
        !url.username &&
        !url.password &&
        !/[\u0000-\u0020\\]/.test(raw) &&
        !Array.from(url.searchParams.keys()).some((s) =>
          /token|password|secret|signature|^key$|code$|auth|session/i.test(s),
        )
      )
    } catch {
      return false
    }
  }, "Use a plain HTTP(S) URL without credentials or access tokens.")
export const roles = ["planner", "executor", "reviewer", "reporter"] as const
export type Role = (typeof roles)[number]
export const roleSchema = z.strictObject({
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,149}$/),
  thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]).default("low"),
})
export const modelsSchema = z.partialRecord(z.enum(roles), roleSchema)
export type Models = z.infer<typeof modelsSchema>

const selector = z.string().min(1).max(500)
export const stepSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("click"), selector }),
  z.strictObject({ op: z.literal("fill"), selector, from: key }),
  z.strictObject({
    op: z.literal("press"),
    selector,
    key: z.enum(["Tab", "Shift+Tab", "Escape", "Enter", "Space", "ArrowDown", "ArrowUp"]),
  }),
  z.strictObject({ op: z.literal("wait"), selector }),
  z.strictObject({
    op: z.literal("expect"),
    id: key,
    title: label,
    selector,
    state: z.enum(["visible", "disabled", "enabled", "focused", "checked", "contains", "value"]),
    from: key.optional(),
    text: z.string().max(500).optional(),
  }),
  z.strictObject({
    op: z.literal("audit"),
    id: key,
    title: label,
    probe: z.enum(["accessibility", "layout", "hit-test"]),
  }),
])
export type Step = z.infer<typeof stepSchema>
export const recipeSchema = z
  .strictObject({
    title: label,
    keywords: z.array(label).max(20).default([]),
    effect: z.enum(["inspect", "interact", "commit"]).default("interact"),
    module: z
      .string()
      .regex(/^[a-z0-9-]+\.mjs$/)
      .optional(),
    steps: z.array(stepSchema).min(1).max(60).optional(),
    required: z.array(key).min(1).max(40).optional(),
    fixture: key.optional(),
    widths: widths.optional(),
    instructions: z.array(label).max(16).default([]),
  })
  .superRefine((r, ctx) => {
    if (Boolean(r.steps) === Boolean(r.module))
      ctx.addIssue({ code: "custom", message: "Choose steps or one local recipe module." })
    if (
      r.effect === "inspect" &&
      (r.module || r.steps?.some((step) => ["fill", "press", "click"].includes(step.op)))
    )
      ctx.addIssue({ code: "custom", message: "Mark action steps and local modules as interact or commit." })
    if (r.required && new Set(r.required).size !== r.required.length)
      ctx.addIssue({ code: "custom", message: "Required checkpoint IDs must be unique." })
    if (r.module && !r.required)
      ctx.addIssue({ code: "custom", message: "List required checkpoint IDs for a recipe module." })
    const ids = r.steps?.flatMap((s) => ("id" in s ? [s.id] : [])) ?? []
    if (r.steps && (r.required || !ids.length || new Set(ids).size !== ids.length))
      ctx.addIssue({
        code: "custom",
        message: "Give every assertion a unique ID. Step recipes derive required IDs automatically.",
      })
    if (
      r.steps?.some((s) => s.op === "expect" && ["contains", "value"].includes(s.state) && !s.from && !s.text)
    )
      ctx.addIssue({ code: "custom", message: "A text or value check needs text or a fixture key." })
  })
export type Recipe = z.infer<typeof recipeSchema>
// An exact path, or a subtree when it ends in a slash. Root is always literal.
const scopedPaths = z
  .array(z.string().regex(/^\/(?!\/)[^\s?#\\]*$/))
  .max(40)
  .optional()
export const profileSchema = z
  .strictObject({
    url: z.union([httpUrl, z.literal("")]).default(""),
    sources: z.record(sourceId, sourceSchema).optional(),
    description: z.string().trim().max(200).default(""),
    ready: selector.optional(),
    accountReady: selector.optional(),
    signInHelper: z.string().regex(/^[a-z0-9_-]+\.mjs$/).optional(),
    locale: z.string().min(2).max(35).default("en-GB"),
    timezone: z.string().min(1).max(80).default("UTC"),
    widths: widths.default([390, 1280]),
    fixture: key.optional(),
    fixtures: z.record(key, z.record(key, z.string().max(4096))).default({}),
    // Older workspaces stored a template name. It has no bearing on the
    // meaning, visibility or use of a value.
    dataInfo: z
      .record(
        key,
        dataDetails.extend({ kind: z.string().optional() }).transform(({ kind, ...entry }) => entry),
      )
      .optional(),
    accounts: z.record(key, z.string().regex(/^[a-z0-9_-]+\.(?:json|mjs)$/)).default({}),
    accountInfo: z.record(key, accountDetails).optional(),
    skills: skillSettings.optional(),
    recipes: z.record(key, recipeSchema).default({}),
    screenshots: z.boolean().default(false),
    masks: z.array(selector).max(40).default([]),
    allowModels: z.boolean().default(false),
    resources: z.array(httpUrl).max(12).default([]),
    pauseRedirects: z.boolean().optional(),
    commitOrigins: z
      .array(
        httpUrl.refine(
          (s) => new URL(s).protocol === "https:" && new URL(s).origin === s,
          "Use an exact HTTPS origin without a trailing slash.",
        ),
      )
      .max(8)
      .optional(),
    // SPA read endpoints and agent writes are explicit opt-ins, separate from trusted journey permissions.
    readPaths: scopedPaths,
    agentWritePaths: scopedPaths,
    agentCommitPaths: scopedPaths,
    allowScripts: z.boolean().optional(),
    writePaths: z
      .array(z.string().regex(/^\/[^\s?#]*$/))
      .max(40)
      .default([]),
  })
  .superRefine((env, ctx) => {
    const sources = Object.values(env.sources ?? {})
    for (const [name, info] of Object.entries(env.accountInfo ?? {}))
      if (info.credential && (!env.accounts[name]?.endsWith(".mjs") || !env.accountReady))
        ctx.addIssue({ code: "custom", message: "A stored login needs a local helper and a signed-in marker." })
    if (sources.length > 40)
      ctx.addIssue({ code: "custom", message: "Use up to 40 evidence sources per environment." })
    if (
      !env.url &&
      (!env.sources ||
        sources.some((s) => s.kind === "http") ||
        Object.keys(env.recipes).length ||
        Object.keys(env.accounts).length)
    )
      ctx.addIssue({
        code: "custom",
        message: "A site address is required unless you use only local evidence sources.",
      })
  })
export type Profile = z.infer<typeof profileSchema>
export const configSchema = z.strictObject({
  environments: z.record(key, profileSchema).default({}),
  models: modelsSchema.default({}),
  runnerModel: roleSchema.shape.model.optional(),
})
export type Config = z.infer<typeof configSchema>

export const visibleRole = z.enum(["button", "heading", "link", "textbox", "checkbox", "combobox", "tab"])
export const MAX_STEPS = 200
export const checkpointId = key.refine(
  (v) => !["agent-outcome", "restricted", "unreached"].includes(v),
  "Reserved checkpoint ID",
)
export const aimSchema = z.strictObject({
  id: checkpointId,
  live: liveRuleSchema
    .optional()
    .describe(
      "For a relative browser check, read a live value and compare another checkpoint to that id. Never set on a file, source or timing check.",
    ),
  download: downloadSchema
    .optional()
    .describe(
      "Only for an explicitly requested single-click CSV, JSON or text download on a guest page. One comparison in the downloaded document.",
    ),
  title: label,
  expected: z.string().trim().min(1).max(600),
  condition: z
    .enum(["reversed-responses", "price-sum"])
    .optional()
    .describe(
      "Use reversed-responses for a requested late reply on a guest filter. Use price-sum to compare a displayed total with the sum of visible line amounts.",
    ),
  requirement: z.string().trim().min(1).max(600).optional(),
})
// Only a saved recording can compare a page with an API. Models never plan one.
export type Aim = z.infer<typeof aimSchema> & { api?: ApiMatch }
const recordedAim = aimSchema
  .extend({
    api: apiMatchSchema
      .optional()
      .describe("Compare a visible list with a registered JSON endpoint, using a match_api action."),
  })
  .refine(
    (c) => !c.api || !(c.live || c.download || c.condition),
    "Use one type of measurement per checkpoint.",
  )
const criterion = aimSchema.extend({ read: readSchema.optional() })
function validateLive(checks: z.infer<typeof criterion>[], ctx: z.RefinementCtx) {
  const known = new Map<string, string>()
  for (const [i, c] of checks.entries()) {
    if (c.download?.op === "same-list" && known.get(c.download.against!) !== "read-list")
      ctx.addIssue({
        code: "custom",
        path: [i, "download", "against"],
        message: "Choose a preceding read-list checkpoint as the export baseline.",
      })
    const rule = c.live
    if (!rule) continue
    const issue = (message: string) => ctx.addIssue({ code: "custom", path: [i, "live"], message })
    if (c.read || c.download || c.condition) issue("Use one type of measurement per checkpoint.")
    if (
      !rule.against &&
      !checks.some((next) => next.live?.against === c.id || next.download?.against === c.id)
    )
      issue("A live read needs a later comparison. Use an ordinary assertion for a fixed expectation.")
    if (rule.against) {
      const read =
        rule.op === "same-list"
          ? "read-list"
          : rule.op === "count-change"
            ? "read-count"
            : rule.op === "integer-change"
              ? "read-integer"
              : "read-text"
      if (known.get(rule.against) !== read)
        issue("Choose a preceding " + read + " checkpoint as the baseline.")
    }
    known.set(c.id, rule.op)
  }
}
export const probeSchema = z.strictObject({
  id: checkpointId,
  title: label,
  read: readSchema,
  requirement: aimSchema.shape.requirement,
})
export type Probe = z.infer<typeof probeSchema>
export const agentPlanSchema = z.strictObject({
  skills: skillUses.optional(),
  strategy: z.string().trim().min(1).max(900),
  steps: z.array(z.string().trim().min(1).max(340)).min(1).max(20),
  checkpoints: z
    .array(criterion)
    .min(1)
    .max(20)
    .refine((a) => new Set(a.map((c) => c.id)).size === a.length, "Give each checkpoint a unique id.")
    .superRefine(validateLive),
  gaps: z.array(z.string().trim().min(1).max(320)).max(10).default([]),
})
export type AgentPlan = z.infer<typeof agentPlanSchema>
// User-authored plans can stand on their own. A generated criterion needs a
// verifiable reference back to the text that the planner was actually given.
export function groundedPlanSchema(goal: string) {
  const items = acceptanceItems(goal)
  const quote = z
    .string()
    .trim()
    .min(1)
    .max(600)
    .refine((text) => goal.includes(text), "Copy an exact excerpt of the goal for this criterion.")
    .describe("The shortest verbatim clause in the goal that asks for this outcome.")
  return agentPlanSchema
    .extend({
      checkpoints: z
        .array(criterion.extend({ requirement: quote }))
        .min(1)
        .max(20)
        .refine((a) => new Set(a.map((c) => c.id)).size === a.length, "Give each checkpoint a unique id.")
        .superRefine(validateLive),
    })
    .superRefine((plan, ctx) => {
      if (plan.gaps.length) return
      const missing = unmappedItems(items, plan.checkpoints)
      if (missing.length)
        ctx.addIssue({
          code: "custom",
          path: ["checkpoints"],
          message:
            "Cover each acceptance criterion with its own quote or declare a gap. Missing: " +
            missing.join(" · ").slice(0, 480),
        })
    })
}
export const recordingSchema = z
  .strictObject({
    actions: z.array(actionSchema).min(1).max(MAX_STEPS),
    acceptedWording: z
      .array(
        z.strictObject({
          id: checkpointId,
          width: z.number().int().min(280).max(2560),
          quote: z
            .string()
            .min(1)
            .max(320)
            .refine((s) => !!s.trim()),
        }),
      )
      .min(1)
      .max(MAX_STEPS)
      .optional()
      .describe(
        "Explicitly accepted public wording for one recorded check and screen size. Other wording still needs review.",
      ),
    anchors: z
      .array(
        z
          .string()
          .regex(/^[a-f0-9]{24}$/)
          .nullable(),
      )
      .max(MAX_STEPS)
      .optional(),
    checkpoints: z.array(recordedAim).min(1).max(MAX_STEPS).superRefine(validateLive),
    waitMs: z
      .number()
      .int()
      .min(0)
      .max(10000)
      .optional()
      .describe("Let each comparison wait up to this long for the expected state. Omit to measure once."),
  })
  .refine(
    (r) => !r.anchors || r.anchors.length === r.actions.length,
    "Each action must have a matching guard entry.",
  )
export type Recording = z.infer<typeof recordingSchema>
export const requestSchema = z.strictObject({
  target: z
    .union([key, httpUrl.meta({ pattern: "^\\s*[Hh][Tt][Tt][Pp][Ss]?://\\S+" })])
    .describe("Saved environment name or a plain HTTP(S) URL without credentials or access tokens."),
  path: sitePath
    .optional()
    .describe(
      "Exact path on a saved website for a guest smoke test or response check. Omit to use its own address. Never changes the website or its other tests.",
    ),
  responseOnly: z
    .boolean()
    .optional()
    .describe("Measure only the exact target URL with one guest GET. No browser, cookies or redirects."),
  goal: z
    .string()
    .trim()
    .min(1)
    .max(12000)
    .describe("Requirement in plain text or Markdown. Include the observable acceptance criteria."),
  checks: z
    .array(key)
    .min(1)
    .max(16)
    .optional()
    .describe("Explicit check names. Omit for a new agent-led test. Use smoke alone for a guest page check."),
  widths: widths.optional().meta({
    uniqueItems: true,
    description: "Distinct viewport widths in CSS pixels. Omit for independent checks without a browser.",
  }),
  account: key.optional().describe("Saved sign-in name. Omit to use a guest session."),
  fixture: dataSelection
    .optional()
    .describe("One or more saved test data names. Never put the underlying values here."),
  environmentData: z
    .boolean()
    .optional()
    .describe("Set false to exclude optional environment data. Explicitly selected data stays selected."),
  // Saved tests retain the original set of optional entries. This list can
  // only narrow what the environment currently allows.
  availableData: z
    .array(key)
    .optional()
    .describe("Optional data names retained by a saved plan. Omit for a new test."),
  usePi: z
    .boolean()
    .optional()
    .describe(
      "Set true to use configured Pi roles, or false to prevent model calls. Omit to use the target defaults.",
    ),
  maxSteps: z.number().int().min(1).max(MAX_STEPS).optional(),
  scripts: z.boolean().optional(),
  screenshots: z.boolean().optional(),
  readPaths: profileSchema.shape.readPaths,
  skills: skillUses.optional(),
  allowSimulation: z.boolean().optional(),
  agentPlan: agentPlanSchema
    .optional()
    .describe("Plan from an earlier preview. Omit to let the planner design the test."),
  probes: z
    .array(probeSchema)
    .min(1)
    .max(40)
    .optional()
    .describe(
      "Checks against named sources, measured once per run. Use the source entry for a guest response check.",
    ),
  recording: recordingSchema
    .optional()
    .describe("Measured browser actions from a saved replay. Omit for a new test."),
  assertions: z
    .array(
      z.union([
        z.strictObject({ title: label, selector, text: z.string().min(1).max(400).optional() }),
        z.strictObject({ title: label, role: visibleRole, name: z.string().trim().min(1).max(200) }),
      ]),
    )
    .max(10)
    .optional(),
})
export type Request = z.infer<typeof requestSchema>
export type Outcome = "pass" | "fail" | "review" | "inconclusive"
export type Verdict = Outcome | "cancelled" | "running"
export type Effect = "inspect" | "interact" | "commit"
export type Check = {
  id: string
  title: string
  effect: Effect
  required: string[]
  instructions: string[]
  /** Browser checks run per viewport. Source checks apply to the whole test. */
  scope?: "run"
  probes?: Probe[]
  sources?: SourceInfo[]
  adapters?: Record<string, string>
}
export type Environment = {
  name: string
  description: string
  builtin: boolean
  host: string
  locale: string
  timezone: string
  widths: number[]
  fixtures: string[]
  skills?: SkillInfo[]
  fixtureFields: Record<string, string[]>
  dataInfo?: Record<string, DataDetails>
  accounts: string[]
  accountNames?: Record<string, string>
  automaticAccounts?: string[]
  canSaveLogin?: boolean
  loginAccounts?: string[]
  journeys: string[]
  checks: Check[]
  screenshots: boolean
  allowModels: boolean
  allowScripts?: boolean
  resources?: string[]
  readPaths?: string[]
  agentWritePaths?: string[]
  agentCommitPaths?: string[]
  commitOrigins?: string[]
  defaultFixture?: string
  sources?: SourceInfo[]
  localOnly?: boolean
}
export type Plan = {
  version: 1
  request: Request
  target: string
  destination?: string
  goal: string
  checks: Check[]
  widths: number[]
  effect: Effect
  screenshots: boolean
  locale: string
  timezone: string
  warnings: string[]
  coverageGaps: string[]
  /** Rebuild inferred assertions from the original checklist when editing. */
  visibilityChecklist?: true
  revision: string
  contextRevision?: string
  skills?: SkillUse[]
  pendingSimulation?: true
  models: Models
  agent?: AgentPlan
  maxSteps?: number
  scripts?: boolean
  inputKeys?: string[]
  /** Names only. Offered to the agent, never required to pass a test. */
  availableData?: string[]
  previewUsage?: ReturnType<typeof usageTotals>
  retestFrom?: string
  source: "rules" | "explicit" | "pi"
  fixture?: DataSelection
  account?: string
}
const fraction = z.number().min(0).max(1)
export const regionsSchema = z
  .array(
    z
      .strictObject({
        x: fraction,
        y: fraction,
        width: fraction.positive(),
        height: fraction.positive(),
      })
      .refine((b) => b.x + b.width <= 1.000001 && b.y + b.height <= 1.000001),
  )
  .min(1)
  .max(regionLimit)
  .describe("Visible element bounds as fractions of image width and height, measured from the top left.")

export const wordingReview = z.strictObject({
  conclusion: z.enum(["supports", "contradicts", "unclear"]),
  explanation: z.string().trim().min(1).max(400),
})
export type WordingReview = z.infer<typeof wordingReview>
export type WordingNote = { id: string; width: number; review: WordingReview }
export type Finding = {
  id: string
  title: string
  status: Outcome
  expected: string
  actual: string
  advice?: string
  wording?: string
  evidence?: string
  regions?: z.infer<typeof regionsSchema>
  steps?: string[]
  blockedBy?: Blocker
  blockedDetails?: string[]
  network?: NetworkEvidence
  source?: "browser" | "audit" | "observation" | "completion" | "source"
  proof?: SourceProof
  downloadProof?: DownloadProof
  listProof?: ListProof
  apiProof?: ApiProof
  sumProof?: SumProof
  priceProof?: PriceProof
  live?: LiveRule
  order?: OrderProof
}
export type Row = Finding & {
  check: string
  width?: number
  time: number
  quality?: true
  wordingReview?: WordingReview
}
export type Progress = { at: number; text: string; kind: "step" | "agent" | "warning" | "system" }
export type Coverage = { reached: number; required: number; missing: string[] }
export type Activity = {
  at: number
  role: Role
  tool: string
  description: string
  width?: number
  step?: number
  checkpoint?: Aim
  error?: boolean
}
export type Run = {
  id: string
  plan: Plan
  started: string
  ended?: string
  stopReason?: "interrupted" | "worker" | "timeout"
  verdict: Verdict
  browser?: string
  rows: Row[]
  /** Computed for the local web view, including runs saved before the storyboard. */
  imageHashes?: Record<string, string>
  /** Optional reporter refresh for display only. Original notes stay in the run. */
  updatedSummary?: string
  events: Progress[]
  coverage: Coverage
  notes: Partial<Record<Role, string>>
  trace?: Span[]
  version?: string
  activity?: Activity[]
  scratch?: { name: string; bytes: number }[]
  baseline?: string
  recordings?: Record<number, Recording>
  /** Only entries actually referenced by browser actions. */
  dataUsed?: string[]
  dataRevision?: string
  skills?: SkillResult[]
  previous?: string
  /** Saved test selected for this run, retained locally across replays. */
  saved?: string
}
export type RunMode = "agent" | "recording" | "retest" | "checks"
export type Listing = Pick<
  Run,
  "id" | "started" | "ended" | "verdict" | "coverage" | "previous" | "saved"
> & {
  goal: string
  target: string
  mark?: import("./marker.ts").Marker
  counts: Record<Outcome, number>
  behavior?: Verdict
  mode?: RunMode
  durationMs?: number
  effect: Effect
  widths: number[]
  // Used to compare repeats and later results of the same saved test.
  // It covers the steps, checks, data and setup.
  definition?: string
}
export type SavedCase = {
  // Preview a submitting case as such. Starting it always needs fresh approval.
  requiresCommit?: true
  name: string
  request: Request
  revision: string
  updated: string
  prepared?: Record<string, string>
}
export type CollectionItem = { run: string } | { test: string }
const amount = z.number().finite().nonnegative()
export const usageSchema = z.strictObject({
  calls: amount,
  metered: amount,
  priced: amount,
  input: amount,
  output: amount,
  cacheRead: amount,
  cacheWrite: amount,
  reasoning: amount.optional(),
  total: amount,
  usd: amount.optional(),
  pricing: z.enum(["estimate", "provider", "mixed", "unavailable"]),
})
export const batchSchema = z.strictObject({
  recheck: z.literal(true).optional(),
  remaining: z.literal(true).optional(),
  usage: usageSchema.optional(),
  usageIncomplete: z.literal(true).optional(),
  id: z.uuidv4(),
  started: z.iso.datetime(),
  ended: z.iso.datetime().optional(),
  items: z.array(
    z.strictObject({
      test: key,
      before: z
        .strictObject({ run: z.uuidv4(), verdict: z.enum(["fail", "review", "inconclusive"]) })
        .optional(),
      run: z.uuidv4().optional(),
      verdict: z.enum(["pass", "review", "fail", "inconclusive", "cancelled", "running"]).optional(),
      behavior: z.enum(["pass", "review", "fail", "inconclusive", "cancelled", "running"]).optional(),
    }),
  ),
  skipped: z.array(z.strictObject({ name: key, reason: z.string() })),
  cancelled: z.boolean().optional(),
  error: z.string().optional(),
})
export type Batch = z.infer<typeof batchSchema>
export type Collection = {
  batch?: Batch
  id: string
  title: string
  description: string
  runs: string[]
  tests: string[]
  updated: string
  revision: string
}
export type Catalog = {
  localProjects?: boolean
  checking?: { id: string; multiple: boolean; stopping: boolean }
  restarted?: true
  planning?: { id: string; stage: string }
  collections: (Collection & { status: import("./case-history.ts").CollectionStatus })[]
  environments: Environment[]
  unavailableCases: string[]
  cases: (SavedCase & {
    latest?: Pick<Listing, "id" | "started" | "verdict" | "behavior"> & {
      correction?: NonNullable<Listing["mark"]>["correction"]
    }
    // The setup changed after this result, so it no longer describes the test.
    stale?: true
  })[]
  runs: Listing[]
  models: Models
  active?: string
  pi: boolean
  runtimes?: string[]
  defaultModel?: string
  runnerModel?: string
  piModel?: string
  exampleRequest: string
}
export type Message =
  | { type: "span"; span: Span }
  | { type: "skill"; result: SkillResult }
  | { type: "host"; name: string; visit: HostVisit }
  | { type: "data"; name: string; revision: string }
  | { type: "recording"; width: number; recording: Recording }
  | { type: "activity"; activity: Activity }
  | { type: "scratch"; files: NonNullable<Run["scratch"]> }
  | { type: "event"; event: Progress }
  | { type: "row"; row: Row }
  | { type: "wording"; note: WordingNote }
  | { type: "browser"; version: string }
  | { type: "note"; role: Role; text: string }
  | { type: "finished" }
export class InputError extends Error {}
export function explain(error: unknown): string {
  if (error instanceof InputError) return error.message
  if (error instanceof z.ZodError)
    return error.issues
      .slice(0, 4)
      .map((i) => [i.path.join("."), i.message].filter(Boolean).join(" — "))
      .join(". ")
  if (error instanceof SyntaxError) return "Invalid JSON. Check the quotes and commas."
  return "Could not complete the operation. Check your local configuration, browser and file permissions."
}
