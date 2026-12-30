import type { Reading } from "./evidence-spec.ts"

export type ContractCheck = Omit<Reading, "source">
export type Note = { reason: string; fields?: string[]; count?: number }
export class Unsupported extends Error {}
export const emptyListNote = "An empty list leaves its item checks unverified, so the test does not pass"

type Fields = Record<string, unknown>
type Atom = "string" | "boolean" | "object" | "array" | "null" | "integer" | "fraction"
type Shape = {
  /** Undefined allows every type. */
  types?: Set<Atom>
  required: Set<string>
  properties: Map<string, unknown[]>
  items: unknown[]
  requestOnly: boolean
  inferred: boolean
  rules: Set<string>
}

const limits = { schemas: 3000, nesting: 40, depth: 5 }
const atoms: Record<string, Atom[]> = {
  string: ["string"],
  boolean: ["boolean"],
  object: ["object"],
  array: ["array"],
  null: ["null"],
  integer: ["integer"],
  number: ["integer", "fraction"],
}
// Each of these can only narrow a contract. Leaving one out can miss a defect
// but never rejects a valid response. The preview lists them as not compared.
const narrowing =
  "enum const format pattern minimum maximum exclusiveMinimum exclusiveMaximum multipleOf minLength maxLength minItems maxItems uniqueItems minProperties maxProperties additionalProperties patternProperties propertyNames contains prefixItems not if dependentSchemas dependentRequired unevaluatedProperties unevaluatedItems".split(
    " ",
  )
const privateName =
  /pass(?:word|wd|code|phrase|port)|secret|token|credential|cookie|session|authori[sz]ation|(?:api|access|private)[_-]?key|signature|e[_-]?mail|phone|birth|salary|iban|social[_-]?security/i
const privateWords = new Set(
  "auth oauth sso saml pass pwd key keys apikey apikeys otp pin ssn dob cvv cvc jwt csrf xsrf nonce salt hash card cards bank tax medical diagnosis patient address addresses gender religion ethnicity mobile".split(
    " ",
  ),
)
export const words = (name: string) =>
  name
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .filter(Boolean)
    .map((s) => s.toLowerCase())
export const sensitive = (name: string) => privateName.test(name) || words(name).some((s) => privateWords.has(s))
export const plainName = (name: string) =>
  /^[\p{L}\p{N}_$@.:-]{1,64}$/u.test(name) && !["__proto__", "prototype", "constructor"].includes(name)
export const isObject = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value)

const blank = (): Shape => ({
  required: new Set(),
  properties: new Map(),
  items: [],
  requestOnly: false,
  inferred: false,
  rules: new Set(),
})

/** Resolve local references and combine schemas. The budget covers one operation. */
export class Reader {
  document: unknown
  modern: boolean
  left = limits.schemas
  constructor(document: unknown, modern: boolean) {
    this.document = document
    this.modern = modern
  }

  lookup(ref: unknown) {
    if (typeof ref !== "string") throw new Unsupported("an invalid reference")
    if (!ref.startsWith("#/"))
      throw new Unsupported(ref.startsWith("#") ? "a named anchor" : "a reference outside this document")
    let value = this.document
    let tokens: string[]
    try {
      tokens = decodeURIComponent(ref.slice(2)).split("/")
    } catch {
      throw new Unsupported("an invalid reference")
    }
    for (const token of tokens) {
      const name = token.replaceAll("~1", "/").replaceAll("~0", "~")
      if (!value || typeof value !== "object" || !Object.hasOwn(value, name))
        throw new Unsupported("a missing reference")
      value = (value as Fields)[name]
    }
    return value
  }

  /** Follow a reference to a path item, a parameter or a response. */
  object(value: unknown): Fields {
    for (let hops = 0; hops < 10; hops++) {
      if (!isObject(value)) throw new Unsupported("an invalid entry")
      if (value.$ref === undefined) return value
      value = this.lookup(value.$ref)
    }
    throw new Unsupported("a circular reference")
  }

  shape(schema: unknown, trail: string[] = [], nesting = 0): Shape {
    if (--this.left < 0 || nesting > limits.nesting) throw new Unsupported("a schema that is too complex")
    if (schema === true) return blank()
    if (!isObject(schema)) throw new Unsupported("an invalid schema")
    if (schema.$id !== undefined || schema.$dynamicRef !== undefined)
      throw new Unsupported("a dynamic or relocated schema")
    const nested = (s: unknown, path = trail) => this.shape(s, path, nesting + 1)
    const parts: Shape[] = []
    if (schema.$ref !== undefined) {
      const ref = schema.$ref as string
      if (trail.includes(ref)) throw new Unsupported("a circular reference")
      parts.push(nested(this.lookup(ref), [...trail, ref]))
    }
    // OpenAPI 3.0 ignores everything beside a reference. 3.1 applies both.
    if (schema.$ref === undefined || this.modern) {
      parts.push(own(schema))
      for (const s of list(schema.allOf)) parts.push(nested(s))
      for (const name of ["anyOf", "oneOf"]) {
        const branches = list(schema[name]).map((s) => nested(s))
        if (branches.length < 2) parts.push(...branches)
        else parts.push(union(branches, name))
      }
    }
    const result = combine(parts)
    // Authors use both of these beside references, even where a strict reader
    // would ignore them. Either one asks for fewer checks, never for more.
    if (schema.nullable === true) result.types?.add("null")
    if (schema.writeOnly === true) result.requestOnly = true
    return result
  }
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

function own(schema: Fields): Shape {
  const shape = blank()
  if (schema.type !== undefined) {
    const names = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!names.length || names.some((n) => typeof n !== "string" || !Object.hasOwn(atoms, n)))
      throw new Unsupported("an unknown type")
    shape.types = new Set(names.flatMap((n) => atoms[n]!))
  } else if (!["$ref", "allOf", "anyOf", "oneOf"].some((k) => k in schema)) {
    // Documents often leave out the type of an object or a list.
    const type = isObject(schema.properties) ? "object" : schema.items !== undefined ? "array" : undefined
    if (type) {
      shape.types = new Set([type])
      shape.inferred = true
    }
  }
  for (const name of list(schema.required)) if (typeof name === "string") shape.required.add(name)
  if (isObject(schema.properties))
    for (const [name, value] of Object.entries(schema.properties)) shape.properties.set(name, [value])
  // Items after a tuple prefix follow a different rule from the ones in it.
  if (schema.items !== undefined && !Array.isArray(schema.items) && schema.prefixItems === undefined)
    shape.items.push(schema.items)
  for (const rule of narrowing)
    if (schema[rule] !== undefined && schema[rule] !== true) shape.rules.add(rule)
  if (schema.uniqueItems === true) shape.rules.add("uniqueItems")
  return shape
}

// The value matches one of several schemas. Only the possible types are known.
function union(branches: Shape[], name: string): Shape {
  const shape = blank()
  if (branches.every((b) => b.types)) shape.types = new Set(branches.flatMap((b) => [...b.types!]))
  shape.requestOnly = branches.some((b) => b.requestOnly)
  const choices = branches.filter((b) => !(b.types?.size === 1 && b.types.has("null")))
  if (choices.length > 1) shape.rules.add(name)
  return shape
}

function combine(parts: Shape[]): Shape {
  const shape = blank()
  for (const p of parts) {
    if (p.types) {
      const before = shape.types
      shape.types = before ? new Set([...p.types].filter((t) => before.has(t))) : new Set(p.types)
      if (!shape.types.size) throw new Unsupported("contradictory types")
    }
    for (const name of p.required) shape.required.add(name)
    for (const [name, schemas] of p.properties)
      shape.properties.set(name, [...(shape.properties.get(name) ?? []), ...schemas])
    shape.items.push(...p.items)
    shape.requestOnly ||= p.requestOnly
    shape.inferred ||= p.inferred
    for (const rule of p.rules) shape.rules.add(rule)
  }
  return shape
}

function typeName(types?: Set<Atom>) {
  if (types?.size === 1) return types.has("fraction") ? "number" : [...types][0]
  if (types?.size === 2 && types.has("integer") && types.has("fraction")) return "number"
}

/**
 * Turn a response schema into comparisons the runner already supports. Only a
 * guaranteed field becomes a check. Everything else is reported in the notes.
 */
export function contractChecks(reader: Reader, schema: unknown, room: number) {
  const checks: ContractCheck[] = []
  const notes = new Map<string, string[]>()
  const note = (reason: string, field: string) => {
    const fields = notes.get(reason)
    if (fields) fields.push(field)
    else notes.set(reason, [field])
  }
  let hidden = 0
  let unusual = 0
  const queue: { path: string; item?: string; depth: number; schemas: unknown[] }[] = [
    { path: "", depth: 0, schemas: [schema] },
  ]
  for (const { path, item, depth, schemas } of queue) {
    const inList = item !== undefined
    const root = !path && !inList
    const label = (inList ? path + "[]" + item : path) || "the whole response"
    let shape: Shape
    try {
      shape = combine(schemas.map((s) => reader.shape(s)))
    } catch (e) {
      if (root || !(e instanceof Unsupported)) throw e
      note("Not checked because the schema uses " + e.message, label)
      continue
    }
    if (shape.requestOnly) {
      if (root) throw new Unsupported("a value that is only sent in requests")
      note("Sent in requests only", label)
      continue
    }
    const type = typeName(shape.types)
    const place = {
      ...(path ? { path } : {}),
      ...(inList ? { items: { mode: "all" as const, ...(item ? { path: item } : {}) } } : {}),
    }
    const add: ContractCheck[] = []
    // A type comparison on a list cannot decide about an item without the
    // field. A separate presence check turns that into a failure.
    if (inList ? item : path && !type) add.push({ ...place, op: "exists" })
    if (type) add.push({ ...place, op: "type", value: type })
    if (checks.length + add.length > room) {
      note("Beyond the limit of " + room + " response checks per test", label)
      continue
    }
    checks.push(...add)
    for (const rule of shape.rules) note("Rule not compared · " + rule, label)
    if (shape.inferred) note("Type taken from the structure because none is given", label)
    if (!type) {
      note(
        shape.types?.has("null")
          ? "May be null, so its type and contents are not checked"
          : shape.types
            ? "Allows several types, so its type is not checked"
            : "No type is given, so its contents are not checked",
        label,
      )
      continue
    }
    if (type === "array") {
      if (inList) note("List inside a list, so its items are not checked", label)
      else if (shape.items.length) queue.push({ path, item: "", depth, schemas: shape.items })
    }
    if (type !== "object") continue
    for (const name of new Set([...shape.properties.keys(), ...shape.required])) {
      if (sensitive(name)) hidden++
      else if (!plainName(name)) unusual++
      else {
        const field = "/" + name.replaceAll("~", "~0").replaceAll("/", "~1")
        const next = inList ? { path, item: item + field } : { path: path + field }
        const shown = label === "the whole response" ? field : label + field
        if (!shape.required.has(name)) note("Optional, so not checked", shown)
        else if (depth >= limits.depth || (next.item ?? next.path).length > 350) note("Nested too deeply", shown)
        else queue.push({ ...next, depth: depth + 1, schemas: shape.properties.get(name) ?? [] })
      }
    }
  }
  const all: Note[] = [...notes].map(([reason, fields]) => ({ reason, fields }))
  if (hidden) all.push({ reason: "Name looks private, so it is hidden and not checked", count: hidden })
  if (unusual) all.push({ reason: "Name has unusual characters, so it is not checked", count: unusual })
  if (checks.some((c) => c.items))
    all.push({ reason: emptyListNote })
  return { checks, notes: all }
}
