import { createHash } from "node:crypto"
import type { Page, Request } from "playwright-core"
import { z } from "zod"
import type { Traffic } from "./browser.ts"
import { networkAction } from "./network-summary.ts"

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "OTHER"] as const
const limit = 12
export const networkSchema = z
  .array(
    z.strictObject({
      method: z.enum(methods),
      status: z.number().int().min(400).max(999),
      resource: z.enum(["page", "data", "asset", "other"]),
      origin: z.enum(["entry", "external"]),
      step: z.number().int().min(1).max(200).optional(),
      beforeInteraction: z.literal(true).optional(),
      laterStatus: z.number().int().min(200).max(299).optional(),
    }),
  )
  .max(limit)
export type NetworkEvidence = z.infer<typeof networkSchema>
type Observation = NetworkEvidence[number]
export type NetworkContext = { step?: number }
export type ResponseIssue = Omit<Observation, "step" | "beforeInteraction"> & { context?: NetworkContext }

function resource(request: Request): Observation["resource"] {
  switch (request.resourceType()) {
    case "document":
      return "page"
    case "xhr":
    case "fetch":
      return "data"
    case "stylesheet":
    case "image":
    case "media":
    case "font":
    case "script":
      return "asset"
    default:
      return "other"
  }
}

// Associate responses with the interaction at request start, even if a different
// control has focus when they finish. Pair requests within one guest context only.
// Neither the address nor its transient comparison key leaves this listener.
export function trackResponses(page: Page, entry: string, traffic: Traffic, foreground = () => true) {
  const starts = new WeakMap<Request, { sequence: number; context?: NetworkContext }>()
  const pending = new WeakMap<ResponseIssue, { key: string; after: number }>()
  let sequence = 0
  const origin = new URL(entry).origin
  // Requests started by a background tab do not belong to the action
  // currently being performed in the foreground tab.
  page.on("request", (request) =>
    starts.set(request, { sequence: ++sequence, context: foreground() ? traffic.interaction : {} }),
  )
  page.on("response", (response) => {
    const code = response.status()
    if (code < 400 && (!traffic.issues?.length || code < 200 || code >= 300)) return
    const request = response.request()
    const began = starts.get(request)
    const method = request.method()
    const key = createHash("sha256")
      .update(method + " " + request.url())
      .digest("hex")
    if (code < 400) {
      // A late reply to an earlier request does not count as a later success.
      if (began)
        for (const problem of traffic.issues ?? []) {
          const candidate = pending.get(problem)
          if (candidate?.key === key && began.sequence > candidate.after) {
            problem.laterStatus = code
            pending.delete(problem)
          }
        }
      return
    }
    traffic.failures++
    const counts = (traffic.httpErrors ??= {})
    counts[code] = (counts[code] ?? 0) + 1
    const issues = (traffic.issues ??= [])
    const problem: ResponseIssue = {
      method: methods.find((v) => v === method) ?? "OTHER",
      status: code,
      resource: resource(request),
      origin: new URL(request.url()).origin === origin ? "entry" : "external",
      context: began?.context,
    }
    pending.set(problem, { key, after: sequence })
    // Preserve the start of the journey and the most recent failures.
    if (issues.length === limit) issues.splice(3, 1)
    issues.push(problem)
  })
}

export function httpEvidence(traffic: Traffic): NetworkEvidence | undefined {
  return traffic.issues?.map(({ context, ...item }) => ({
    ...item,
    ...(!context ? { beforeInteraction: true as const } : context.step ? { step: context.step } : {}),
  }))
}

export function httpDetail(traffic: Traffic, steps: string[] = []) {
  const events = httpEvidence(traffic)
  if (!events?.length) return ""
  const omitted = traffic.failures - events.length
  const lines: { item: Observation; count: number; position: number }[] = []
  for (const [index, item] of events.entries()) {
    const last = lines.at(-1)
    if (last && !(index === 3 && omitted > 0) && JSON.stringify(last.item) === JSON.stringify(item))
      last.count++
    else lines.push({ item, count: 1, position: index })
  }
  const statements = lines.map(({ item, count, position }) => {
    const short = networkAction(item.step, steps)
    const when = item.beforeInteraction
      ? " before the first interaction"
      : item.step
        ? " at step " + item.step + (short ? " (“" + short + "”)" : "")
        : ""
    const host = item.origin === "external" ? " to another origin" : ""
    return (
      (omitted > 0 && position === 3 ? omitted + " more unsuccessful responses omitted. " : "") +
      (count > 1 ? count + " " + item.method + " requests" : item.method) +
      host +
      " returned HTTP " +
      item.status +
      when +
      "." +
      (item.laterStatus
        ? (count > 1 ? " For each failure, a later " : " A later ") +
          item.method +
          " to the same address returned HTTP " +
          item.laterStatus +
          "."
        : "")
    )
  })
  return statements.join(" ")
}
