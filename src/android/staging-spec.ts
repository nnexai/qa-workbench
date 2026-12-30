import { z } from "zod"
import { key } from "../keys.ts"

// Public by design. No URLs with credentials, parameter values, bearer
// tokens, headers, backend response bodies or executable hooks in a plan.
export const firstDevicePort = 18766
export const deviceOrigin = (index: number) => "http://127.0.0.1:" + (firstDevicePort + index)
const origin = z.string().max(512).refine((value) => {
  try {
    const url = new URL(value)
    return url.origin === value && (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  } catch {
    return false
  }
}, "Use an exact HTTPS origin, or an HTTP loopback origin for local testing.")
const path = z.string().max(256).regex(/^\/[A-Za-z0-9._~/-]*$/)
  .refine((value) => !value.includes("//") && !value.split("/").some((part) => part === "." || part === ".."),
    "Use one literal path. Prefixes and wildcards are not supported.")
const fields = z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9._~-]{0,62}$/)).max(32)
  .refine((a) => new Set(a).size === a.length, "List each field once.")
const assertion = z.strictObject({
  path,
  pointer: z.string().max(192).regex(/^(?:\/[A-Za-z0-9._-]+){1,12}$/),
  equals: z.union([z.boolean(), z.int()]),
})
const rule = z.strictObject({
  origin: origin.optional().describe("Additional approved origin. Omit for the environment's own site."),
  method: z.enum(["GET", "POST"]),
  path,
  query: fields.default([]).describe("Only these query keys can be supplied, at most once each."),
  body: z.enum(["none", "form", "json"]).default("none"),
  fields: fields.default([]).describe("Exact top-level fields for a form or flat JSON object."),
  bearer: z.boolean().default(false).describe("Permit a test app's own Bearer header on this endpoint only."),
  required: z.boolean().default(true),
  limit: z.int().min(1).max(64).default(1),
}).superRefine((r, ctx) => {
  if (r.method === "GET" && r.body !== "none")
    ctx.addIssue({ code: "custom", message: "Only a POST can have a body." })
  if ((r.body === "none") !== !r.fields.length)
    ctx.addIssue({ code: "custom", message: "List the exact keys for a form or JSON body." })
})
export const stagingPolicy = z.strictObject({
  format: z.literal("qa.android.staging/v1"),
  routes: z.array(rule).min(1).max(40),
  verify: assertion.optional().describe("Check backend state for this run after a successful journey."),
  cleanup: z.strictObject({
    path: path.describe("An idempotent POST on the primary site, scoped by X-QA-Run-Id."),
    verify: assertion.describe("Confirm the backend state after releasing the test resource."),
  }).optional(),
  screenshots: z.boolean().default(false).describe("Only for synthetic data on sites with screenshots enabled."),
}).refine((p) => p.routes.some((r) => r.required), "Require at least one request from the app.")
  // The full binding goes into the phone receipt alongside up to 24
  // observations. Refuse an oversized policy before it can run.
  .refine((p) => JSON.stringify(p, null, 2).length <= 48 * 1024, "Keep the staging policy under 48 KiB.")
export type StageRule = z.infer<typeof rule>
export type StageAssertion = z.infer<typeof assertion>
export type StagePolicy = z.infer<typeof stagingPolicy>

export const stagingBinding = z.strictObject({
  environment: key,
  origins: z.array(origin).min(1).max(5),
  policy: stagingPolicy,
  requiresCommit: z.boolean(),
  binding: z.string().regex(/^[0-9a-f]{64}$/),
})
export type StagingBinding = z.infer<typeof stagingBinding>

// Include only counts and reviewed policy in evidence. Never remember
// device-supplied path strings from requests, even for refused requests.
export const stagingProof = stagingBinding.extend({
  run: z.uuidv4(),
  traffic: z.array(z.strictObject({
    received: z.int().min(0).max(64),
    delivered: z.int().min(0).max(64),
  })).min(1).max(40),
  blocked: z.int().nonnegative(),
  errors: z.int().nonnegative(),
  verification: z.enum(["not requested", "not run", "matched", "mismatch", "unavailable"]),
  cleanup: z.enum(["not requested", "not needed", "pending", "verified", "unconfirmed"]),
})
export type StageProof = z.infer<typeof stagingProof>

export function completeTraffic(stage: StageProof) {
  return !stage.blocked && !stage.errors && stage.traffic.length === stage.policy.routes.length &&
    stage.traffic.every(({ received, delivered }, i) => {
      const rule = stage.policy.routes[i]!
      return received <= rule.limit && received === delivered && (!rule.required || delivered > 0)
    })
}
