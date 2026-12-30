import { z } from "zod"
import { listOrder, type Action } from "./actions.ts"
import { pointer } from "./evidence-spec.ts"
import { key } from "./keys.ts"

// One checkpoint compares the visible labels on a page with one text field in
// a registered endpoint. The request names the source and never an address.
export const matchLimits = { entries: 500, comparisons: 5, opens: 3 }
export const apiMatchSchema = z.strictObject({
  source: key.describe("Name of a registered JSON endpoint on this site. Never a URL."),
  path: pointer.optional().describe("JSON Pointer to the array. Omit for a root array."),
  itemPath: pointer.optional().describe("Text field inside each entry, e.g. /name. Omit for a list of strings."),
  order: listOrder,
  first: z
    .int()
    .min(1)
    .max(matchLimits.entries)
    .optional()
    .describe("Only for a paginated page. It must show exactly this many leading entries, or all if fewer."),
  ignoreCase: z.literal(true).optional().describe("For labels whose letter case is changed by the page style."),
})
export type ApiMatch = z.infer<typeof apiMatchSchema>

const reading = z.strictObject({
  snapshot: z.uuid(),
  readAt: z.iso.datetime(),
  status: z.int().min(100).max(599),
  ms: z.int().nonnegative(),
  bytes: z.int().nonnegative(),
})
export const apiProofSchema = z.strictObject({
  ...apiMatchSchema.shape,
  title: z.string().max(100),
  outcome: z
    .enum(["compared", "changed", "unavailable", "unreadable", "unsettled"])
    .describe("Only compared is a verified match or a measured difference."),
  before: reading.optional().describe("Guest read of the endpoint before the page opened."),
  after: reading.optional().describe("Guest read of the endpoint after the page list was measured."),
  hidden: z.literal(true),
})
export type ApiProof = z.infer<typeof apiProofSchema>

const fields = ["source", "path", "itemPath", "order", "first", "ignoreCase"] as const
export const sameMatch = (a?: ApiMatch, b?: ApiMatch) => !!a && !!b && fields.every((k) => a[k] === b[k])

// A verdict needs both reads and counts that agree with it. An edited or
// partial record cannot count as coverage.
export function provesMatch(
  row: { status: string; source?: string; apiProof?: ApiProof; listProof?: import("./actions.ts").ListProof },
  check: ApiMatch,
) {
  const { apiProof, listProof } = row
  if (row.source !== "browser" || !apiProof || !listProof || listProof.order !== check.order) return false
  const equal =
    listProof.initial === listProof.observed &&
    listProof.matched === listProof.initial &&
    !listProof.firstMissing &&
    !listProof.firstUnexpected &&
    !listProof.firstMoved
  return (
    sameMatch(apiProof, check) &&
    apiProof.outcome === "compared" &&
    apiProof.before?.status === 200 &&
    apiProof.after?.status === 200 &&
    row.status === (equal ? "pass" : "fail")
  )
}

export function matchExpectation(check: ApiMatch, title: string) {
  const entries = check.first
    ? "the first " + (check.first === 1 ? "entry" : check.first + " entries")
    : "every entry"
  return (
    "The page shows " +
    entries +
    " in “" +
    title +
    "”" +
    (check.order === "same" ? " in the same order" : " in any order") +
    ", with no extra or missing entries" +
    (check.ignoreCase ? ". Letter case is ignored." : ".")
  )
}
export const pointerLabel = (check: Pick<ApiMatch, "path" | "itemPath">) =>
  (check.path || "Whole response") + (check.itemPath ? " → " + check.itemPath : "")

export const openStep = z.strictObject({
  role: z.enum(["link", "button", "tab"]),
  name: z.string().trim().min(1).max(240),
})
export type OpenStep = z.infer<typeof openStep>

// Steps that reach or inspect a state without editing it. Everything else
// belongs in a separate journey, because these tests never allow writes.
const readOnly: Action["op"][] = ["click", "click_text", "wait", "wheel", "hover", "checkpoint", "live", "audit"]
export const readOnlySteps = (actions: Action[]) =>
  actions.every((a) => a.op === "match_api" || readOnly.includes(a.op))
