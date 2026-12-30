import { createHash } from "node:crypto"
import { setImmediate } from "node:timers/promises"
import { z } from "zod"
import {
  candidates,
  changesFor,
  claims,
  placeId,
  removal,
  type Candidate,
  type Observed,
  type Place,
  type Rule,
  type Variant,
} from "./api-changes.ts"
import { maxProbes, type Improvement, type Strength, type StrengthPlan } from "./api-strength-types.ts"
import { previewDeployment } from "./batch.ts"
import { signature } from "./case-history.ts"
import { suggestChecks } from "./contract.ts"
import { guestJsonSource } from "./guest-json.ts"
import { config, loadCase } from "./local.ts"
import { InputError, key, type Check, type Plan, type Probe, type Row } from "./model.ts"
import { plan } from "./plan.ts"
import { outcome } from "./results.ts"
import { condition, probes } from "./scopes.ts"
import { executeSources } from "./source-checks.ts"
import { decode, readSource, responseFormat, type Snapshot } from "./source-registry.ts"

// Would a passing API test notice if its response changed? One approved guest
// GET supplies the response. Every change after that exists only in memory and
// is judged by the same comparisons and verdict rules as an ordinary run.
export const planned = [
  "An error message, a web page or null in place of the data",
  "HTTP 500, or a different success status with the same data",
  "The same data declared as text/plain",
  "The main list missing, null or empty",
  "Each field this test names missing, null or of a different type, in every item and in the last item",
]
const limits = [
  "This is one response at one time. It shows what the API returned, not what it must return.",
  "Different values, order, response time and size were not tried. A type check does not notice a wrong price.",
  "Time and size limits keep their measured values, so they never count as noticing a change.",
]
const maxSharper = 3

type Scope = { view: StrengthPlan; plan: Plan; check: Check; probes: Probe[] } & Pick<
  ReturnType<typeof guestJsonSource>,
  "profile" | "source"
>
const refusals: Record<string, string> = {
  agent: "This test needs a model. Choose a saved API test without model calls.",
  separate: "This test submits data. Choose a saved API test that only reads.",
}

async function locate(name: string): Promise<Scope> {
  const test = loadCase(name)
  const { request } = test
  const { target } = request
  const cfg = config()
  if (!Object.hasOwn(cfg.environments, target)) throw new InputError("Choose a saved test for a configured website.")
  // The same readiness rules as a deployment check. This refuses stale plans,
  // withdrawn expectations, models, submissions and simulated setups.
  const preview = await previewDeployment(target, [name])
  const ready = preview.tests[0]!
  if (ready.status !== "ready") throw new InputError(ready.reason ?? refusals[ready.status] ?? "This test is not ready to run.")
  if (ready.widths.length) throw new InputError("This test opens a browser. Choose a saved API test.")
  const p = await plan({ ...request, usePi: false }, cfg, undefined, { prepared: test.prepared })
  const list = probes(p)
  const check = p.checks.find((c) => c.id === "sources")
  if (p.revision !== test.revision || p.checks.length !== 1 || !check)
    throw new InputError("The setup has changed since this test was saved. Review the saved test first.")
  const names = [...new Set(list.map((q) => q.read.source))]
  if (names.length !== 1)
    throw new InputError("This test reads " + names.length + " endpoints. Choose a test that reads one.")
  if (list.some((q) => q.read.from))
    throw new InputError("This test compares with saved test data. Choose a test with public expected values.")
  if (list.some((q) => q.read.op === "status" && (Number(q.read.value) < 200 || Number(q.read.value) > 299)))
    throw new InputError("This test expects an HTTP status outside 200–299. Changes need a successful JSON response.")
  const { profile, source, binding } = guestJsonSource(target, names[0]!, request.path)
  const stamp = createHash("sha256")
    .update(JSON.stringify(["qa.api-strength/v1", name, test.updated, signature(test), p.revision, binding, preview.host]))
    .digest("hex")
  const view: StrengthPlan = {
    format: "qa.api-strength.plan/v1",
    test: name,
    updated: test.updated,
    environment: target,
    host: preview.host,
    source: { name: names[0]!, title: source.title },
    request: "One guest GET. No sign-in, redirects or retries.",
    checks: list.map((q) => ({ id: q.id, title: q.title, expected: condition(q.read) })),
    fields: claims(list).map(placeId).filter((id) => id !== "(response)"),
    changes: planned,
    stamp,
  }
  return { view, plan: p, check, probes: list, profile, source }
}

const named = z.strictObject({ name: key })
/** Review the exact scope. This never contacts the site. */
export async function planStrength(raw: unknown): Promise<StrengthPlan> {
  return (await locate(named.parse(raw).name)).view
}

// Budgets keep their measurements. Everything else follows from the changed response.
function changed(base: Snapshot, variant: Variant, source: Scope["source"]): Snapshot {
  const mediaType = variant.mediaType ?? base.mediaType
  const format = responseFormat(source.format, mediaType)
  const document = Object.hasOwn(variant, "document") ? variant.document : base.document()
  return {
    ...base,
    status: variant.status ?? base.status,
    mediaType,
    format,
    document: () =>
      variant.text === undefined && format === "json"
        ? document
        : decode({ bytes: Buffer.from(variant.text ?? JSON.stringify(document)), format }),
  }
}

const strengths = { fail: "caught", inconclusive: "inconclusive", pass: "missed" } as const

export async function measureStrength(raw: unknown, signal: AbortSignal): Promise<Strength> {
  const { name, expect } = named.extend({ expect: z.string().regex(/^[0-9a-f]{64}$/) }).parse(raw)
  const scope = await locate(name)
  if (scope.view.stamp !== expect)
    throw new InputError("The test or its endpoint changed after you reviewed it. Nothing was read. Review it again.")
  const { profile, source, view } = scope
  const base = await readSource(profile, source, signal)
  // A failed second look means the reviewed scope no longer exists.
  const current = await locate(name).then((s) => s.view.stamp, () => undefined)
  signal.throwIfAborted()
  if (current !== expect)
    throw new InputError("The test or its endpoint changed during the read. The response was discarded. Review it again.")

  async function judge(list: Probe[], response: Snapshot) {
    const check = { ...scope.check, probes: list, required: list.map((q) => q.id) }
    const p = { ...scope.plan, checks: [check] }
    const rows: Row[] = []
    await executeSources(check, {
      profile, plan: p, rows, signal,
      clean: (s) => s,
      resolveField: () => undefined,
      record: (row) => rows.push(row),
      span: () => {},
      event: () => {},
      read: async () => response,
    })
    return { rows, verdict: outcome({ plan: p, rows }) }
  }

  const before = await judge(scope.probes, base)
  const { test, updated, environment, host } = view
  const result: Strength = {
    format: "qa.api-strength/v1",
    finding: before.verdict === "fail" ? "failing" : "unconfirmed",
    test, updated, environment, host,
    source: view.source,
    read: { at: base.at, status: base.status },
    baseline: view.checks.map((c) => ({ ...c, status: before.rows.find((row) => row.id === c.id)?.status ?? "inconclusive" })),
    summary: { changes: 0, caught: 0, inconclusive: 0, missed: 0 },
    changes: [],
    suggestions: [],
    unresolved: [],
    otherFields: { fields: [], more: 0 },
    room: maxProbes - scope.probes.length,
    notes: [],
    limits,
  }
  if (before.verdict !== "pass") return result

  const { status } = base
  if (status === undefined || status < 200 || status > 299)
    throw new InputError("The endpoint returned HTTP " + status + ". Changes need a 200–299 response. None were tried.")
  if (base.format !== "json") throw new InputError("The endpoint did not return JSON, so no changes were tried.")
  const observed: Observed = { status, mediaType: base.mediaType, document: base.document() }

  const { changes, places, notes } = changesFor(scope.probes, observed)
  const responses = new Map<string, Snapshot>()
  for (const { id, title, variant } of changes) {
    await setImmediate(undefined, { signal })
    const response = changed(base, variant, source)
    responses.set(id, response)
    const { rows, verdict } = await judge(scope.probes, response)
    const decisive = verdict === "fail" ? "fail" : "inconclusive"
    result.changes.push({
      id,
      title,
      outcome: strengths[verdict as keyof typeof strengths],
      checks: rows.filter((row) => row.status === decisive).map((row) => row.title),
    })
  }
  for (const c of result.changes) result.summary[c.outcome]++
  result.summary.changes = result.changes.length
  result.finding = result.summary.missed ? "gaps" : "noticed"
  result.notes = [...notes, ...suggestChecks(observed.document).notes]

  // Offer a check only if it passes on the real response and stops a change.
  const same = (a: Rule, b: Rule) =>
    a.op === b.op && a.value === b.value && (a.path ?? "") === (b.path ?? "") &&
    a.items?.mode === b.items?.mode && (a.items?.path ?? "") === (b.items?.path ?? "")
  const ids = new Set(scope.probes.map((q) => q.id))
  let next = 0
  function added(rules: Rule[]): Probe[] {
    return rules.map((rule) => {
      const read = { source: view.source.name, ...JSON.parse(JSON.stringify(rule)) } as Probe["read"]
      do next++
      while (ids.has("added-" + next))
      return { id: "added-" + next, title: condition(read).replace(/\.$/, "").slice(0, 240), read }
    })
  }
  type Option = Candidate & { stops: Map<string, "caught" | "inconclusive"> }
  const options: Option[] = []
  const open = result.changes.filter((c) => c.outcome !== "caught")
  for (const candidate of open.length ? candidates(observed, places) : []) {
    const rules = candidate.rules.filter((r) => !scope.probes.some((q) => same(q.read, r)))
    if (!rules.length) continue
    await setImmediate(undefined, { signal })
    const trial = added(rules)
    if ((await judge(trial, base)).verdict !== "pass") continue
    const stops: Option["stops"] = new Map()
    for (const { id, outcome: was } of open) {
      const { verdict } = await judge(trial, responses.get(id)!)
      if (verdict === "fail") stops.set(id, "caught")
      else if (verdict === "inconclusive" && was === "missed") stops.set(id, "inconclusive")
    }
    if (stops.size) options.push({ ...candidate, rules, stops })
  }
  next = 0
  const missed = new Set(open.filter((c) => c.outcome === "missed").map((c) => c.id))
  const vague = new Set(open.filter((c) => c.outcome === "inconclusive").map((c) => c.id))
  const covered = new Set(places.map(placeId))
  // Greedy choice. A proven failure outranks a result that stays inconclusive.
  function choose(kind: Improvement["kind"], wanted: Set<string>, most: number) {
    for (let n = 0; n < most && wanted.size; n++) {
      const score = (o: Option) => {
        const hits = [...o.stops].filter(([id]) => wanted.has(id))
        return [hits.filter(([, how]) => how === "caught").length, hits.length, -Number(!!o.conditional), -o.rules.length]
      }
      const [best] = options
        .map((option) => ({ option, points: score(option) }))
        .filter(({ points }) => points[1]! > 0)
        .sort((a, b) => b.points.reduce((sum, v, i) => sum || v - a.points[i]!, 0))
      if (!best) return
      const { option } = best
      const stops = [...option.stops].filter(([id]) => wanted.has(id)).map(([change, how]) => ({ change, outcome: how }))
      const list = added(option.rules)
      result.suggestions.push({
        kind,
        expected: list.map((q) => condition(q.read)),
        ...(option.conditional && { note: "Add this only if an empty list is wrong." }),
        stops,
        probes: list,
      })
      if (option.place) covered.add(placeId(option.place))
      for (const [id, how] of option.stops) {
        missed.delete(id)
        if (how === "caught") vague.delete(id)
      }
    }
  }
  choose("gap", missed, Infinity)
  result.unresolved = [...missed]
  choose("sharper", vague, maxSharper)

  // Report the rest of the document apart from the tally. A test does not
  // have to cover every field, so these never lower the result.
  const outside: { id: string; expected: string[] }[] = []
  for (const s of suggestChecks(observed.document).suggestions) {
    const place: Place = { list: s.list, path: s.field }
    const change = covered.has(placeId(place)) ? undefined : removal(observed.document, place)
    if (!change) continue
    await setImmediate(undefined, { signal })
    if ((await judge(scope.probes, changed(base, change.variant, source))).verdict === "pass")
      outside.push({ id: placeId(place), expected: s.checks.map((c) => condition({ source: view.source.name, ...c })) })
  }
  result.otherFields = { fields: outside.slice(0, 6), more: Math.max(0, outside.length - 6) }
  return result
}
