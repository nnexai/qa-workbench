import { suggestChecks } from "./contract.ts"
import { parts } from "./document-checks.ts"
import { httpComparison, type Reading } from "./evidence-spec.ts"
import type { Probe } from "./model.ts"

// Plausible changes to one response, built in memory. Nothing here reads,
// sends or saves anything. The same test and response give the same changes.
export type Rule = Omit<Reading, "source">
/** A field in the document, or in every item of a list. */
export type Place = { list?: string; path: string }
export type Variant = { status?: number; mediaType?: string; document?: unknown; text?: string }
export type Change = { id: string; title: string; variant: Variant }
export type Observed = { status: number; mediaType?: string; document: unknown }

const limit = 24
const removed = Symbol("removed")
const kinds = { object: "an object", array: "a list", string: "text", number: "a number", boolean: "a boolean" }
type Kind = keyof typeof kinds
const kind = (value: unknown) => (Array.isArray(value) ? "array" : typeof value) as Kind
export const placeId = ({ list, path }: Place) => (list === undefined ? path : list + "[]" + path) || "(response)"

function has(value: unknown, name: string): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, name) &&
    (!Array.isArray(value) || /^(?:0|[1-9]\d*)$/.test(name))
  )
}
function find(value: unknown, path: string[]): unknown {
  for (const name of path) {
    if (!has(value, name)) return removed
    value = value[name]
  }
  return value
}
// Copies only the branch it changes, so one large response can carry many changes.
function update(value: unknown, path: string[], next: (old: unknown) => unknown): unknown {
  const [name, ...rest] = path
  if (name === undefined) return next(value)
  if (!has(value, name)) return value
  const changed = update(value[name], rest, next)
  if (changed === value[name]) return value
  if (Array.isArray(value))
    return changed === removed ? value.toSpliced(Number(name), 1) : value.with(Number(name), changed)
  const copy = { ...value }
  if (changed === removed) delete copy[name]
  else copy[name] = changed
  return copy
}

/** The fields a saved test already names. An item number stands for its whole list. */
export function claims(probes: Probe[], document?: unknown): Place[] {
  const places = new Map<string, Place>()
  const add = (place: Place) => places.set(placeId(place), place)
  for (const { read } of probes) {
    if (httpComparison(read.op)) continue
    const names = parts(read.path)
    const raw = (read.path ?? "").split("/")
    let list: string | undefined
    let rest = 0
    for (let i = 0, value = document; i < names.length && has(value, names[i]!); value = value[names[i]!], i++)
      if (Array.isArray(value)) {
        list = raw.slice(0, i + 1).join("/")
        rest = i + 1
        break
      }
    if (list !== undefined) {
      add({ path: list })
      if (read.op !== "missing") add({ list, path: raw.slice(rest + 1).map((s) => "/" + s).join("") })
      continue
    }
    const path = read.path ?? ""
    if (read.items) {
      add({ path })
      if (read.op !== "missing") add({ list: path, path: read.items.path ?? "" })
    } else if (read.op !== "missing") add({ path })
  }
  return [...places.values()]
}

/** The shallowest list, then the longest. Only recognizable names qualify. */
export function mainList(document: unknown): Place | undefined {
  return suggestChecks(document)
    .suggestions.filter((s) => s.list === undefined && s.expects === "List")
    .map((s) => ({ path: s.field, depth: parts(s.field).length, size: (find(document, parts(s.field)) as unknown[]).length }))
    .sort((a, b) => a.depth - b.depth || b.size - a.size)
    .map(({ path }) => ({ path }))[0]
}

export function valuesAt(document: unknown, { list, path }: Place) {
  if (list === undefined) return [find(document, parts(path))].filter((v) => v !== removed)
  const items = find(document, parts(list))
  return Array.isArray(items) ? items.map((item) => find(item, parts(path))).filter((v) => v !== removed) : []
}

const other = (value: unknown): unknown =>
  ({ object: [], array: {}, string: 0, number: String(value), boolean: String(value) })[kind(value)]

function changePlace(document: unknown, place: Place): Change[] {
  const { list, path } = place
  const values = valuesAt(document, place)
  const present = values.filter((v) => v !== null)
  if (!values.length) return []
  const changes: Change[] = []
  const at = parts(path)
  function add(name: string, title: string, next: (old: unknown) => unknown, only?: number) {
    const changed =
      list === undefined
        ? update(document, at, next)
        : update(document, parts(list), (items) =>
            (items as unknown[]).map((item, i) => (only === undefined || i === only ? update(item, at, next) : item)),
          )
    if (changed !== document) changes.push({ id: name + " " + placeId(place), title, variant: { document: changed } })
  }
  if (list === undefined) {
    const label = path || "The response"
    const isList = Array.isArray(values[0])
    if (isList && (values[0] as unknown[]).length) add("empty", label + " is an empty list", () => [])
    // Changes to the whole response cover the document itself.
    if (!path) return changes
    add("missing", label + " is missing", () => removed)
    if (present.length) add("null", label + " is null", () => null)
    if (present.length && !isList)
      add("type", label + " changes from " + kinds[kind(present[0])] + " to " + kinds[kind(other(present[0]))], other)
    return changes
  }
  const where = list || "the response list"
  const every = (happens: string) =>
    path ? path + happens + " in every item of " + where : "Every item of " + where + happens
  if (path) add("missing", path + " is missing from every item of " + where, () => removed)
  if (present.length) {
    // A field that is already null in some items is allowed to be null.
    if (present.length === values.length) add("null", every(" is null"), () => null)
    if (new Set(present.map(kind)).size === 1)
      add("type", every(" changes from " + kinds[kind(present[0])] + " to " + kinds[kind(other(present[0]))]),
        (old) => (old === null ? null : other(old)))
  }
  if (values.length > 1) {
    const items = find(document, parts(list)) as unknown[]
    const last = items.findLastIndex((item) => find(item, at) !== removed)
    if (path) add("last", path + " is missing from the last item of " + where, () => removed, last)
    else if (present.length === values.length) add("last", "The last item of " + where + " is null", () => null, last)
  }
  return changes
}

const envelope = { error: { code: "unavailable", message: "Unavailable" } }
const page = '<!doctype html><html lang="en"><title>Unavailable</title><p>Unavailable</p></html>'

function changeResponse({ status, mediaType, document }: Observed): Change[] {
  const success = status === 202 ? 200 : 202
  const all: (Change | false)[] = [
    { id: "error-body", title: "An error message replaces the data, still with HTTP " + status, variant: { document: envelope } },
    { id: "web-page", title: "A web page replaces the data, still with HTTP " + status, variant: { text: page, mediaType: "text/html" } },
    document !== null && { id: "null-body", title: "The whole response is null", variant: { document: null } },
    { id: "server-error", title: "The server returns HTTP 500 with an error message", variant: { status: 500, document: envelope } },
    { id: "success-status", title: "The status changes from HTTP " + status + " to " + success + " with the same data", variant: { status: success } },
    mediaType !== undefined && mediaType !== "text/plain" &&
      { id: "media-type", title: "The same data is declared as text/plain", variant: { mediaType: "text/plain" } },
  ]
  return all.filter((c) => c !== false)
}

export type Changes = { changes: Change[]; places: Place[]; notes: string[] }
/** Changes to the whole response, its main list and the fields this test names. */
export function changesFor(probes: Probe[], observed: Observed): Changes {
  const { document } = observed
  const named = claims(probes, document)
  const isList = (p: Place) => p.list === undefined && Array.isArray(valuesAt(document, p)[0])
  const main = named.some(isList) ? undefined : mainList(document)
  const places = [...(main ? [main] : []), ...named]
  const used = places.slice(0, limit)
  const notes: string[] = []
  const changes = changeResponse(observed)
  for (const place of used) {
    const values = valuesAt(document, place)
    if (!values.length) {
      const empty = place.list !== undefined && valuesAt(document, { path: place.list }).some((v) => Array.isArray(v) && !v.length)
      notes.push(
        empty
          ? (place.list || "The response list") + " is empty, so changes to " + (place.path || "its items") + " were not tried."
          : placeId(place) + " is not in this response, so changes to it were not tried.",
      )
    }
    changes.push(...changePlace(document, place))
  }
  if (places.length > limit) notes.push("This test names more than " + limit + " fields. The rest were not changed.")
  return { changes, places, notes }
}

/** A field outside this test. Only names the contract rules allow can appear. */
export function removal(document: unknown, place: Place): Change | undefined {
  return changePlace(document, place).find((c) => c.id.startsWith("missing "))
}

export type Candidate = { place?: Place; rules: Rule[]; conditional?: true }
/** Checks that could notice a change. The caller proves each one before offering it. */
export function candidates({ status, mediaType, document }: Observed, places: Place[]): Candidate[] {
  const { suggestions } = suggestChecks(document)
  const known = new Map(suggestions.map((s) => [placeId({ list: s.list, path: s.field }), s]))
  const list: Candidate[] = suggestions.map((s) => ({ place: { list: s.list, path: s.field }, rules: s.checks }))
  for (const place of places) {
    const values = valuesAt(document, place)
    // The test's author named these fields. Suggestions may have hidden or omitted them.
    if (!known.has(placeId(place)) && values.length) {
      const at = {
        path: (place.list ?? place.path) || undefined,
        ...(place.list !== undefined && { items: { mode: "all" as const, path: place.path || undefined } }),
      }
      const types = new Set(values.map((v) => (v === null ? "null" : kind(v))))
      const [type] = types
      list.push({
        place,
        rules: [
          ...(place.path ? [{ ...at, op: "exists" as const }] : []),
          ...(types.size === 1 && type !== "null" ? [{ ...at, op: "type" as const, value: type }] : []),
        ],
      })
    }
    const items = place.list === undefined ? values[0] : undefined
    if (Array.isArray(items) && items.length && items[0] !== null)
      list.push({
        place,
        conditional: true,
        rules: [{ path: place.path || undefined, items: { mode: "any" }, op: "type", value: kind(items[0]) }],
      })
  }
  list.push({ rules: [{ op: "status", value: status }] })
  if (mediaType === "application/json") list.push({ rules: [{ op: "content-type", value: mediaType }] })
  return list.filter((c) => c.rules.length)
}
