import { normalizedLabels } from "./list-comparison.ts"
import type { Reading, SourceProof } from "./evidence-spec.ts"
import { InputError } from "./model.ts"

const absent = Symbol("absent")
const parentAbsent = Symbol("parentAbsent")
const invalid = Symbol("invalid")
export function parts(path = "") {
  return path
    .split("/")
    .slice(1)
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
}
function lookup(root: unknown, tokens: string[], requirePath = false) {
  let value = root
  for (const [index, field] of tokens.entries()) {
    if (
      value === null ||
      typeof value !== "object" ||
      (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(field))
    )
      return invalid
    if (!Object.hasOwn(value, field)) {
      if (index === tokens.length - 1) return absent
      // An absent ancestor disproves a required path, but cannot prove a
      // negative assertion about a child we never reached.
      return requirePath ? parentAbsent : invalid
    }
    value = (value as Record<string, unknown>)[field]
  }
  if (typeof value === "number" && !Number.isFinite(value)) return invalid
  return value
}
export function documentLabels(document: unknown, path?: string, itemPath?: string) {
  return documentList(document, path, itemPath).labels
}
// A page can show the leading part of a longer list. Only that part has to be
// readable. The total still describes the whole array.
export function documentList(document: unknown, path?: string, itemPath?: string, first?: number) {
  const values = lookup(document, parts(path))
  if (!Array.isArray(values))
    throw new InputError("The chosen field did not contain a list. Check the document path.")
  const field = parts(itemPath)
  const labels = normalizedLabels(values.slice(0, first).map((entry) => lookup(entry, field)))
  return { labels, total: values.length }
}

function valueType(value: unknown) {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "number" && Number.isInteger(value)) return "integer"
  return typeof value
}
function match(value: unknown, op: Reading["op"], operand: unknown) {
  switch (op) {
    case "type":
      return operand === "number" ? typeof value === "number" : valueType(value) === operand
    case "equals":
      return value === operand
    case "contains":
      return typeof value === "string" && typeof operand === "string" && value.includes(operand)
    case "exists":
      return value !== absent
    case "missing":
      return value === absent
    case "count":
      return Array.isArray(value) && value.length === operand
    case "at-least":
      return typeof value === "number" && typeof operand === "number" && value >= operand
    case "at-most":
      return typeof value === "number" && typeof operand === "number" && value <= operand
  }
}
function description(value: unknown, clean: (s: string) => string) {
  if (value === absent) return "The requested field was absent."
  if (Array.isArray(value))
    return "The list contained " + value.length + (value.length === 1 ? " item." : " items.")
  if (value !== null && typeof value === "object") return "The source returned an object."
  if (typeof value === "string") {
    const safe = clean(value.slice(0, 4096))
    return "The value was " + JSON.stringify(safe.length > 260 ? safe.slice(0, 257) + "…" : safe) + "."
  }
  return "The value was " + String(value) + "."
}

export type Comparison = Pick<Reading, "path" | "items" | "op" | "from" | "value">
type Summary = {
  ok?: boolean
  actual: string
  hidden?: true
  items?: SourceProof["items"]
}
type Clean = (text: string) => string

// Indeterminate data cannot establish a negative. A proven counterexample
// still has meaning even if another row is malformed. Count the whole list.
function comparable(value: unknown, op: Reading["op"], expected: unknown) {
  if (value === invalid) return false
  if (op === "exists" || op === "missing") return true
  if (value === absent) return false
  if (op === "type") return true
  if (op === "count") return Array.isArray(value)
  if (op === "equals" && expected === null) return true
  return value !== null && typeof value === typeof expected
}
function compareItems(
  value: unknown,
  read: Comparison,
  items: NonNullable<Comparison["items"]>,
  expected: unknown,
  hidden: boolean,
  clean: Clean,
  table = false,
): Summary {
  if (!Array.isArray(value))
    throw new InputError("No list was available at the selected field. Check the document and path.")
  const { mode, path } = items
  const tokens = parts(path)
  const total = value.length
  const unit = table ? "row" : "item"
  const first = table ? "Row " : "Item "
  const count = total + " " + unit + (total === 1 ? "" : "s")
  const proof: NonNullable<Summary["items"]> = {
    mode,
    path: path && clean(path),
    total,
    matched: 0,
    unreadable: 0,
  }
  if (!total)
    return {
      items: proof,
      ok: mode === "any" ? false : undefined,
      actual: table
        ? "The file had a header but no data rows."
        : "The list was empty. There were no items to compare.",
    }
  let witness: unknown
  let unavailable = ""
  for (const [index, entry] of value.entries()) {
    const item = lookup(entry, tokens)
    if (!comparable(item, read.op, expected)) {
      if (!proof.unreadable) {
        proof.firstUnreadable = index + 1
        unavailable =
          item === absent
            ? "was missing the field"
            : item === invalid
              ? "had an incompatible structure"
              : item === null
                ? "had a null value"
                : "had an unexpected value type"
      }
      proof.unreadable++
      continue
    }
    const matches = match(item, read.op, expected)
    if (matches) proof.matched++
    if (!proof.example && (mode === "all" ? !matches : matches)) {
      proof.example = index + 1
      witness = item
    }
  }
  const { matched, unreadable, example } = proof
  const ok = example ? mode === "any" : unreadable ? undefined : mode !== "any"
  const text = [
    mode === "none" && ok
      ? "Checked " + count + ". No excluded values were found."
      : matched + " of " + count + " matched.",
  ]
  if (unreadable)
    text.push(
      first +
        proof.firstUnreadable +
        " " +
        unavailable +
        "." +
        (unreadable > 1 ? " In total, " + unreadable + " " + unit + "s could not be compared." : ""),
    )
  const presence = read.op === "exists" || read.op === "missing"
  const masked = !presence && (hidden || (typeof witness === "string" && witness.length > 4096))
  if (example) {
    const who = first + example
    if (presence) text.push(who + (witness === absent ? " lacked the field." : " included the field."))
    else if (read.op === "type") text.push(who + " had type " + valueType(witness) + ".")
    else if (masked)
      text.push(who + (mode === "all" ? " did not match." : " matched.") + " Its value is hidden.")
    else text.push(who + (mode === "all" ? " did not match. " : " matched. ") + description(witness, clean))
  }
  return { ok, actual: text.join(" "), items: proof, hidden: masked ? true : undefined }
}
export function compareDocument(
  document: unknown,
  read: Comparison,
  ctx: {
    clean: Clean
    showValues?: boolean
    table?: boolean
    resolveField: (name: string) => string | undefined
  },
): Summary {
  const value = lookup(document, parts(read.path), read.op === "exists" && !read.items && !ctx.table)
  if (value === parentAbsent)
    return { ok: false, actual: "The required field was absent. A parent field or list item was missing." }
  if (value === invalid)
    throw new InputError("The field could not be reached. Check for a change in the data structure or an incorrect path.")
  const expected = read.from ? ctx.resolveField(read.from) : read.value
  if (read.from && (expected === undefined || (read.op === "contains" && expected === "")))
    throw new InputError("The supplied comparison value was unavailable or empty.")
  const hidden =
    !!read.from ||
    !ctx.showValues ||
    /pass(?:word|code|phrase)|api[_-]?key|secret|token|cookie|authorization|session/i.test(
      [read.path, read.items?.path].join("/"),
    )
  if (read.items) return compareItems(value, read, read.items, expected, hidden, ctx.clean, ctx.table)
  const ok = match(value, read.op, expected)
  let masked: true | undefined
  let actual: string
  if (ctx.table && read.op === "count" && Array.isArray(value))
    actual = "The file contained " + value.length + (value.length === 1 ? " data row." : " data rows.")
  else if (value === absent || (read.op === "count" && Array.isArray(value)))
    actual = description(value, ctx.clean)
  else if (read.op === "exists" || read.op === "missing") actual = "The requested field was present."
  else if (read.op === "type") {
    if (hidden) masked = true
    actual = "The measured type was " + valueType(value) + "."
  } else if (hidden) {
    masked = true
    actual = ok
      ? "The source matched the expectation. Its value is hidden."
      : "The source did not match the expectation. Its value is hidden."
  } else if (typeof value === "string" && value.length > 4096) {
    masked = true
    actual = ok
      ? "The text matched the expectation. The document is too long to display."
      : "The text did not match the expectation. The document is too long to display."
  } else actual = description(value, ctx.clean)
  return { ok, actual, hidden: masked }
}
