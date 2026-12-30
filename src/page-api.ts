import { setTimeout as delay } from "node:timers/promises"
import type { Locator } from "playwright-core"
import type { ListProof } from "./actions.ts"
import { documentList } from "./document-checks.ts"
import type { Source, SourceInfo } from "./evidence-spec.ts"
import { compareLabels } from "./list-comparison.ts"
import { InputError, type Check, type Finding, type Profile, type Recording } from "./model.ts"
import type { Observation } from "./observation.ts"
import {
  matchExpectation,
  matchLimits,
  readOnlySteps,
  type ApiMatch,
  type ApiProof,
} from "./page-api-spec.ts"
import type { Box } from "./regions.ts"
import { describeSources, readSource, sources, type Snapshot } from "./source-registry.ts"

// A list may load after the page opens. Give it this long to agree with the
// API, then require a steady list before calling a difference.
const settleMs = 5000
const steadyMs = 600

export function jsonEndpoint(profile: Profile, name: string) {
  const all = sources(profile)
  const source = Object.hasOwn(all, name) ? all[name] : undefined
  if (!source || name === "entry" || source.kind !== "http" || (source.format && source.format !== "json"))
    throw new InputError("Choose a registered JSON endpoint on this site.")
  return source
}

export function planApiMatches(
  recording: Recording,
  profile: Profile,
  options: { account?: string; skills?: boolean; builtin: boolean },
): SourceInfo[] | undefined {
  const checks = recording.checkpoints.filter((c) => c.api)
  const actions = recording.actions.filter((a) => a.op === "match_api")
  if (!checks.length && !actions.length) return
  if (options.builtin || !profile.url || options.account || options.skills)
    throw new InputError("Compare a page with its API as a guest on a saved website, without setup skills.")
  if (!readOnlySteps(recording.actions))
    throw new InputError("A page and API comparison can only open and read the page. Test edits separately.")
  if (checks.length > matchLimits.comparisons)
    throw new InputError("Compare up to " + matchLimits.comparisons + " lists in one test.")
  if (actions.length !== checks.length || checks.some((c) => !actions.some((a) => a.id === c.id)))
    throw new InputError("Each API comparison needs one page list.")
  if (actions.some((a) => !a.selector === !a.role || /:(?:text|has-text)\b/i.test(a.selector ?? "")))
    throw new InputError("Select the page list by a CSS selector or a role, independent of its text.")
  const names = new Set(checks.map((c) => c.api!.source))
  for (const name of names) jsonEndpoint(profile, name)
  return describeSources(profile).filter((s) => names.has(s.name))
}

// The endpoint belongs to the test. A changed binding needs a new review.
export const matchedSources = (checks: Pick<Check, "id" | "sources">[]) =>
  checks.flatMap((c) => (c.id === "recording" ? (c.sources ?? []).map((s) => s.name) : []))

type Read = { snapshot: Snapshot } | { problem: string }
type Facts = Pick<Finding, "status" | "actual" | "advice" | "listProof" | "apiProof">
type Page = { labels: string[]; boxes: Box[] }

// One instance per width. The endpoint is read before the page opens and
// again after the list is measured. A change in between is not a page defect.
export class ApiMatches {
  private readonly checks: Map<string, ApiMatch>
  private readonly first = new Map<string, Promise<Read>>()
  private readonly profile: Profile
  private readonly signal: AbortSignal
  constructor(profile: Profile, recording: Recording, signal: AbortSignal) {
    this.profile = profile
    this.signal = signal
    this.checks = new Map(recording.checkpoints.flatMap((c) => (c.api ? [[c.id, c.api] as const] : [])))
  }
  expected(id: string) {
    const check = this.checks.get(id)
    return check && matchExpectation(check, this.title(check.source))
  }
  private title(source: string) {
    return this.profile.sources?.[source]?.title ?? source
  }
  async prepare() {
    for (const { source } of this.checks.values())
      if (!this.first.has(source)) this.first.set(source, this.read(source))
    await Promise.all(this.first.values())
  }
  private async read(name: string): Promise<Read> {
    try {
      const source: Source = jsonEndpoint(this.profile, name)
      const snapshot = await readSource(this.profile, source, this.signal)
      if (snapshot.status !== 200) return { problem: "The API returned HTTP " + snapshot.status + "." }
      if (snapshot.format !== "json") return { problem: "The API did not return JSON." }
      snapshot.document()
      return { snapshot }
    } catch (e) {
      this.signal.throwIfAborted()
      return { problem: e instanceof InputError ? e.message : "The API could not be read." }
    }
  }
  async compare(
    id: string,
    view: Observation,
    field: Locator,
    clean: (s: string) => string,
  ): Promise<Facts & { boxes: Box[] }> {
    const check = this.checks.get(id)
    if (!check) throw new InputError("This API comparison was not in the original plan.")
    const { source } = check
    const proof: ApiProof = {
      ...check,
      title: clean(this.title(source)).slice(0, 100),
      outcome: "unavailable",
      hidden: true,
    }
    const unverified = (outcome: ApiProof["outcome"], actual: string, advice?: string) => ({
      status: "inconclusive" as const,
      actual: clean(actual),
      advice,
      apiProof: { ...proof, outcome },
      boxes: [] as Box[],
    })
    const before = (await this.first.get(source)) ?? { problem: "The API was not read before the page opened." }
    if ("problem" in before)
      return unverified("unavailable", before.problem + " The page list was not compared.")
    proof.before = facts(before.snapshot)
    let expected: string[]
    try {
      expected = apiLabels(before.snapshot, check)
    } catch (e) {
      return unverified("unavailable", unreadable(e), "Check the list and field pointers against the API.")
    }

    let page: Page | undefined
    let problem = ""
    let since = 0
    const deadline = Date.now() + settleMs
    while (true) {
      this.signal.throwIfAborted()
      const next = await view.comparisonLabels(field).catch((e: unknown) => {
        if (!(e instanceof InputError)) throw e
        problem = e.message
        return undefined
      })
      const now = Date.now()
      if (!next || !page || !same(next.labels, page.labels, check)) since = now
      page = next
      const steady = now - since >= steadyMs
      if (page && steady && compare(page.labels, expected, check).ok) break
      if (now >= deadline) {
        if (page && !steady)
          return unverified(
            "unsettled",
            "The page list was still changing after " + settleMs / 1000 + " seconds.",
          )
        break
      }
      await delay(200, undefined, { signal: this.signal })
    }
    if (!page) {
      const listed = " The API listed " + count(expected.length, "entry", "entries") + "."
      return unverified(
        "unreadable",
        (await field.count())
          ? problem + listed
          : "No visible entries matched the page selector." + listed,
        expected.length
          ? "Check whether the page shows this list at this width, then check the selector."
          : "Neither side had an entry to compare. Use a list with at least one entry.",
      )
    }

    const after = await this.read(source)
    if ("problem" in after)
      return unverified("unavailable", after.problem + " The comparison could not be confirmed.")
    proof.after = facts(after.snapshot)
    let latest: string[]
    try {
      latest = apiLabels(after.snapshot, check)
    } catch (e) {
      return unverified("unavailable", unreadable(e))
    }
    const result = compare(page.labels, latest, check)
    const unchanged = same(expected, latest, check)
    if (!result.ok && !unchanged)
      return unverified(
        "changed",
        "The API list changed while the page was open. The difference could not be attributed to the page.",
        check.order === "same"
          ? "Run the test again. If the API returns entries in no fixed order, compare them in any order."
          : "Run the test again when the data is stable.",
      )
    const actual =
      describe(page.labels, latest, result.listProof, check) +
      (unchanged ? "" : " The API list changed during the check. The page matched the latest version.")
    return {
      status: result.ok ? "pass" : "fail",
      actual: clean(actual),
      advice: result.ok
        ? undefined
        : "Both API reads agreed. Check for a cached response, a filter or a rendering error on the page.",
      listProof: result.listProof,
      apiProof: { ...proof, outcome: "compared" },
      boxes: await locateDifference(view, field, page, result.listProof),
    }
  }
}

const facts = (s: Snapshot) => ({
  snapshot: s.id,
  readAt: s.at,
  status: s.status!,
  ms: s.ms ?? 0,
  bytes: s.bytes ?? 0,
})
const count = (n: number, one: string, many: string) => n + " " + (n === 1 ? one : many)
const unreadable = (e: unknown) =>
  "The API list could not be compared. " + (e instanceof InputError ? e.message : "Check its structure.")

function apiLabels(snapshot: Snapshot, check: ApiMatch) {
  return documentList(snapshot.document(), check.path, check.itemPath, check.first).labels
}
const fold = (labels: string[], check: Pick<ApiMatch, "ignoreCase">) =>
  check.ignoreCase ? labels.map((s) => s.toLowerCase()) : labels
function compare(page: string[], api: string[], check: ApiMatch) {
  return compareLabels(fold(page, check), fold(api, check), check.order)
}
function same(a: string[], b: string[], check: ApiMatch) {
  if (!a.length || !b.length) return a.length === b.length
  return compare(a, b, check).ok
}

// Quote only labels that the public page displayed. A value found only in the
// API is reported by its position, even if the source allows showing values.
export function describe(page: string[], api: string[], proof: ListProof, check: ApiMatch) {
  const { initial, matched, firstMissing, firstUnexpected, firstMoved } = proof
  const total = count(initial, "page entry", "page entries")
  const shown = fold(page, check)
  const listed = fold(api, check)
  const quote = (label: string) => (label.length <= 120 ? ", " + JSON.stringify(label) + "," : "")
  if (firstMoved)
    return (
      "The page showed the same " +
      count(initial, "entry", "entries") +
      " in a different order. Page entry " +
      firstMoved +
      quote(page[firstMoved - 1]!) +
      " is the first out of place."
    )
  if (!firstMissing && !firstUnexpected)
    return (
      (initial === 1 ? "The page entry" : "All " + total) +
      " matched the API" +
      (check.order === "same" ? " in the same order." : ". Order was ignored.")
    )
  const parts = ["Matched " + matched + " of " + total + ". The API listed " + api.length + "."]
  const copies = new Set<string>()
  const repeated = (label: string, text: string) => {
    if (copies.has(label)) return
    copies.add(label)
    const n = (list: string[]) => {
      const total = list.filter((s) => s === label).length
      return total === 1 ? "once" : total === 2 ? "twice" : total + " times"
    }
    parts.push(
      (text.length <= 120 ? JSON.stringify(text) : "A long label") +
        " appeared " +
        n(shown) +
        " on the page and " +
        n(listed) +
        " in the API.",
    )
  }
  if (firstMissing) {
    const label = shown[firstMissing - 1]!
    const text = page[firstMissing - 1]!
    if (listed.includes(label)) repeated(label, text)
    else parts.push("Page entry " + firstMissing + quote(text) + " is not in the API list.")
  }
  if (firstUnexpected) {
    const label = listed[firstUnexpected - 1]!
    const at = shown.indexOf(label)
    if (at >= 0) repeated(label, page[at]!)
    else parts.push("API entry " + firstUnexpected + " is missing from the page. Its value is hidden.")
  }
  return parts.join(" ")
}

// Bring the differing entry into view for the screenshot. If the page lacks an
// entry there is nothing to mark, so outline the list around the gap.
async function locateDifference(view: Observation, field: Locator, page: Page, proof: ListProof) {
  const at = proof.firstMissing ?? proof.firstMoved
  if (!at && !proof.firstUnexpected) return []
  const index = Math.min(at ?? proof.firstUnexpected!, page.labels.length) - 1
  await field
    .nth(index)
    .scrollIntoViewIfNeeded({ timeout: 1000 })
    .catch(() => {})
  const current = await view.comparisonLabels(field).catch(() => undefined)
  if (!current || current.labels[index] !== page.labels[index]) return []
  if (at) return [current.boxes[index]!]
  const left = Math.min(...current.boxes.map((b) => b.x))
  const top = Math.min(...current.boxes.map((b) => b.y))
  return [
    {
      x: left,
      y: top,
      width: Math.max(...current.boxes.map((b) => b.x + b.width)) - left,
      height: Math.max(...current.boxes.map((b) => b.y + b.height)) - top,
    },
  ]
}
