import { compareDocument } from "./document-checks.ts"
import {
  httpComparison,
  mediaType,
  type Reading,
  type Source,
  type SourceInfo,
  type SourceProof,
} from "./evidence-spec.ts"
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
    if (httpComparison(r.op) && source.kind !== "http")
      throw new InputError("Choose an HTTP source for a response comparison.")
    if ((r.path || r.items) && source.kind !== "adapter" && source.format === "text")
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
  /** Supplies a response already in memory in place of a new read. */
  read?: typeof readSource
}
function measure(snapshot: Snapshot, read: Reading, source: Source, proof: SourceProof, ctx: Context) {
  proof.snapshot = snapshot.id
  proof.readAt = snapshot.at
  if (snapshot.status !== undefined) {
    proof.status = snapshot.status
    proof.ms = snapshot.ms
    proof.bytes = snapshot.bytes
  }
  if (read.op === "status")
    return { ok: snapshot.status === read.value, actual: "The server returned HTTP " + snapshot.status + "." }
  if (snapshot.status !== undefined && (snapshot.status < 200 || snapshot.status >= 300)) {
    throw new InputError(
      "The server returned HTTP " + snapshot.status + ". The requested document was not verified.",
    )
  }
  if (read.op === "max-ms" || read.op === "max-bytes") {
    const time = read.op === "max-ms"
    const measured = time ? snapshot.ms : snapshot.bytes
    if (measured === undefined || typeof read.value !== "number")
      throw new InputError("The complete response could not be measured.")
    return {
      ok: measured <= read.value,
      actual: time
        ? "The complete response took " + measured + " ms."
        : "The decoded response contained " + measured + (measured === 1 ? " byte." : " bytes."),
    }
  }
  if (read.op === "content-type") {
    if (!snapshot.mediaType)
      return { ok: false, actual: "The response did not declare a single valid media type." }
    const ok = snapshot.mediaType === mediaType(String(read.value))
    if (!ok && !source.showValues) {
      proof.hidden = true
      return { ok, actual: "The response declared a different media type. Its value is hidden." }
    }
    return { ok, actual: "The response declared " + ctx.clean(snapshot.mediaType) + "." }
  }
  const result = compareDocument(snapshot.document(), read, {
    clean: ctx.clean,
    showValues: source.showValues,
    table: snapshot.format === "csv",
    resolveField: ctx.resolveField,
  })
  if (result.hidden) proof.hidden = true
  if (result.items) proof.items = result.items
  return result
}

export async function executeSources(check: Check, ctx: Context) {
  const { signal, profile, plan, rows } = ctx
  const all = sources(profile)
  const cache = new Map<string, Promise<Snapshot>>()
  async function load(info: SourceInfo, source: Source) {
    const start = Date.now()
    ctx.event("Reading " + info.title + " once for this test.")
    try {
      const result = await (ctx.read ?? readSource)(profile, source, signal, check.adapters?.[info.name])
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
      record(result.ok === undefined ? "inconclusive" : result.ok ? "pass" : "fail", result.actual)
    } catch (e) {
      signal.throwIfAborted()
      record("inconclusive", e instanceof InputError ? e.message : "The source could not be verified.")
    }
  }
}
