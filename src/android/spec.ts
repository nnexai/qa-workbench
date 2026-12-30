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
const resource = z
  .string()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Use the resource name without a prefix.")
  .describe("Resource name in this app, without the package or :id/ prefix.")
const label = line.describe("One exact line of visible text or accessibility description.")
const oneTarget = (s: { label?: string; id?: string }) => Boolean(s.label) !== Boolean(s.id)
const oneTargetMessage = "Specify either one label or one resource ID."
const oneTargetSchema = { oneOf: [{ required: ["label"] }, { required: ["id"] }] }

// Pages of the reviewed staging policy only. The registry matches each origin
// and path to a route. No selectors, scripts or addresses belong in a step.
const webStep = z
  .strictObject({
    action: z.enum(["webTap", "webVisible"]),
    title,
    id: z
      .string()
      .max(128)
      .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, "Use one plain HTML ID.")
      .describe("HTML id of one element on the page."),
    path: z
      .string()
      .max(256)
      .regex(/^\/[A-Za-z0-9._~/-]*$/)
      .refine(
        (value) => !value.includes("//") && !value.split("/").some((part) => part === "." || part === ".."),
        "Use one literal path from the staging policy.",
      )
      .describe("Exact page path, listed as a route in the staging policy."),
    origin: z
      .number()
      .int()
      .min(0)
      .max(4)
      .describe("Position in the reviewed staging origins. 0, the environment's own site, if omitted.")
      .optional(),
    label: line.describe("The element's whole rendered text. Runs of whitespace count as one space.").optional(),
    timeoutMs: z.number().int().min(500).max(30_000).optional(),
  })
  .meta({ description: "One element in the tested app's own debuggable WebView. Needs Android staging." })

export const scrollLimit = { standard: 10, most: 20 }
const stepSchema = z.discriminatedUnion("action", [
  z
    .strictObject({
      action: z.enum(["tap", "visible"]),
      title,
      label: label.optional(),
      id: resource.optional(),
      timeoutMs: z.number().int().min(500).max(30_000).optional(),
    })
    .refine(oneTarget, oneTargetMessage)
    .meta(oneTargetSchema),
  z
    .strictObject({
      action: z.literal("scroll"),
      title,
      direction: z.enum(["down", "up"]).describe("Down moves toward later content. Up moves back."),
      label: label.optional(),
      id: resource.optional(),
      maxScrolls: z
        .number()
        .int()
        .min(1)
        .max(scrollLimit.most)
        .describe("Most pages to scroll. " + scrollLimit.standard + " if omitted.")
        .optional(),
      within: resource
        .describe("Resource name of the scrolling area. Search and scroll only there.")
        .optional(),
    })
    .refine(oneTarget, oneTargetMessage)
    .meta({
      ...oneTargetSchema,
      description: "Scroll until exactly one match is visible. It never taps. Follow it with a tap or visible step.",
    }),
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
  webStep,
])

export const journeySchema = z.strictObject({
  title: line,
  package: packageSchema,
  steps: z
    .array(stepSchema)
    .min(1)
    .max(24)
    .refine((steps) => ["visible", "webVisible"].includes(steps.at(-1)?.action ?? ""), "Finish with a visible check.")
    .describe("Finish with a visible or webVisible check. A relaunch reboots this virtual phone without clearing data."),
})
export type Journey = z.infer<typeof journeySchema>
export type Step = Journey["steps"][number]
export type WebStep = Extract<Step, { action: "webTap" | "webVisible" }>
export type NativeStep = Exclude<Step, WebStep>
export const isWebStep = (step: Step): step is WebStep => step.action === "webTap" || step.action === "webVisible"
export type Observation = {
  index: number
  title: string
  status: "pass" | "fail" | "inconclusive"
  reason: string
  image?: string
}

export const targetName = (step: { label?: string; id?: string }) =>
  step.label ? "“" + step.label + "”" : "ID " + step.id

export function stepTitle(step: Step): string {
  if (step.title) return step.title
  switch (step.action) {
    case "tap":
    case "visible":
      return (step.action === "tap" ? "Tap " : "See ") + targetName(step)
    case "webTap":
    case "webVisible":
      return (step.action === "webTap" ? "Tap " : "See ") + targetName(step) + " on " + step.path
    case "scroll":
      return "Scroll " + step.direction + " to " + targetName(step)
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
