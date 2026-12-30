import { z } from "zod"
import { key } from "./keys.ts"
import { listOrder } from "./actions.ts"

// Requests select a registered source by name. Only the local configuration
// contains the address, file path or trusted adapter entry point.
export const sourceId = key.refine((s) => s !== "entry", "The name entry is reserved for the target URL.")
export const sourceFormat = z.enum(["json", "text", "csv"])
const common = {
  title: z.string().trim().min(1).max(100),
  note: z.string().trim().max(800).optional(),
  // By default compare in memory and expose only a match or a mismatch.
  showValues: z.boolean().optional(),
}
export const sitePath = z
  .string()
  .max(1024)
  .regex(/^\/(?!\/)[^\s?#\\]*$/, "Use an exact path on this site without a query string.")
  .refine((s) => {
    try {
      return !/%(?:2e|2f|5c|00)/i.test(s) && new URL(s, "https://example.invalid").pathname === s
    } catch {
      return false
    }
  }, "Use a plain path without traversal or encoded separators.")
export const httpSource = z.strictObject({
  ...common,
  kind: z.literal("http"),
  path: sitePath,
  format: sourceFormat.optional(),
})
export const fileSource = z.strictObject({
  ...common,
  kind: z.literal("file"),
  file: z
    .string()
    .max(2048)
    .regex(/^\/[^\0\r\n]+$/, "Use an absolute local file path."),
  format: sourceFormat,
})
export const adapterSource = z.strictObject({
  ...common,
  kind: z.literal("adapter"),
  module: z.string().regex(/^[a-z][a-z0-9-]{0,47}\.mjs$/, "Choose a trusted module in the adapters folder."),
})
export const sourceSchema = z.discriminatedUnion("kind", [httpSource, fileSource, adapterSource])
export type Source = z.infer<typeof sourceSchema>
export type SourceInfo = {
  name: string
  title: string
  note?: string
  kind: Source["kind"]
  format?: z.infer<typeof sourceFormat>
  showValues: boolean
}

const documentOps = ["equals", "contains", "exists", "missing", "count", "at-least", "at-most"] as const
const httpOps = ["status", "content-type", "max-ms", "max-bytes"] as const
export const comparator = z.enum([...documentOps, "type", ...httpOps])
const types = ["string", "number", "integer", "boolean", "object", "array", "null"]
export function httpComparison(op: string) {
  return httpOps.some((name) => op === name)
}
// Only the two media type tokens participate. Never copy header parameters into evidence.
export function mediaType(value: string) {
  const type = value.trim().toLowerCase()
  if (/^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(type)) return type
}
const scalar = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()])
export const pointer = z
  .string()
  .max(350)
  .regex(
    /^(?:\/(?:[^~\u0000-\u001f]|~[01])*)?$/,
    "Use a JSON pointer such as /items/0/name or leave it empty for the document.",
  )
  .refine(
    (p) => !p.split("/").some((k) => ["__proto__", "prototype", "constructor"].includes(k)),
    "Reserved field.",
  )
  .describe(
    "JSON Pointer. Use /items/0/name for a JSON field, /0/Heading for a CSV cell, or omit to check the whole body.",
  )
const selection = z.strictObject({
  mode: z.enum(["all", "any", "none"]),
  path: pointer.optional().describe("Field within each item, e.g. /state. Omit for a list of scalars."),
})
export const itemProofSchema = selection.extend({
  total: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
  unreadable: z.number().int().nonnegative(),
  firstUnreadable: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("One-based ordinal of the first item that could not be compared."),
  example: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("One-based ordinal of a decisive item, excluding CSV headers."),
})
const comparison = z.strictObject({
  path: pointer.optional(),
  items: selection
    .optional()
    .describe("Apply this comparison to every member of the list selected by path, using all, any or none."),
  op: comparator,
  value: scalar
    .optional()
    .describe(
      "Expected JSON scalar. For type use string, number, integer, boolean, object, array or null as a name. For content-type use a media type without parameters. Count, status, max-ms and max-bytes use integers.",
    ),
  from: key.optional().describe("Saved or temporary text field for equals or contains instead of value."),
})
const validate = (r: z.infer<typeof comparison>, ctx: z.RefinementCtx) => {
  const err = (message: string) => ctx.addIssue({ code: "custom", message })
  const has = r.value !== undefined
  if (httpComparison(r.op) && (r.items || r.path))
    err("HTTP comparisons apply to the whole response. Omit path and items.")
  if (r.items && (r.op === "exists" || r.op === "missing") && !r.items.path)
    err("Choose a field within each item for a presence check.")
  if (r.op === "exists" || r.op === "missing") {
    if (has || r.from) err("Presence checks take no comparison value.")
    if (!r.items && !r.path && r.op === "missing") err("Choose a field to check for absence.")
    return
  }
  if (has === !!r.from) err("Choose one expected value or a saved field.")
  if (r.from && r.op !== "equals" && r.op !== "contains") err("Only text checks accept a saved field.")
  if (r.op === "contains" && !r.from && (typeof r.value !== "string" || !r.value.length))
    err("Provide non-empty text to look for.")
  if (r.op === "type" && (typeof r.value !== "string" || !types.includes(r.value)))
    err("Choose a type name from " + types.join(", ") + ".")
  if (r.op === "content-type" && (typeof r.value !== "string" || !mediaType(r.value)))
    err("Choose an exact media type such as application/json without parameters.")
  if (
    (r.op === "max-ms" || r.op === "max-bytes") &&
    (typeof r.value !== "number" || !Number.isSafeInteger(r.value) || r.value < 0)
  )
    err("Choose a non-negative whole number of milliseconds or bytes.")
  if (
    r.op === "status" &&
    (r.path || typeof r.value !== "number" || !Number.isInteger(r.value) || r.value < 100 || r.value > 599)
  )
    err("HTTP status needs one three-digit number and no body field.")
  if (r.op === "count" && (typeof r.value !== "number" || !Number.isSafeInteger(r.value) || r.value < 0))
    err("Count requires a non-negative integer.")
  if ((r.op === "at-least" || r.op === "at-most") && typeof r.value !== "number")
    err("A numeric comparison needs a number.")
}
export const readSchema = comparison
  .extend({
    source: key.describe("Name from evidenceSources. Never a URL, filename or command."),
    after: key
      .optional()
      .describe("Only if dependent on a browser checkpoint passing at every width, its exact id."),
  })
  .superRefine(validate)
const downloadOp = z.enum([...documentOps, "status", "same-list"])
export const downloadSchema = comparison
  .extend({
    op: downloadOp,
    against: key
      .optional()
      .describe("For same-list only, the earlier live read-list checkpoint id from the page."),
    itemPath: pointer
      .optional()
      .describe(
        "For same-list, the field inside each exported entry, e.g. /Title. Omit for a list of strings.",
      ),
    order: listOrder.optional(),
    format: sourceFormat,
    group: key
      .optional()
      .describe(
        "For separate downloads give each file a group name. Omit for one file. Checks in the same group use a single download.",
      ),
  })
  .superRefine((r, ctx) => {
    if (r.op === "same-list") {
      if (!r.against || !r.order || r.format === "text" || r.from || r.value !== undefined || r.items)
        ctx.addIssue({
          code: "custom",
          message:
            "For same-list choose CSV or JSON, an earlier read-list id in against and order. Omit items, value and from.",
        })
      return
    }
    if (r.against || r.order || r.itemPath !== undefined)
      ctx.addIssue({ code: "custom", message: "Only same-list uses against, order or itemPath." })
    validate({ ...r, op: r.op }, ctx)
    if (r.op === "status")
      ctx.addIssue({ code: "custom", message: "A downloaded document has no HTTP status check." })
    if (r.format === "text" && (r.path || r.items || r.op === "count"))
      ctx.addIssue({ code: "custom", message: "Check the entire text document." })
  })
export type DownloadCheck = z.infer<typeof downloadSchema>
export const downloadProofSchema = z.strictObject({
  format: sourceFormat,
  group: key,
  outcome: z.enum(["captured", "invalid", "missing", "blocked", "ambiguous", "oversize", "interrupted"]),
  snapshot: z.uuid().optional(),
  bytes: z.number().int().nonnegative().optional(),
  op: downloadOp,
  against: key.optional(),
  itemPath: pointer.optional(),
  path: pointer.optional(),
  items: itemProofSchema.optional(),
  hidden: z.literal(true).optional(),
})
export type DownloadProof = z.infer<typeof downloadProofSchema>
export type Reading = z.infer<typeof readSchema>
export type SourceProof = {
  name: string
  kind: Source["kind"]
  title: string
  op: Reading["op"]
  path?: string
  items?: z.infer<typeof itemProofSchema>
  status?: number
  ms?: number
  bytes?: number
  /** One source snapshot can support several assertions. */
  snapshot?: string
  readAt?: string
  hidden?: true
  blockedBy?: string
}
