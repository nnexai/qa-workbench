import { z } from "zod"
import { key } from "./keys.ts"

const note = z.string().trim().min(1).max(640)
export const guidance = z.strictObject({
  title: z.string().trim().min(1).max(80).optional(),
  description: note,
  instructions: z.string().trim().min(1).max(12000),
})
export const skillNote = z.string().trim().max(4000)
const installed = z.union([z.literal("local"), z.strictObject({ local: z.literal(true), note: skillNote })])
export const skillSettings = z.record(key, z.union([installed, guidance]))
export function isInstalled(
  value: z.infer<typeof skillSettings>[string] | undefined,
): value is z.infer<typeof installed> {
  return value === "local" || (!!value && "local" in value)
}
const names = z
  .array(key)
  .max(20)
  .refine((a) => a.length === new Set(a).size, "Do not repeat a field name.")
export const skillManifest = z
  .strictObject({
    kind: z.enum(["live", "supplied", "simulated"]),
    locale: z.string().trim().min(2).max(35).optional(),
    inputs: z.record(key, note).default({}),
    references: names.default([]),
    required: names.default([]),
    fields: names.default([]),
    data: names.default([]),
    blockers: z.record(key, note).optional(),
    signals: z.record(key, z.string().trim().min(1).max(240)).optional(),
  })
  .superRefine((m, ctx) => {
    if (
      Object.keys(m.inputs).length > 20 ||
      [...m.required, ...m.references].some((k) => !Object.hasOwn(m.inputs, k))
    )
      ctx.addIssue({
        code: "custom",
        message: "Declare up to 20 inputs and list only those in required and references.",
      })
    if (m.blockers && (m.kind !== "simulated" || Object.keys(m.blockers).length > 20))
      ctx.addIssue({ code: "custom", message: "Only a simulated host can declare host blockers." })
    if (
      m.signals &&
      (m.kind !== "simulated" || !Object.keys(m.signals).length || Object.keys(m.signals).length > 20)
    )
      ctx.addIssue({
        code: "custom",
        message: "A simulated host can declare one to twenty interaction labels.",
      })
  })
export const skillUse = z.strictObject({
  name: key,
  args: z
    .record(key, z.string().trim().min(1).max(240))
    .default({})
    .describe(
      "Public parameters for this request. Omit unspecified optional inputs. Never supply private values, code or URLs.",
    ),
})
export const skillUses = z
  .array(skillUse)
  .min(1)
  .max(6)
  .refine((a) => a.length === new Set(a.map((s) => s.name)).size, "Use each skill at most once in a test.")
  .describe("Use only applicable skills listed by this environment. Omit this property for ordinary tests.")
export const blocker = z.enum(["workbench", "setup", "input", "dependency"])
export type Blocker = z.infer<typeof blocker>
export type SkillUse = z.infer<typeof skillUse>
export type SkillKind = "guidance" | z.infer<typeof skillManifest>["kind"]
export type SkillInfo = {
  title?: string
  name: string
  kind: SkillKind
  locale?: string
  description: string
  inputs?: Record<string, string>
  references?: string[]
  required?: string[]
  fields?: string[]
  data?: string[]
  unavailable?: true
  editable?: true
  hasNote?: true
}
export const hostVisit = z.strictObject({
  check: z.string(),
  width: z.number().int().min(1),
  observed: z.array(z.strictObject({ name: key, label: z.string() })).max(20),
})
export type HostVisit = z.infer<typeof hostVisit>
export type SkillResult = {
  name: string
  kind: SkillKind
  status: "ready" | "blocked"
  summary: string
  ms: number
  blockedBy?: Blocker
  hostVisits?: HostVisit[]
}
