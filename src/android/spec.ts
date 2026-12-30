import { z } from "zod"

// Shared by the local runner and the browser. There are deliberately no
// file paths, shell commands, credentials, coordinates or device options here.
export const packageSchema = z
  .string()
  .max(220)
  .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/, "Use an Android application ID.")
  .refine((value) => value !== "qa.workbench.inspect", "Choose an app other than the inspector.")

const line = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Cs}\u2028\u2029]+$/u)
const title = line.optional()
const stepSchema = z.discriminatedUnion("action", [
  z
    .strictObject({
      action: z.enum(["tap", "visible"]),
      title,
      label: line.describe("One exact line of visible text or accessibility description.").optional(),
      id: z
        .string()
        .max(128)
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Use the resource name without a prefix.")
        .describe("Resource name in this app, without the package or :id/ prefix.")
        .optional(),
      timeoutMs: z.number().int().min(500).max(30_000).optional(),
    })
    .refine((s) => Boolean(s.label) !== Boolean(s.id), "Specify either one label or one resource ID.")
    .meta({ oneOf: [{ required: ["label"] }, { required: ["id"] }] }),
  z.strictObject({
    action: z.literal("type"),
    title,
    text: z
      .string()
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9 .@_-]*$/, "Use short synthetic text starting with a letter or digit.")
      .describe("Only synthetic text. It can appear in screenshots."),
  }),
  z.strictObject({ action: z.enum(["back", "relaunch"]), title }),
  z.strictObject({
    action: z.literal("permission"),
    title,
    choice: z.enum(["allow", "deny"]),
    optional: z.boolean().optional(),
  }),
])

export const journeySchema = z.strictObject({
  title: line,
  package: packageSchema,
  steps: z
    .array(stepSchema)
    .min(1)
    .max(24)
    .refine((steps) => steps.at(-1)?.action === "visible", "Finish with a visible check.")
    .describe("Finish with a visible check. A relaunch reboots this virtual phone without clearing data."),
})
export type Journey = z.infer<typeof journeySchema>
export type Step = Journey["steps"][number]
export type Observation = {
  index: number
  title: string
  status: "pass" | "fail" | "inconclusive"
  reason: string
  image?: string
}

export function stepTitle(step: Step): string {
  if (step.title) return step.title
  switch (step.action) {
    case "tap":
    case "visible":
      return (
        (step.action === "tap" ? "Tap " : "See ") + (step.label ? "“" + step.label + "”" : "ID " + step.id)
      )
    case "type":
      return "Enter synthetic text"
    case "back":
      return "Press Back"
    case "relaunch":
      return "Reboot the virtual phone and reopen the app"
    case "permission":
      return (
        (step.choice === "allow" ? "Allow" : "Deny") + " permission" + (step.optional ? " if prompted" : "")
      )
  }
}
