import { z } from "zod"

export const key = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,47}$/, "Use a short lowercase name with letters, digits and hyphens.")
  .refine((k) => !Object.hasOwn(Object.prototype, k), "Reserved name")
const label = z.string().trim().min(1).max(240)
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
const roleSchema = z.strictObject({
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
export const profileSchema = z.strictObject({
  url: httpUrl,
  description: z.string().trim().max(200).default(""),
  ready: selector.optional(),
  accountReady: selector.optional(),
  locale: z.string().min(2).max(35).default("en-GB"),
  timezone: z.string().min(1).max(80).default("UTC"),
  widths: widths.default([390, 1280]),
  fixture: key.optional(),
  fixtures: z.record(key, z.record(key, z.string().max(4096))).default({}),
  accounts: z.record(key, z.string().regex(/^[a-z0-9_-]+\.json$/)).default({}),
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
  // Only trusted, named recipes may write. All plain URL and built-in page probes observe only.
  writePaths: z
    .array(z.string().regex(/^\/[^\s?#]*$/))
    .max(40)
    .default([]),
})
export type Profile = z.infer<typeof profileSchema>
export const configSchema = z.strictObject({
  environments: z.record(key, profileSchema).default({}),
  models: modelsSchema.default({}),
})
export type Config = z.infer<typeof configSchema>

export const visibleRole = z.enum(["button", "heading", "link", "textbox", "checkbox", "combobox", "tab"])
export const requestSchema = z.strictObject({
  target: z.union([key, httpUrl]),
  goal: z.string().trim().min(1).max(1500),
  checks: z.array(key).min(1).max(16).optional(),
  widths: widths.optional(),
  account: key.optional(),
  fixture: key.optional(),
  usePi: z.boolean().default(false),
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
  accounts: string[]
  journeys: string[]
  checks: Check[]
  screenshots: boolean
  allowModels: boolean
  defaultFixture?: string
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
  revision: string
  models: Models
  source: "rules" | "explicit" | "pi"
  fixture?: string
  account?: string
}
export type Finding = {
  id: string
  title: string
  status: Outcome
  expected: string
  actual: string
  advice?: string
  evidence?: string
  steps?: string[]
}
export type Row = Finding & { check: string; width: number; time: number }
export type Progress = { at: number; text: string; kind: "step" | "agent" | "warning" | "system" }
export type Coverage = { reached: number; required: number; missing: string[] }
export type Run = {
  id: string
  plan: Plan
  started: string
  ended?: string
  verdict: Verdict
  browser?: string
  rows: Row[]
  events: Progress[]
  coverage: Coverage
  notes: Partial<Record<Role, string>>
  previous?: string
}
export type Listing = Pick<Run, "id" | "started" | "ended" | "verdict" | "coverage" | "previous"> & {
  goal: string
  target: string
  counts: Record<Outcome, number>
  effect: Effect
  widths: number[]
}
export type SavedCase = { name: string; request: Request; revision: string; updated: string }
export type Catalog = {
  environments: Environment[]
  cases: SavedCase[]
  runs: Listing[]
  models: Models
  active?: string
  pi: boolean
  exampleRequest: string
}
export type Message =
  | { type: "event"; event: Progress }
  | { type: "row"; row: Row }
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
