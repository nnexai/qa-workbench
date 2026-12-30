import { createHash } from "node:crypto"
import { z } from "zod"
import { compareDocument } from "./document-checks.ts"
import type { Reading } from "./evidence-spec.ts"
import { config } from "./local.ts"
import { InputError, key } from "./model.ts"
import { isSample } from "./plan.ts"
import { readSource, sources } from "./source-registry.ts"

export type Suggestion = {
  id: string
  /** Pointer to the list when the rule applies to every item. */
  list?: string
  field: string
  expects: string
  evidence: string
  recommended: boolean
  checks: Omit<Reading, "source">[]
}
export type Suggestions = { suggestions: Suggestion[]; notes: string[] }
export type Observation = Suggestions & { revision: string; readAt: string; status: number }

const limits = { suggestions: 20, nodes: 200, names: 100, depth: 4, itemDepth: 3 }
const kinds = { object: "Object", array: "List", string: "Text", number: "Number", boolean: "Boolean" }
type Kind = keyof typeof kinds | "null"
type Fields = Record<string, unknown>
type Node = { path: string; item?: string; depth: number; values: unknown[] }

// Names reach the browser and saved tests. These lists decide which names may
// leave the observation. A name that is left out is counted and never quoted.
const privateName =
  /pass(?:word|wd|code|phrase|port)|secret|token|credential|cookie|session|authori[sz]ation|(?:api|access|private)[_-]?key|signature|e[_-]?mail|phone|birth|salary|iban|social[_-]?security/i
const privateWords = new Set(
  "auth pass pwd key keys otp pin ssn dob cvv cvc jwt csrf xsrf nonce salt hash card cards bank tax medical diagnosis patient address addresses ip gender religion ethnicity mobile".split(
    " ",
  ),
)
const knownWords = new Set(
  (
    "id uuid name title label description summary text body content note message comment type kind status state code category tag group role level " +
    "item data result record entry row list value values total count size length limit offset page pages cursor next previous prev first last more has is can should " +
    "meta metadata pagination link url uri href path slug image icon photo thumbnail file version build release revision environment region locale language timezone currency country city " +
    "date time timestamp at on created updated deleted published started ended start end from to duration expires year month day hour " +
    "price amount cost rate discount quantity stock sku product order customer user account member team author owner organization company project store shop cart invoice payment shipping billing " +
    "active enabled disabled available visible public archived ready ok success error errors warning healthy health service uptime " +
    "color colour width height depth weight unit min max average avg score rating rank position index latitude longitude lat lng lon location " +
    "temperature humidity pressure speed distance event task issue article post book station device setting settings config options option feature features check checks"
  ).split(" "),
)
const words = (name: string) => name.split(/[_-]+|(?<=[a-z0-9])(?=[A-Z])/).map((s) => s.toLowerCase())
const sensitive = (name: string) => privateName.test(name) || words(name).some((s) => privateWords.has(s))
const plain = (name: string) =>
  /^_?[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name) &&
  (name.match(/\d/g)?.length ?? 0) < 2 &&
  !/^[0-9a-f]{8,}$/i.test(name) &&
  !["prototype", "constructor"].includes(name)
// A map from people to records can look like a set of named collections.
const shape = (value: unknown) =>
  Array.isArray(value) && value[0] && typeof value[0] === "object"
    ? Object.keys(value[0]).sort().join("\n")
    : undefined
function known(name: string, value: unknown, siblings: unknown[]) {
  const last = words(name).at(-1)!
  return (
    knownWords.has(last) ||
    knownWords.has(last.replace(/s$/, "")) ||
    /^(?:is|has|can)[_A-Z]/.test(name) ||
    (Array.isArray(value) &&
      /[^s]s$/.test(name) &&
      siblings.filter((v) => Array.isArray(v) && shape(v) === shape(value)).length < 2)
  )
}
function kind(value: unknown): Kind {
  return value === null ? "null" : Array.isArray(value) ? "array" : (typeof value as Kind)
}
function passes(document: unknown, check: Suggestion["checks"][number]) {
  try {
    return !!compareDocument(document, check, { clean: () => "", resolveField: () => undefined }).ok
  } catch {
    return false
  }
}
const items = (n: number) => n + (n === 1 ? " item" : " items")

/** Derive type and presence rules from one parsed document. Never return its values. */
export function suggestChecks(document: unknown): Suggestions {
  const suggestions: Suggestion[] = []
  const seen = { private: 0, unusual: 0, lookup: 0, optional: 0, mixed: 0, nested: 0, deep: 0, unconfirmed: 0 }
  let more = false

  // A JSON object can be a record with fixed fields or a lookup keyed by data.
  // Only recognizable or repeated structure counts as evidence of a record.
  function fields(objects: Fields[]) {
    const first = objects[0]!
    const all = new Set(objects.flatMap((o) => Object.keys(o)))
    if (!all.size) return []
    const usable = [...all].filter((name) => plain(name) && !sensitive(name))
    const secret = [...all].filter(sensitive).length
    const sample = (name: string) => objects.find((o) => Object.hasOwn(o, name))?.[name]
    const samples = all.size <= limits.names ? usable.map(sample) : []
    const familiar = new Set(samples.length ? usable.filter((name, i) => known(name, samples[i], samples)) : [])
    const common = usable.filter((name) => objects.every((o) => Object.hasOwn(o, name)))
    const types = new Set(samples.map(kind).filter((k) => k !== "null"))
    const repeated = objects.length > 1
    const share = familiar.size / Math.max(usable.length, 1)
    const record =
      all.size <= limits.names &&
      usable.length + secret >= all.size / 2 &&
      ((familiar.size > 0 && (types.size > 1 || share > 0.5 || (repeated && share === 0.5))) ||
        (repeated && common.length === all.size && types.size > 1))
    seen.private += secret
    if (!record) {
      if (usable.length || all.size > secret) seen.lookup++
      return []
    }
    seen.unusual += all.size - usable.length - secret
    seen.optional += usable.length - common.length
    if (repeated) return common
    // A fixed field can sit beside data keys, such as total beside two people.
    return common.filter((name) => {
      const peers = common.filter((n) => !familiar.has(n) && kind(first[n]) === kind(first[name]))
      if (familiar.has(name) || peers.length < 2) return true
      seen.unusual++
      return false
    })
  }

  const queue: Node[] = [{ path: "", depth: 0, values: [document] }]
  for (const [index, node] of queue.entries()) {
    if (index >= limits.nodes) {
      more = true
      break
    }
    const { path, item, values, depth } = node
    const inList = item !== undefined
    const counts = new Map<Kind, number>()
    for (const v of values) counts.set(kind(v), (counts.get(kind(v)) ?? 0) + 1)
    const only = counts.size === 1 ? [...counts.keys()][0]! : undefined
    const type = only === "null" ? undefined : only
    const place = {
      ...(path ? { path } : {}),
      ...(inList ? { items: { mode: "all" as const, ...(item ? { path: item } : {}) } } : {}),
    }
    const checks: Suggestion["checks"] = []
    // In a list, a type check alone cannot decide about a missing field.
    // Presence turns a removed field into a failure.
    if (inList ? item : path && !type) checks.push({ ...place, op: "exists" })
    if (type) checks.push({ ...place, op: "type", value: type })
    if (!checks.length) {
      if (inList) seen.mixed++
      continue
    }
    const label = type && kinds[type]
    const nulls = counts.get("null") ?? 0
    let evidence: string
    if (!inList)
      evidence = !type
        ? "Null in this response, so the type is unknown. This checks presence only."
        : type === "array"
          ? (values[0] as unknown[]).length
            ? "List of " + items((values[0] as unknown[]).length) + " in this response."
            : "Empty list in this response, so the item structure is unknown."
          : label + " in this response."
    else if (type)
      evidence =
        values.length === 1
          ? label + " in the only item. One item is weak evidence."
          : label + " in all " + items(values.length) + "."
    else if (only) evidence = "Null in every item, so the type is unknown. This checks presence only."
    else if (nulls && counts.size === 2) {
      const [other, n] = [...counts].find(([k]) => k !== "null")!
      evidence =
        kinds[other as keyof typeof kinds] +
        " in " + items(n) + " and null in " + nulls + ". This checks presence only."
    } else evidence = "The type differs between items. This checks presence only."
    // Never propose a rule that the runner cannot confirm on this response.
    if (!checks.every((check) => passes(document, check))) {
      seen.unconfirmed++
      continue
    }
    if (suggestions.length < limits.suggestions)
      suggestions.push({
        id: "field-" + (suggestions.length + 1),
        list: inList ? path : undefined,
        field: (inList ? item : path) ?? "",
        expects: label ?? "Present",
        evidence,
        recommended: inList ? values.length > 1 : !!type,
        checks,
      })
    else more = true

    if (type === "array") {
      const lists = values as unknown[][]
      if (inList) {
        if (lists.some((list) => list.length)) seen.nested++
      } else if (lists[0]!.length) queue.push({ path, item: "", depth: 0, values: lists[0]! })
    } else if (type === "object") {
      const objects = values as Fields[]
      if (depth >= (inList ? limits.itemDepth : limits.depth)) {
        if (objects.some((o) => Object.keys(o).length)) seen.deep++
        continue
      }
      for (const name of fields(objects)) {
        const child = { depth: depth + 1, values: objects.map((o) => o[name]) }
        queue.push(inList ? { ...child, path, item: item + "/" + name } : { ...child, path: path + "/" + name })
      }
    }
  }
  const count = (n: number, one: string, many: string) => (n ? [n === 1 ? "1 " + one : n + " " + many] : [])
  return {
    suggestions,
    notes: [
      ...count(
        seen.private,
        "field has a name that looks private. Its name is hidden.",
        "fields have names that look private. Their names are hidden.",
      ),
      ...count(
        seen.lookup,
        "object may use IDs or people’s names as keys. Its keys are hidden.",
        "objects may use IDs or people’s names as keys. Their keys are hidden.",
      ),
      ...count(
        seen.unusual,
        "field name looks generated or unfamiliar. It is hidden.",
        "field names look generated or unfamiliar. They are hidden.",
      ),
      ...count(
        seen.optional,
        "field is missing from some items, so it may be optional.",
        "fields are missing from some items, so they may be optional.",
      ),
      ...count(
        seen.mixed,
        "list has mixed or null items, so its items have no shared type.",
        "lists have mixed or null items, so their items have no shared type.",
      ),
      ...count(
        seen.nested,
        "list sits inside list items. Its own items are not checked.",
        "lists sit inside list items. Their own items are not checked.",
      ),
      ...count(
        seen.deep,
        "object is nested too deeply to inspect.",
        "objects are nested too deeply to inspect.",
      ),
      ...count(
        seen.unconfirmed,
        "field has a value the runner cannot check.",
        "fields have values the runner cannot check.",
      ),
      ...(more ? ["This response has more fields than this short list covers."] : []),
    ],
  }
}

const selection = z.strictObject({ target: key, source: key })
const reviewed = selection.extend({ revision: z.string().regex(/^[0-9a-f]{64}$/) })
function locate({ target, source: name }: z.infer<typeof selection>) {
  const { environments } = config()
  const profile = !isSample(target) && Object.hasOwn(environments, target) ? environments[target] : undefined
  const available = profile?.url ? sources(profile) : {}
  const source = Object.hasOwn(available, name) ? available[name] : undefined
  if (!profile || source?.kind !== "http")
    throw new InputError("Choose a registered HTTP endpoint on a saved website.")
  const revision = createHash("sha256")
    .update(JSON.stringify([target, name, profile.url, source]))
    .digest("hex")
  return { profile, source, revision }
}

/** Identify the registered address without contacting it or returning it. */
export function contractBinding(raw: unknown) {
  return { revision: locate(selection.parse(raw)).revision }
}

export async function observeContract(raw: unknown, signal: AbortSignal): Promise<Observation> {
  const input = reviewed.parse(raw)
  const choice = { target: input.target, source: input.source }
  const { profile, source, revision } = locate(choice)
  if (revision !== input.revision)
    throw new InputError("The endpoint changed after you opened this form. Nothing was read. Try again.")
  if (source.format && source.format !== "json")
    throw new InputError("Suggestions need a JSON endpoint. Nothing was read.")
  const snapshot = await readSource(profile, source, signal)
  let current: string | undefined
  try {
    current = locate(choice).revision
  } catch {
    // The endpoint was removed during the read.
  }
  if (current !== revision)
    throw new InputError("The endpoint changed while it was being read. The response was discarded. Try again.")
  const { status, mediaType } = snapshot
  if (status === undefined || status < 200 || status >= 300)
    throw new InputError("The endpoint returned HTTP " + status + ". Suggestions need a 200–299 response.")
  if (snapshot.format !== "json")
    throw new InputError("The endpoint did not return JSON. Suggestions need a JSON response.")
  const { suggestions, notes } = suggestChecks(snapshot.document())
  const json = mediaType === "application/json"
  if (json)
    suggestions.unshift({
      id: "media-type",
      field: "",
      expects: "application/json",
      evidence: "Declared by this response.",
      recommended: true,
      checks: [{ op: "content-type", value: "application/json" }],
    })
  else notes.push("The response does not declare application/json, so no media type is suggested.")
  return { revision, readAt: snapshot.at, status, suggestions, notes }
}
