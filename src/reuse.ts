import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import type { Action, Target } from "./actions.ts"
import { previewDeployment, type Deployment } from "./batch.ts"
import { signature } from "./case-history.ts"
import { caseInventory, config, hasCase, loadCase } from "./local.ts"
import { explain, InputError, key, type Config, type Plan, type Profile, type Request, type SavedCase } from "./model.ts"
import { commit } from "./openapi-import.ts"
import { frozen, genericIds, isSample, plan } from "./plan.ts"
import { condition } from "./scopes.ts"
import { privateField, privateValue, riskyControl } from "./sensitive.ts"
import { smokeTitles } from "./smoke.ts"
import type { Input as Verification } from "./verify/plan.ts"

// Bind copies of saved guest tests to a second registered website. Only the
// definition moves. Accounts, data, permissions, endpoints and every other
// setting stay where they are, and neither site is contacted.
export const reuseLimit = 200
export const reuseInput = z
  .strictObject({
    from: key,
    to: key,
    /** Omit to see how every saved test would fit. That never gives a stamp. */
    tests: z
      .array(key)
      .min(1, "Choose at least one test.")
      .max(reuseLimit, "Choose up to " + reuseLimit + " tests at a time.")
      .refine((names) => new Set(names).size === names.length, "Choose each test once.")
      .optional(),
  })
  .refine((v) => v.from !== v.to, "Choose two different websites.")
export type ReuseInput = z.infer<typeof reuseInput>

/** Where to resolve an obstacle. Shown as a link in the app. */
export type Obstacle = { text: string; open?: { site: string; view: "setup" | "tests" } }
export type ReuseRow = {
  test: string
  state: "new" | "saved" | "blocked"
  /** Name on the destination. Missing if the test cannot be reused. */
  as?: string
  kind: string
  goal: string
  widths: number[]
  interacts: boolean
  screenshots: boolean
  endpoints: { name: string; path: string }[]
  steps: string[]
  notes: string[]
  obstacles: Obstacle[]
}
export type ReusePreview = {
  format: "qa.reuse.preview/v1"
  from: { name: string; address: string }
  to: { name: string; address: string }
  tests: ReuseRow[]
  /** Settings that differ and stay as they are. */
  differences: string[]
  /** Saved definitions that cannot be read, so their site is unknown. */
  unreadable: number
  /** Only for an explicit selection in which every test fits. */
  stamp?: string
  /** One suite for both sites. Present once every selected test is saved. */
  verify?: Verification
}
type NewTest = { name: string; request: Request; revision: string }
type Draft = { preview: ReusePreview; profiles: string; destination: string; sources: SavedCase[]; tests: NewTest[] }

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const plain = (value: unknown) => JSON.parse(JSON.stringify(value))
const quote = (s: string) => "“" + s + "”"

function site(cfg: Config, name: string) {
  const profile = !isSample(name) && Object.hasOwn(cfg.environments, name) && cfg.environments[name]
  if (!profile || !profile.url) throw new InputError(quote(name) + " is not a registered website. See qa env list.")
  return profile
}
// A query can hold an identifier. Show that there is one, never its value.
function start(profile: Profile) {
  const { origin, pathname, search, hash } = new URL(profile.url)
  return { origin, exact: pathname + search + hash, shown: pathname + (search && "?…") + hash }
}
const address = (profile: Profile) => start(profile).origin + start(profile).shown

function describeTarget(t: Target) {
  const place = t.nth ? " (match " + (t.nth + 1) + ")" : ""
  if (t.label) return "the field " + quote(t.label) + place
  if (t.role) return "the " + t.role + (t.name ? " " + quote(t.name) : "") + place
  return (t.name ? quote(t.name) : t.selector ? t.selector : "the page") + place
}
function describeAction(a: Action): string {
  const t = describeTarget(a as Target)
  switch (a.op) {
    case "click":
      return "Click " + t
    case "download":
      return "Download with " + t
    case "click_text":
      return "Click the text " + quote(a.text ?? "")
    case "fill":
    case "type":
      return a.text ? "Type " + quote(a.text) + " into " + t : "Clear " + t
    case "select":
      return "Choose " + quote(a.option ?? "") + " in " + t
    case "press":
      return "Press " + a.key + (a.selector || a.role || a.label ? " on " + t : "")
    case "overlap":
      return "Enter " + quote(a.first) + ", then " + quote(a.second) + " in " + t + " and delay the first reply"
    case "wait":
      return a.ms ? "Wait " + a.ms + " ms" : "Wait for " + t
    case "guest_tab":
      return "Switch to the " + a.tab + " tab"
    case "fresh_guest":
      return "Start again as a new guest"
    case "reset":
      return "Return to the start address"
    case "back":
      return "Go back"
    case "reload":
      return "Reload the page"
    case "watch_reload":
      return "Reload the page and watch it load"
    default:
      return a.op[0]!.toUpperCase() + a.op.slice(1).replaceAll("_", " ") + " " + t
  }
}
function steps({ request }: SavedCase, p: Plan) {
  const { recording, probes = [] } = request
  const list: string[] = []
  for (const c of p.checks) {
    if (c.id === "smoke") list.push(...smokeTitles)
    else if (c.id === "assertions") list.push(...request.assertions!.map((a) => a.title))
    else if (c.id !== "recording" && c.id !== "sources") list.push(c.title)
  }
  for (const action of recording?.actions ?? []) {
    const check = "id" in action && recording!.checkpoints.find((c) => c.id === action.id)
    const measured = check && "Check · " + check.title + (check.expected.startsWith(check.title) ? "" : " · " + check.expected)
    if (!measured) list.push(describeAction(action))
    else if (["overlap", "download", "watch_reload"].includes(action.op)) list.push(describeAction(action) + ". " + measured)
    else list.push(measured)
  }
  return [...list, ...probes.map((p) => p.title + " · " + condition(p.read))]
}
function kind({ request: r }: SavedCase) {
  if (r.recording?.checkpoints.some((c) => c.api)) return "Page and API comparison"
  if (r.recording) return r.probes ? "Journey with API checks" : "Journey"
  if (r.checks?.includes("smoke")) return "Page smoke test"
  if (r.checks || r.assertions) return r.probes ? "Page checks with API checks" : "Page checks"
  if (r.agentPlan || r.usePi) return "Agent test"
  return "API check"
}

type Pair = { from: string; to: string; source: Profile; target: Profile }
type Row = Deployment["tests"][number]
const usedSources = ({ probes = [], recording }: Request) => [
  ...new Set([
    ...probes.map((p) => p.read.source),
    ...(recording?.checkpoints ?? []).flatMap((c) => (c.api ? [c.api.source] : [])),
  ]),
]

// Everything that would need more than the definition itself. Report all of
// it at once, so one review is enough to decide.
function obstacles({ request: r, prepared }: SavedCase, row: Row, { from, to, source, target }: Pair): Obstacle[] {
  const found: Obstacle[] = []
  const add = (text: string, open?: Obstacle["open"]) => found.push({ text, open })
  const agent = row.status === "agent" || r.usePi || r.agentPlan
  if (row.status === "separate") add("It can submit something. Submitting tests are never reused.")
  if (agent) add("It needs a model. Save a recording of it first and reuse that.")
  if (row.status !== "ready" && row.status !== "separate" && !agent)
    add("It is not ready on " + from + ". " + (row.reason ?? "Review it there first."), { site: from, view: "tests" })
  if (r.account) add("It signs in. Accounts and sessions stay with " + from + ".")
  const actions = r.recording?.actions ?? []
  if (r.fixture || [...actions, ...(r.probes ?? []).map((p) => p.read), ...(r.recording?.checkpoints ?? []).map((c) => c.download ?? {})].some((v) => "from" in v && v.from))
    add("It uses saved test data. Data stays with " + from + ".")
  if (r.skills?.length || r.agentPlan?.skills?.length) add("It uses an environment skill. Skills stay with " + from + ".")
  if (r.scripts || Object.keys(prepared ?? {}).length) add("It uses scripts or prepared files, which are not copied.")
  const custom = r.checks?.filter((id) => !["smoke", "recording", "agent", ...genericIds].includes(id)) ?? []
  if (custom.length) add("It runs " + custom.join(", ") + ", defined only in the setup of " + from + ".")

  const compared = r.recording?.checkpoints.some((c) => c.api)
  if (r.recording && !compared) {
    for (const [name, profile] of [[from, source], [to, target]] as const)
      if (profile.agentWritePaths?.length)
        add("Journeys on " + name + " may send changes to " + profile.agentWritePaths.join(", ") + ". Only journeys that cannot change data are reused.",
          { site: name, view: "setup" })
  }
  for (const a of actions) {
    if (["click", "click_text", "download"].includes(a.op)) {
      const t = a as Target
      const name = a.op === "click_text" ? a.text : (t.name ?? t.label)
      if (!name) add("It clicks a control without a readable name, so the effect on " + to + " cannot be reviewed.")
      else if (riskyControl(name)) add("It clicks " + quote(name) + ", which can change something.")
    }
    const typed = [("text" in a && a.op !== "click_text" && a.text) || "", ...(a.op === "overlap" ? [a.first, a.second] : [])]
    if (typed.some((s) => privateValue(s)) || ((a.op === "fill" || a.op === "type") && privateField(a.label ?? a.name ?? "")))
      add("It holds a value that looks private.")
  }
  if (privateValue(r.goal)) add("Its description holds a value that looks private.")

  const names = usedSources(r)
  // Every browser test opens the start address, whatever it checks later.
  if (r.path === undefined && (row.widths.length || names.includes("entry"))) {
    const [a, b] = [start(source), start(target)]
    if (a.exact !== b.exact)
      add(a.shown === b.shown
        ? "The start addresses have the same path but a different query."
        : "It starts at " + a.shown + " on " + from + ". " + to + " starts at " + b.shown + ".")
  }
  for (const name of names.filter((n) => n !== "entry")) {
    const own = (p: Profile) => (Object.hasOwn(p.sources ?? {}, name) ? p.sources![name] : undefined)
    const [a, b] = [own(source), own(target)]
    // A broken source on the first site already shows up as not ready.
    if (!a) continue
    if (a.kind !== "http") {
      add("It reads the local " + a.kind + " source " + name + ". Only endpoints on the website itself are reused.")
      continue
    }
    const setup = { site: to, view: "setup" } as const
    if (!b) {
      const other = Object.entries(target.sources ?? {}).find(([, s]) => s.kind === "http" && s.path === a.path)
      add("The endpoint " + name + " (" + a.path + ") is not registered on " + to + "." +
        (other ? " The same path is registered there as " + other[0] + ". Names must match." : " Add it there first if it is safe to read."), setup)
    } else if (b.kind !== "http") add("On " + to + ", " + name + " is a local " + b.kind + " source, not an endpoint.", setup)
    else if (b.path !== a.path)
      add("The endpoint " + name + " is " + a.path + " on " + from + " but " + b.path + " on " + to + ".", setup)
    else if (b.format !== a.format)
      add("The endpoint " + name + " is read as " + (a.format ?? "any format") + " on " + from + " but as " + (b.format ?? "any format") + " on " + to + ".", setup)
  }
  return found.filter((o, i) => found.findIndex((other) => other.text === o.text) === i)
}

// List what is copied. A field added to the request format later is left out
// here, and the comparison of both plans below then refuses the test.
function copy({ request: r }: SavedCase, row: Row, to: string): Request {
  return {
    target: to,
    goal: r.goal,
    path: r.path,
    responseOnly: r.responseOnly,
    checks: r.checks,
    widths: r.widths,
    assertions: r.assertions,
    probes: r.probes,
    recording: r.recording,
    // Never turn on screenshots for a test that ran without them.
    screenshots: row.widths.length && !row.screenshots ? false : r.screenshots,
    environmentData: false,
    usePi: false,
  }
}
// What a plan does, apart from the site it belongs to.
const effect = (p: Plan) =>
  plain([
    p.goal, p.effect, p.widths, p.account, p.fixture, p.skills, p.coverageGaps, p.scripts, Object.keys(p.models),
    p.request.path, p.request.recording, p.request.assertions,
    p.checks.map((c) => [c.id, c.effect, c.scope, c.required, c.probes, c.sources?.map((s) => [s.name, s.kind, s.format]), c.adapters]),
  ])

function nameFor(test: string, { from, to }: Pair, used: (name: string) => boolean) {
  const swapped = ("-" + test + "-").replace("-" + from + "-", () => "-" + to + "-").slice(1, -1)
  const full = swapped === test ? to + "-" + test : swapped
  const base = full.length <= 48 ? full : full.slice(0, 41).replace(/-+$/, "") + "-" + digest(test).slice(0, 6)
  for (let n = 1; ; n++) {
    const tail = n > 1 ? "-" + n : ""
    const name = base.slice(0, 48 - tail.length).replace(/-+$/, "") + tail
    if (!used(name)) return { name, wanted: base }
  }
}

function differences({ from, to, source, target }: Pair, browser: boolean) {
  const list: string[] = []
  if (start(source).origin === start(target).origin)
    list.push("Both websites use " + start(source).origin + ". The new tests would not cover a second deployment.")
  if (!browser) return list
  if (source.ready !== target.ready)
    list.push(target.ready
      ? "Browser tests on " + to + " wait for its own ready selector, which differs from " + from + "."
      : to + " has no ready selector. Browser tests start once the page shows content.")
  if (source.locale !== target.locale || source.timezone !== target.timezone)
    list.push("Browser tests use " + target.locale + " and " + target.timezone + " on " + to + ", not " + source.locale + " and " + source.timezone + ". Dates and prices can look different.")
  const origins = (p: Profile) => new Set(p.resources.map((url) => new URL(url).origin))
  const missing = [...origins(source)].filter((o) => !origins(target).has(o) && o !== start(target).origin)
  if (missing.length) list.push(to + " does not allow the asset hosts " + missing.join(", ") + ". Pages that need them can look broken.")
  const lost = (source.readPaths ?? []).filter((path) => !target.readPaths?.includes(path))
  if (lost.length) list.push(to + " does not allow the read-only POST paths " + lost.join(", ") + ". Pages that need them can stay incomplete.")
  if (target.readPaths?.length)
    list.push("Pages on " + to + " may send POST requests to " + target.readPaths.join(", ") + ", which its setup marks as read-only.")
  const masks = source.masks.filter((s) => !target.masks.includes(s)).length
  if (masks && target.screenshots)
    list.push(to + " takes screenshots without " + masks + (masks === 1 ? " mask" : " masks") + " that " + from + " uses.")
  return list
}

async function draft(raw: unknown): Promise<Draft> {
  const { from, to, tests } = reuseInput.parse(raw)
  const cfg = config()
  const pair: Pair = { from, to, source: site(cfg, from), target: site(cfg, to) }
  // Local reads only. This is the readiness that a deployment check uses.
  const scope = await previewDeployment(from, tests)
  const inventory = caseInventory()
  const known = new Map(inventory.available.map((t) => [t.name, t]))
  const present = inventory.available.filter((t) => t.request.target === to)
  // Both a kept and a new name count once, even for two identical tests.
  const claimed = new Set<string>()
  const result: Draft = {
    preview: {
      format: "qa.reuse.preview/v1",
      from: { name: from, address: address(pair.source) },
      to: { name: to, address: address(pair.target) },
      tests: [],
      differences: [],
      unreadable: inventory.unavailable.length,
    },
    profiles: JSON.stringify([pair.source, pair.target]),
    destination: JSON.stringify(pair.target),
    sources: [],
    tests: [],
  }
  const rows = result.preview.tests
  for (const row of scope.tests) {
    const saved = known.get(row.name)
    if (!saved || saved.updated !== row.updated || signature(saved) !== row.identity)
      throw new InputError("A saved test changed during the review. Review it again.")
    result.sources.push(saved)
    const entry: ReuseRow = {
      test: row.name,
      state: "blocked",
      kind: kind(saved),
      goal: saved.request.goal,
      widths: row.widths,
      interacts: row.effect === "interact",
      screenshots: false,
      endpoints: [],
      steps: [],
      notes: [],
      obstacles: obstacles(saved, row, pair),
    }
    rows.push(entry)
    if (entry.obstacles.length) continue
    try {
      const before = await plan(saved.request, cfg)
      const after = await plan(copy(saved, row, to), cfg)
      if (after.effect === "commit" || !isDeepStrictEqual(effect(before), effect(after)))
        throw new InputError("The checks would not be the same on " + to + ".")
      const request = frozen(after)
      const same = present.filter(
        (t) => !claimed.has(t.name) && !t.requiresCommit && !Object.keys(t.prepared ?? {}).length &&
          isDeepStrictEqual(plain(t.request), plain(request)),
      )
      const current = same.find((t) => t.revision === after.revision)
      if (same.length && !current) {
        entry.obstacles.push({
          text: same[0]!.name + " already holds these checks on " + to + " but its setup changed since. Review that test instead.",
          open: { site: to, view: "tests" },
        })
        continue
      }
      const { name, wanted } = current
        ? { name: current.name, wanted: current.name }
        : nameFor(row.name, pair, (n) => claimed.has(n) || hasCase(n))
      claimed.add(name)
      if (!current) result.tests.push({ name, request, revision: after.revision })
      if (name !== wanted) entry.notes.push("The name " + wanted + " is already taken. That test stays unchanged.")
      const { host } = new URL(pair.source.url)
      const { goal, recording, assertions, probes } = request
      if (host !== new URL(pair.target.url).host && JSON.stringify([goal, recording, assertions, probes]).includes(host))
        entry.notes.push("Its text mentions " + host + ". Wording and expected values are copied unchanged.")
      if (recording?.anchors?.some(Boolean))
        entry.notes.push("It stops if a control is built differently on " + to + ".")
      if (request.path !== undefined) entry.notes.push("It opens " + request.path + " on " + to + ", not its start address.")
      const names = usedSources(request)
      for (const name of names)
        if (pair.target.sources?.[name]?.showValues && !pair.source.sources?.[name]?.showValues && !recording?.checkpoints.some((c) => c.api))
          entry.notes.push("Reports for " + to + " show the values from " + name + ". Those for " + from + " hide them.")
      Object.assign(entry, {
        state: current ? "saved" : "new",
        as: name,
        screenshots: after.screenshots,
        steps: steps(saved, after),
        endpoints: names.map((name) => {
          const source = pair.target.sources?.[name]
          const entry = request.path ?? start(pair.target).shown
          return { name, path: name === "entry" || source?.kind !== "http" ? entry : source.path }
        }),
      } satisfies Partial<ReuseRow>)
    } catch (error) {
      entry.obstacles.push({ text: explain(error) })
    }
  }
  const { preview } = result
  preview.differences = differences(pair, rows.some((r) => r.state !== "blocked" && r.widths.length))
  if (!tests || !rows.length || rows.some((r) => r.state === "blocked")) return result
  if (rows.every((r) => r.state === "saved")) preview.verify = suiteFor(preview)
  preview.stamp = digest([preview, result.profiles, result.sources.map((t) => [signature(t), t.updated]), result.tests])
  return result
}

const suiteFor = ({ from, to, tests }: ReusePreview): Verification =>
  ({
    format: "qa.verify/v1",
    title: "Same checks on " + from.name + " and " + to.name,
    deployments: [
      { environment: from.name, tests: tests.map((t) => t.test) },
      { environment: to.name, tests: tests.map((t) => t.as!) },
    ],
  }) as Verification

/** See what would be saved. Reads local files only and saves nothing. */
export async function previewReuse(input: unknown) {
  return (await draft(input)).preview
}

export type ReuseResult = {
  format: "qa.reuse/v1"
  from: string
  to: string
  tests: { test: string; as: string; saved: boolean }[]
  verify: Verification
}
/** Save every reviewed test, or none. */
export async function saveReuse(input: unknown, expect: string): Promise<ReuseResult> {
  const { preview, profiles, destination, sources, tests } = await draft(input)
  const { from, to } = preview
  const stale = () => new InputError("A website or a saved test changed since this review. Nothing was saved. Review it again.")
  const blocked = preview.tests.filter((t) => t.state === "blocked").map((t) => t.test)
  if (blocked.length)
    throw new InputError("Cannot reuse " + blocked.slice(0, 5).join(", ") + (blocked.length > 5 ? " and " + (blocked.length - 5) + " more" : "") + ". Nothing was saved. Review the selection again.")
  if (preview.stamp !== expect) throw stale()
  if (tests.length)
    commit(to.name, destination, {}, tests, () => {
      const { environments } = config()
      const unchanged = (t: SavedCase) => {
        if (!hasCase(t.name)) return false
        const now = loadCase(t.name)
        return now.updated === t.updated && signature(now) === signature(t)
      }
      if (
        JSON.stringify([environments[from.name], environments[to.name]]) !== profiles ||
        !sources.every(unchanged) ||
        tests.some((t) => hasCase(t.name))
      )
        throw stale()
    })
  return {
    format: "qa.reuse/v1",
    from: from.name,
    to: to.name,
    tests: preview.tests.map((t) => ({ test: t.test, as: t.as!, saved: t.state === "new" })),
    verify: suiteFor(preview),
  }
}

export async function reusePost(path: string, raw: unknown) {
  if (path === "/api/reuse/review") return previewReuse(raw)
  if (path === "/api/reuse/save") {
    const { input, expect } = z
      .strictObject({ input: z.unknown(), expect: z.string().regex(/^[0-9a-f]{64}$/) })
      .parse(raw)
    return saveReuse(input, expect)
  }
  throw new InputError("Unknown operation.")
}
