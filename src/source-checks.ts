import type { Reading, Source, SourceInfo, SourceProof } from "./evidence-spec.ts"
import type { RecordSpan } from "./metrics.ts"
import { InputError, type Check, type Probe, type Row, type Profile, type Plan } from "./model.ts"
import { adapterVersion, describeSources, readSource, sources, type Snapshot } from "./source-registry.ts"
import { condition, sourceLabels } from "./scopes.ts"

// Browser interactions and independent observations share a plan but not
// a runtime. One adapter invocation, file or server response is a snapshot.
// All checks against that source in this run use that very same snapshot.
export function checkSources(
  profile: Profile,
  list: Probe[],
  browserIds: string[],
  fields: Set<string>,
  builtin = false,
): Check {
  const available = sources(profile, builtin)
  const ids = new Set<string>()
  const used = new Set<string>()
  for (const p of list) {
    if (ids.has(p.id) || browserIds.includes(p.id)) throw new InputError("Give each check a distinct ID.")
    ids.add(p.id)
    const r = p.read
    const source = available[r.source]
    if (!source || !Object.hasOwn(available, r.source))
      throw new InputError("Choose an available evidence source for “" + p.title + "”.")
    if (r.after && !browserIds.includes(r.after))
      throw new InputError("Choose a planned browser checkpoint as the prerequisite.")
    if (r.from && !fields.has(r.from))
      throw new InputError("The check needs an available data field named “" + r.from + "”.")
    if (r.op === "status" && source.kind !== "http")
      throw new InputError("Only HTTP sources have a status code.")
    if (r.path && source.kind !== "adapter" && source.format === "text")
      throw new InputError("A plain text source has no fields. Compare the whole document.")
    used.add(r.source)
  }
  if (used.size > 12) throw new InputError("Choose at most 12 evidence sources per test.")
  const selected = describeSources(profile, builtin).filter((s) => used.has(s.name))
  const adapters = Object.fromEntries(
    selected.filter((s) => s.kind === "adapter").map((s) => [s.name, adapterVersion(available[s.name]!)!]),
  )
  return {
    id: "sources",
    title: "Independent checks",
    effect: "inspect",
    scope: "run",
    required: [...ids],
    sources: selected,
    probes: list,
    ...(Object.keys(adapters).length ? { adapters } : {}),
    instructions: selected.map((s) => sourceLabels[s.kind] + " · " + s.title + " · read once"),
  }
}

const absent = Symbol("absent")
function atPointer(root: unknown, path: string) {
  let value = root
  const tokens = path.split("/").slice(1)
  for (const [index, raw] of tokens.entries()) {
    const field = raw.replaceAll("~1", "/").replaceAll("~0", "~")
    if (
      value === null ||
      typeof value !== "object" ||
      (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(field))
    )
      throw new InputError(
        "The observed structure does not support this field. Check the source and field path.",
      )
    if (!Object.hasOwn(value, field)) {
      if (index === tokens.length - 1) return absent
      throw new InputError("A parent field is missing. The requested field could not be inspected.")
    }
    value = (value as Record<string, unknown>)[field]
  }
  return value
}
function match(value: unknown, op: Reading["op"], operand: unknown) {
  switch (op) {
    case "status":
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

type Context = {
  profile: Profile
  plan: Plan
  rows: Row[]
  signal: AbortSignal
  clean: (s: string) => string
  resolveField: (key: string) => string | undefined
  record: (row: Row) => void
  span: RecordSpan
  event: (text: string) => void
}
function measure(snapshot: Snapshot, read: Reading, source: Source, proof: SourceProof, ctx: Context) {
  proof.snapshot = snapshot.id
  proof.readAt = snapshot.at
  if (snapshot.status !== undefined) proof.status = snapshot.status
  if (read.op === "status")
    return { ok: snapshot.status === read.value, actual: "The server returned HTTP " + snapshot.status + "." }
  if (snapshot.status !== undefined && (snapshot.status < 200 || snapshot.status >= 300)) {
    throw new InputError(
      "The server returned HTTP " + snapshot.status + ". The requested document was not verified.",
    )
  }
  const value = atPointer(snapshot.document(), read.path ?? "")
  const expected = read.from ? ctx.resolveField(read.from) : read.value
  if (read.from && (expected === undefined || (read.op === "contains" && expected === "")))
    throw new InputError("The supplied comparison value was unavailable or empty.")
  const ok = match(value, read.op, expected)
  const hidden =
    !!read.from ||
    !source.showValues ||
    /pass(?:word|code|phrase)|api[_-]?key|secret|token|cookie|authorization|session/i.test(read.path ?? "")
  let actual: string
  if (value === absent || (read.op === "count" && Array.isArray(value)))
    actual = description(value, ctx.clean)
  else if (read.op === "exists" || read.op === "missing") actual = "The requested field was present."
  else if (hidden) {
    proof.hidden = true
    actual = ok
      ? "The source matched the expectation. Its value is hidden."
      : "The source did not match the expectation. Its value is hidden."
  } else if (typeof value === "string" && value.length > 4096) {
    proof.hidden = true
    actual = ok
      ? "The text matched the expectation. The document is too long to display."
      : "The text did not match the expectation. The document is too long to display."
  } else actual = description(value, ctx.clean)
  return { ok, actual }
}

export async function executeSources(check: Check, ctx: Context) {
  const { signal, profile, plan, rows } = ctx
  const all = sources(profile)
  const cache = new Map<string, Promise<Snapshot>>()
  async function load(info: SourceInfo, source: Source) {
    const start = Date.now()
    ctx.event("Reading " + info.title + " once for this test.")
    try {
      const result = await readSource(profile, source, signal, check.adapters?.[info.name])
      ctx.span({ kind: "check", at: start, ms: Date.now() - start, ok: true, name: "source/" + info.name })
      return result
    } catch (error) {
      ctx.span({
        kind: "check",
        at: start,
        ms: Date.now() - start,
        ok: false,
        name: "source/" + info.name,
        problem: signal.aborted ? "cancelled" : "source",
      })
      throw error
    }
  }
  for (const { id, title, read } of check.probes ?? []) {
    signal.throwIfAborted()
    const source = all[read.source]
    const info = check.sources?.find((item) => item.name === read.source)
    if (!source || !info) throw new InputError("A planned evidence source is no longer available.")
    const proof: SourceProof = {
      kind: info.kind,
      title: ctx.clean(info.title),
      name: info.name,
      op: read.op,
      path: read.path,
    }
    const record = (status: Row["status"], actual: string) =>
      ctx.record({
        id,
        title: ctx.clean(title),
        expected: ctx.clean(condition(read)),
        check: check.id,
        status,
        actual,
        source: "source",
        time: Date.now(),
        proof,
      })
    if (
      read.after &&
      !plan.widths.every((width) =>
        rows.some(
          (row) =>
            row.width === width &&
            row.id === read.after &&
            !row.quality &&
            row.status === "pass" &&
            (row.check === "agent" || row.check === "recording"),
        ),
      )
    ) {
      proof.blockedBy = read.after
      const required = (plan.agent ?? plan.request.recording)?.checkpoints.find((c) => c.id === read.after)
      record(
        "inconclusive",
        "Skipped because “" +
          ctx.clean(required?.title ?? read.after) +
          "” was not confirmed at every width.",
      )
      continue
    }
    try {
      if (!cache.has(info.name)) cache.set(info.name, load(info, source))
      const snapshot = await cache.get(info.name)!
      const result = measure(snapshot, read, source, proof, ctx)
      record(result.ok ? "pass" : "fail", result.actual)
    } catch (e) {
      signal.throwIfAborted()
      record("inconclusive", e instanceof InputError ? e.message : "The source could not be verified.")
    }
  }
}
