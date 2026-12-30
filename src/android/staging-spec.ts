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
  // No default, so earlier policies keep their exact form and binding.
  expectStatus: z.union([z.int().min(200).max(299), z.int().min(400).max(499)]).optional()
    .describe("Pass on only this exact 2xx or 4xx status, on every call. Omit to allow any 2xx or a reviewed redirect."),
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

// The first obstacle in a run, as a fixed kind. It can point at a reviewed
// route, never at what the phone asked for. The status is the backend's.
const problem = z.strictObject({
  kind: z.enum([
    // Refused before anything was sent to staging.
    "request", "route", "query", "authorization", "body", "limit",
    // An approved request that did not complete.
    "permissions", "transport", "response", "status", "redirect", "disconnected",
  ]),
  route: z.int().min(0).max(39).optional(),
  status: z.int().min(0).max(999).optional(),
})
export type StageProblem = z.infer<typeof problem>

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
  // Absent without an obstacle, and in reports from before it was recorded.
  problem: problem.optional(),
  verification: z.enum(["not requested", "not run", "matched", "mismatch", "unavailable"]),
  cleanup: z.enum(["not requested", "not needed", "pending", "verified", "unconfirmed"]),
}).refine(({ problem: p, blocked, errors, policy }) =>
  !p || (blocked + errors > 0 && (p.route === undefined || p.route < policy.routes.length)),
"The recorded staging problem does not match its counts or routes.")
export type StageProof = z.infer<typeof stagingProof>

export function completeTraffic(stage: StageProof) {
  return !stage.blocked && !stage.errors && stage.traffic.length === stage.policy.routes.length &&
    stage.traffic.every(({ received, delivered }, i) => {
      const rule = stage.policy.routes[i]!
      return received <= rule.limit && received === delivered && (!rule.required || delivered > 0)
    })
}

/** What first got in the way and what to do about it, in fixed wording. */
export function stageProblem({ problem: p, policy }: StageProof): string | undefined {
  if (!p) return
  const rule = p.route === undefined ? undefined : policy.routes[p.route]
  const name = rule ? rule.method + " " + (rule.origin ?? "") + rule.path : "A staging request"
  const status = p.status === undefined ? "an unsupported status" : "HTTP " + p.status
  const text = {
    request: "The phone made a connection the gateway does not support. Use complete, plain HTTP/1.1 requests to the 127.0.0.1 address and port in the review, without chunked or compressed bodies.",
    route: "The app requested a method and path that are not listed for that phone port. Compare its requests with the reviewed routes, and add the exact route only if it is expected.",
    query: name + " had a query key that is unlisted or repeated. Compare the app's keys with this route's query list.",
    authorization: name + (rule?.bearer
      ? " had an Authorization header that is not a valid Bearer token. Other schemes are not supported."
      : " had an Authorization header, but this route does not allow one. Set bearer on the route only if the test app should sign in there."),
    body: name + (rule?.body === "none"
      ? " had a body, but this route does not allow one. Review its body type and fields."
      : " had a body that does not match the policy. Check its Content-Type, its exact " +
        (rule?.body === "form" ? "form" : "flat JSON") + " fields and the 64 KiB limit."),
    limit: rule
      ? name + " was requested more often than its limit of " + rule.limit + ". Look for retries or repeated loads, and raise the limit only if they are expected."
      : "The app exceeded the gateway's limit of 128 requests per run or 8 at once. Look for retries or polling.",
    permissions: name + " was not sent because the environment's staging permissions changed during the run. Review them and register the journey again.",
    transport: name + " got no complete response from staging. Check that the site is running and reachable from this computer, its certificate, and that it answers within 12 seconds.",
    response: name + " returned a response the gateway cannot pass on. It has to be complete, uncompressed and within 2 MiB, or 16 MiB for the whole run.",
    status: name + " returned " + status + (rule?.expectStatus === undefined ? ""
      : ", but this route expects exactly HTTP " + rule.expectStatus + " on every call") +
      ". Check the staging service's logs for this run ID." +
      (p.status === 401 || p.status === 403 ? " The gateway forwards only a reviewed Bearer token, not cookies or other app headers." : ""),
    redirect: name + " returned a redirect (" + status + ") that the policy does not allow. Its exact destination and query keys need a route, and a POST or Bearer request cannot move to another origin.",
    disconnected: name + " was closed by the phone before its response arrived. Check for an app timeout, or add a step that waits for the result.",
  }[p.kind]
  return "First staging problem · " + text
}
