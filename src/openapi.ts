import { createHash } from "node:crypto"
import { localFile } from "./cli-files.ts"
import { httpSource, mediaType } from "./evidence-spec.ts"
import { InputError } from "./model.ts"
import {
  contractChecks,
  isObject,
  plainName,
  Reader,
  sensitive,
  Unsupported,
  words,
  type ContractCheck,
  type Note,
} from "./openapi-schema.ts"
import { DuplicateField, parseJson } from "./request-json.ts"

const limits = { mebibytes: 8, paths: 5000, checks: 40 }
// Leave out operations that do more than read, even if they are declared as GET.
const actions = new Set(
  "delete remove destroy purge reset clear flush revoke logout signout logoff login signin signup register subscribe unsubscribe activate deactivate enable disable cancel approve reject confirm accept decline send resend trigger execute invoke run start stop pause resume restart shutdown reboot kill create insert add update upsert edit modify set write save upload import migrate seed sync refresh rebuild reindex retry generate redirect callback webhook webhooks checkout pay purchase buy submit vote track click".split(
    " ",
  ),
)
const strong = /^(?:delete|remove|destroy|purge|revoke|unsubscribe|logout|signout)(?!e?d$)/
const reading = new Set("get list read fetch find search show view describe count check lookup query".split(" "))
const restricted = new Set(
  "me self my admin internal private debug env trace dump heapdump threaddump actuator".split(" "),
)

export type Operation = { path: string; status: number; checks: ContractCheck[]; notes: Note[] }
export type Skipped = { path: string; reason: string }
export type Contract = {
  version: string
  sha256: string
  operations: Operation[]
  skipped: Skipped[]
  otherMethods: number
  notes: string[]
}

export function safePath(path: string) {
  return /^(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(path) && httpSource.shape.path.safeParse(path).success
}
// A path can carry a share link, a person's ID or a key. Never quote one.
const opaque = (s: string) =>
  /[@;=%&]/.test(s) ||
  /^\d{5,}$|\d{6}/.test(s) ||
  /^(?=.*\d)[0-9a-f-]{8,}$/i.test(s) ||
  /^eyJ/.test(s) ||
  (s.length >= 20 && /\d/.test(s) && /[a-z]/i.test(s) && !/^[a-z]+(?:[-_.][a-z]+)*[-_.]?v?\d{1,3}$/i.test(s)) ||
  s.length > 60
function display(path: string) {
  const [plain = ""] = path.split(/[?#]/)
  return (
    plain
      .split("/")
      .map((s) => (!/^\{[^{}]*\}$/.test(s) && opaque(s) ? "…" : s.replace(/[^A-Za-z0-9._~{}:*+$!'(),-]/g, "�")))
      .join("/")
      .slice(0, 200) + (plain === path ? "" : "?…")
  )
}

class Skip extends Error {}
function skip(condition: unknown, reason: string) {
  if (condition) throw new Skip(reason)
}
function need(condition: unknown, reason: string): asserts condition {
  skip(!condition, reason)
}

function checkPath(path: string, full: string) {
  skip(!path.startsWith("/"), "The path does not start with /")
  skip(/[?#]/.test(path), "The path contains a query or fragment")
  skip(/[{}]/.test(path), "The path needs a parameter")
  const segments = full.split("/").filter(Boolean)
  skip(segments.some(opaque), "The path may contain an ID, a personal detail or a credential")
  skip(!safePath(full), "The path uses characters or segments that are not allowed")
  skip(
    segments.some((s) => sensitive(s) || (s.startsWith(".") && s !== ".well-known") || words(s).some((w) => restricted.has(w))),
    "The path looks private or restricted",
  )
}
function checkEffect(path: string, operation: Record<string, unknown>) {
  const acts = (all: string[]) => all.some((w) => actions.has(w) || strong.test(w))
  const id = typeof operation.operationId === "string" ? words(operation.operationId) : []
  const [verb = ""] = typeof operation.summary === "string" ? words(operation.summary) : []
  skip(
    acts(words(path)) ||
      (!reading.has(id[0]!) && acts(id)) ||
      acts([verb, verb.replace(/s$/, ""), verb.replace(/es$/, "")]),
    "The path, operation ID or summary suggests a side effect",
  )
  skip(operation.callbacks !== undefined, "The operation declares callbacks")
  skip(operation.requestBody !== undefined, "The operation declares a request body")
}

function parameters(reader: Reader, levels: unknown[]) {
  const all = new Map<string, Record<string, unknown>>()
  for (const level of levels) {
    if (level === undefined) continue
    if (!Array.isArray(level)) throw new Unsupported("an invalid parameter list")
    for (const entry of level) {
      const p = reader.object(entry)
      // An operation can override a parameter from its path item.
      all.set(p.in + ":" + p.name, p)
    }
  }
  const optional: string[] = []
  for (const { name, in: place, required } of all.values()) {
    need(typeof name === "string", "A parameter is invalid")
    skip(place === "cookie" || sensitive(name), "A parameter looks like a credential or a session")
    skip(required === true || (place !== "query" && place !== "header"), "The operation needs a parameter")
    optional.push(name)
  }
  return optional
}

// An absent declaration means public in OpenAPI. If schemes are defined but
// never applied anywhere, the author's intent is unknown.
function checkAccess(operation: Record<string, unknown>, root: Record<string, unknown>, unapplied: boolean) {
  const security = operation.security ?? root.security
  if (security === undefined)
    return skip(unapplied, "The document defines sign-in schemes but does not say where they apply")
  need(Array.isArray(security) && security.every(isObject), "The security declaration is invalid")
  const needs = security.filter((s) => Object.keys(s).length)
  skip(needs.length && needs.length < security.length, "Sign-in is optional, so the guest response is unclear")
  skip(needs.length, "The operation needs sign-in")
}

function response(reader: Reader, operation: Record<string, unknown>) {
  const responses = operation.responses
  need(isObject(responses), "No successful response is documented")
  const codes = Object.keys(responses)
  skip(
    codes.some((c) => c === "401" || c === "403"),
    "The operation documents a sign-in or permission error",
  )
  const success = codes.filter((c) => /^2/.test(c))
  skip(!success.length, "No successful response is documented")
  skip(success.length > 1, "Several successful responses are documented")
  const code = success[0]!
  skip(!/^2\d\d$/.test(code), "The successful response has no exact status")
  const { content } = reader.object(responses[code])
  need(isObject(content) && Object.keys(content).length, "The successful response has no documented body")
  const formats = Object.keys(content)
  skip(formats.length > 1, "Several response formats are documented")
  const media = mediaType(formats[0]!.split(";", 1)[0]!)
  need(media && /[+/]json$/.test(media), "The response is not JSON")
  const entry = content[formats[0]!]
  need(isObject(entry) && entry.schema !== undefined, "The response has no schema")
  return { status: Number(code), media, schema: entry.schema }
}

/** The document names a server path. The CLI and the app each say how to add one. */
export const serverPathNote =
  "The document lists a server with a path. Servers are ignored. Add --base-path if the site needs one."

function checkBase(basePath: string) {
  if (basePath && (!safePath(basePath) || basePath.endsWith("/")))
    throw new InputError("Use a plain base path such as /api/v1 without a trailing slash.")
}

/** Read one local document. */
export function readContract(file: string, basePath = ""): Contract {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(file))
    throw new InputError("Choose a local file. Workbench does not download OpenAPI documents.")
  checkBase(basePath)
  return parseContract(localFile(file, limits.mebibytes * 1024 ** 2), basePath)
}

/** Read a document in memory. Servers, examples and descriptions never leave it. */
export function parseContract(bytes: Uint8Array, basePath = ""): Contract {
  checkBase(basePath)
  let root: unknown
  try {
    root = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch (e) {
    if (e instanceof DuplicateField) throw new InputError(e.message)
    throw new InputError("Provide the OpenAPI document as JSON. Convert a YAML document first.")
  }
  if (!isObject(root)) throw new InputError("Provide an OpenAPI 3 document as a JSON object.")
  if (root.swagger !== undefined) throw new InputError("Convert this Swagger 2 document to OpenAPI 3 first.")
  const version = root.openapi
  if (typeof version !== "string" || !/^3\.[01]\.\d{1,3}$/.test(version))
    throw new InputError("Use an OpenAPI 3.0 or 3.1 document.")
  const modern = version.startsWith("3.1")
  if (
    root.jsonSchemaDialect !== undefined &&
    root.jsonSchemaDialect !== "https://spec.openapis.org/oas/3.1/dialect/base" &&
    root.jsonSchemaDialect !== "https://json-schema.org/draft/2020-12/schema"
  )
    throw new InputError("This document uses a custom JSON Schema dialect. Use the OpenAPI 3.1 default.")
  if (!isObject(root.paths)) throw new InputError("The document has no paths to import.")
  const entries = Object.entries(root.paths).filter(([path]) => !path.startsWith("x-"))
  if (entries.length > limits.paths)
    throw new InputError("Use a document with up to " + limits.paths + " paths.")

  const secured = (value: unknown) => isObject(value) && value.security !== undefined
  const unapplied =
    isObject(root.components) &&
    isObject(root.components.securitySchemes) &&
    Object.keys(root.components.securitySchemes).length > 0 &&
    !entries.some(([, item]) => isObject(item) && Object.values(item).some(secured))
  const operations: Operation[] = []
  const skipped: Skipped[] = []
  let otherMethods = 0
  for (const [path, value] of entries) {
    const full = basePath + path
    try {
      const reader = new Reader(root, modern)
      const item = reader.object(value)
      otherMethods += Object.keys(item).filter((k) =>
        /^(?:put|post|delete|options|head|patch|trace)$/.test(k),
      ).length
      if (item.get === undefined) continue
      checkPath(path, full)
      skip(isObject(value) && value.$ref !== undefined && Object.keys(value).length > 1, "The path mixes a reference with other fields")
      const operation = item.get
      need(isObject(operation), "The operation is invalid")
      skip(
        item.servers !== undefined || operation.servers !== undefined,
        "The operation declares its own server",
      )
      checkEffect(path, operation)
      const optional = parameters(reader, [item.parameters, operation.parameters])
      checkAccess(operation, root, unapplied)
      const { status, media, schema } = response(reader, operation)
      const { checks, notes } = contractChecks(reader, schema, limits.checks - 2)
      skip(!checks.length, "The response schema has no structure to check")
      if (optional.length) {
        const fields = optional.filter(plainName)
        notes.unshift({
          reason: "Optional parameters are left out of the request",
          ...(fields.length === optional.length ? { fields } : { count: optional.length }),
        })
      }
      if (operation.deprecated === true) notes.unshift({ reason: "The document marks this operation as deprecated" })
      operations.push({
        path: full,
        status,
        checks: [{ op: "status", value: status }, { op: "content-type", value: media }, ...checks],
        notes,
      })
    } catch (e) {
      if (!(e instanceof Skip || e instanceof Unsupported)) throw e
      skipped.push({ path: display(full), reason: e instanceof Skip ? e.message : "The contract uses " + e.message })
    }
  }
  const notes: string[] = []
  const prefixed = (Array.isArray(root.servers) ? root.servers : []).some(
    (s) => isObject(s) && typeof s.url === "string" && /^(?:https?:\/\/[^/]+)?\/[^/]/i.test(s.url),
  )
  if (prefixed && !basePath) notes.push(serverPathNote)
  return {
    version,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    operations,
    skipped,
    otherMethods,
    notes,
  }
}
