import { randomUUID } from "node:crypto"
import type { Browser, Page } from "playwright-core"
import { z } from "zod"
import { previewDeployment } from "./batch.ts"
import { blockedLocation, httpSummary, launch, newTraffic, openPage, type Traffic } from "./browser.ts"
import { signature } from "./case-history.ts"
import { collections, storeTest } from "./collections.ts"
import { caseInventory, config, configPath, loadCase, saveConfig, withLocalEdit } from "./local.ts"
import { InputError, key, profileSchema, type Config, type Profile, type SavedCase } from "./model.ts"
import { plan, resolve } from "./plan.ts"
import { look, type Candidate, type Facts, type Kind, type Look } from "./readiness-page.ts"
import { active } from "./run.ts"
import { smokeCheck } from "./smoke.ts"
import { latestRecords } from "./verify/records.ts"
import { hash } from "./work/projects.ts"

// Repair one stale ready selector. Three deliberate steps, each bound to the
// one before it. Diagnose opens the site, test proves one replacement in fresh
// guest browsers, and apply saves exactly what that test measured.
const lifetime = 15 * 60_000
const maxWidths = 8

export type WidthResult = {
  width: number
  state: "ready" | "missing" | "hidden" | "invalid" | "failed"
  issue?: string
}
export type Suggestion = {
  selector: string
  kind: Kind
  what: string
  notes: string[]
  views: { width: number; box: Facts["box"] }[]
}
export type Overview = {
  name: string
  host: string
  selector?: string
  widths: number[]
  browserTests: number
  apiTests: number
}
export type Diagnosis = {
  id: string
  selector: string
  outcome: "healthy" | "repair" | "unavailable"
  issue?: string
  widths: WidthResult[]
  notes: string[]
  suggestions: Suggestion[]
  /** Markers that would only be safe at some of the widths. */
  partial: number
}
export type Impact = {
  name: string
  /** Only the revision differs, so the saved definition can stay current. */
  keep: boolean
  /** This guest check covers how the test opens the page. */
  covered: boolean
  note: string
}
export type Proof = {
  id: string
  before: string
  selector: string
  widths: number[]
  warnings: string[]
  tests: Impact[]
}
export type Applied = { selector: string; updated: string[]; ready: number; review: { name: string; reason: string }[] }

type Bound = { name: string; stamp: string; expires: number }
type Revised = { test: SavedCase; revision: string }
const diagnoses = new Map<string, Bound & { selector: string; widths: number[]; outcome: Diagnosis["outcome"] }>()
const proofs = new Map<string, Bound & { selector: string; revised: Map<string, Revised> }>()
let checking = false

function remember<T extends Bound>(store: Map<string, T>, value: T) {
  for (const [id, item] of store) if (item.expires < Date.now()) store.delete(id)
  if (store.size >= 20) store.delete(store.keys().next().value!)
  const id = randomUUID()
  store.set(id, value)
  return id
}
function recall<T extends Bound>(store: Map<string, T>, id: string, again: string) {
  const item = store.get(id)
  if (!item || item.expires < Date.now()) throw new InputError("This check expired. " + again)
  if (item.stamp !== stamp(item.name)) {
    store.delete(id)
    throw new InputError("The environment or its saved tests changed. " + again)
  }
  return item
}

function site(name: string, cfg: Config = config()): Profile {
  const profile = Object.hasOwn(cfg.environments, name) ? cfg.environments[name] : undefined
  if (!profile?.url || resolve(name, cfg).env.builtin) throw new InputError("Choose a configured website environment.")
  return profile
}
// Any setting or saved definition can change what the user is approving.
function stamp(name: string, cfg: Config = config()) {
  const tests = caseInventory()
    .available.filter((t) => t.request.target === name)
    .map((t) => [t.name, t.updated, signature(t)])
    .sort()
  return hash(JSON.stringify([site(name, cfg), tests]))
}

export async function overview(name: string): Promise<Overview> {
  const { ready, widths } = site(name)
  const { host, tests } = await previewDeployment(name)
  const browserTests = tests.filter((t) => !api(t)).length
  return { name, host, selector: ready, widths, browserTests, apiTests: tests.length - browserTests }
}
const api = (t: { widths: number[] }) => !t.widths.length

async function exclusive<T>(signal: AbortSignal | undefined, fn: (browser: Browser) => Promise<T>) {
  if (checking) throw new InputError("Another readiness check is in progress. Wait for it to finish.")
  checking = true
  const limit = AbortSignal.timeout(90_000)
  const stop = signal ? AbortSignal.any([signal, limit]) : limit
  let browser: Browser | undefined
  const close = () => void browser?.close().catch(() => {})
  try {
    browser = await launch()
    stop.addEventListener("abort", close, { once: true })
    stop.throwIfAborted()
    return await fn(browser)
  } catch (e) {
    if (signal?.aborted) throw new InputError("The readiness check was stopped.")
    if (limit.aborted) throw new InputError("The readiness check took longer than 90 seconds. Try again.")
    throw e
  } finally {
    stop.removeEventListener("abort", close)
    await browser?.close().catch(() => {})
    checking = false
  }
}

const unreachable = (e: unknown) => {
  if (e instanceof InputError) return e.message
  const text = e instanceof Error ? e.message : ""
  if (/ERR_BLOCKED_BY_CLIENT/.test(text)) return "The page redirects outside its configured site."
  if (/ERR_ABORTED|Download is starting/.test(text)) return "The address did not return a web page."
  if (/net::ERR_/.test(text)) return "The page could not be reached."
  if (/Timeout/.test(text)) return "The page did not load in time."
  return "The browser could not inspect the page."
}
const badSelector = (e: unknown) =>
  !(e instanceof InputError) && e instanceof Error && /selector|Unexpected token|Unknown engine/i.test(e.message)

// The first response body, without another request. Chrome already holds it.
async function servedHtml(page: Page) {
  const client = await page.context().newCDPSession(page)
  try {
    await client.send("Page.enable")
    const { frameTree } = await client.send("Page.getResourceTree")
    const { id: frameId, url } = frameTree.frame
    const { content, base64Encoded } = await client.send("Page.getResourceContent", { frameId, url })
    return base64Encoded || content.length > 2_000_000 ? undefined : content
  } catch {
    return undefined
  } finally {
    await client.detach().catch(() => {})
  }
}

type Visit = { width: number; ready: boolean; invalid?: true; issue?: string; seen?: Look; found: number; traffic: Traffic; moved?: string }
async function visit(browser: Browser, name: string, width: number, ready: string, inspect?: string): Promise<Visit> {
  const resolved = resolve(name)
  const { locale, timezone, url, masks } = resolved.profile
  const result: Visit = { width, ready: false, found: 0, traffic: newTraffic() }
  // The normal smoke entry applies the same guest, origin and write limits,
  // and the same readiness wait, as every saved test at this width.
  const open = (selector?: string) => {
    result.traffic = newTraffic()
    const r = { ...resolved, profile: { ...resolved.profile, ready: selector } }
    return openPage(browser, { locale, timezone }, r, smokeCheck, width, undefined, undefined, result.traffic)
  }
  let context: Awaited<ReturnType<typeof open>>["context"] | undefined
  try {
    let opened
    try {
      opened = await open(ready)
    } catch (e) {
      if (!badSelector(e)) throw e
      result.invalid = true
      if (inspect !== undefined) return result
      opened = await open()
    }
    const { page, traffic } = opened
    context = opened.context
    if (traffic.response && traffic.response >= 400) {
      result.issue = `The page returned HTTP ${traffic.response} to a guest.`
      return result
    }
    result.ready = !traffic.readyIssue && !result.invalid
    // A splash screen can match first. Judge the page after it settles.
    await page.waitForLoadState("load", { timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(800)
    if (new URL(page.url()).origin !== new URL(url).origin) throw new InputError("The page left its configured origin.")
    if (new URL(page.url()).pathname !== new URL(url).pathname) result.moved = blockedLocation(page.url(), url)
    if (!result.invalid) result.found = await page.locator(inspect ?? ready).count()
    result.seen = await page.evaluate(look, { masks, served: await servedHtml(page), selector: inspect })
    if (!result.seen.html) result.issue = "This address returns data, not a web page. API tests do not use a ready selector."
    else if (result.seen.password && result.moved) result.issue = "Guests are sent to a sign-in page."
    else if (result.seen.blank) result.issue = "The page is blank for a guest."
  } catch (e) {
    result.issue = unreachable(e)
  } finally {
    await context?.close().catch(() => {})
  }
  return result
}

function px(widths: number[]) {
  const list = widths.map(String)
  return (list.length > 1 ? list.slice(0, -1).join(", ") + " and " : "") + list.at(-1) + " px"
}
const plural = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s")

// A failed deployment also loses its marker. Report signs of that first, so a
// new selector is never mistaken for a fix.
function health(visits: Visit[]) {
  const notes: string[] = []
  const at = (match: (v: Visit) => boolean) => px(visits.filter(match).map((v) => v.width))
  const errors = visits.reduce((n, v) => Math.max(n, v.traffic.exceptions), 0)
  if (errors) notes.push(`The page reported ${plural(errors, "script error")} at ${at((v) => v.traffic.exceptions > 0)}.`)
  const failed = visits.find((v) => v.traffic.failures)
  if (failed) notes.push(httpSummary(failed.traffic) + ` at ${at((v) => v.traffic.failures > 0)}.`)
  const blocked = [...new Set(visits.flatMap((v) => v.traffic.blockedDetails))].filter((s) => /^\S+ \//.test(s))
  if (blocked.length) notes.push(`Site permissions blocked ${blocked.slice(0, 3).join(", ")}.`)
  const moved = visits.find((v) => v.moved)
  if (moved) notes.push("The starting address now leads to " + moved.moved + ".")
  return notes
}

const score = { test: 0, id: 10, name: 14, class: 30 }
const about = {
  test: "Test attribute. Text and style changes leave it alone.",
  id: "Element ID.",
  name: "Form or field name.",
  class: "Class name. A restyle can change it.",
}
function suggest(visits: Visit[], current: string) {
  const [first, ...others] = visits.map((v) => ({ width: v.width, all: v.seen!.candidates }))
  const old = new Set(current.toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !["data", "test", "testid"].includes(w)))
  const everywhere: { rank: number; element: number; weak: boolean; value: Suggestion }[] = []
  for (const c of first!.all) {
    const same = [c, ...others.map((o) => o.all.find((x) => x.selector === c.selector))]
    if (same.some((x) => !x)) continue
    const seen = same as Candidate[]
    const related = (c.selector.toLowerCase().match(/[a-z]{4,}/g) ?? []).some((w) => old.has(w))
    const early = seen.some((x) => x.early)
    const frame = seen.some((x) => x.frame)
    const below = visits.filter((_, i) => seen[i]!.below).map((v) => v.width)
    const notes = [about[c.kind]]
    if (related) notes.push("Its name resembles the current selector.")
    if (early) notes.push("Present before the app finishes loading.")
    if (frame) notes.push("Part of the page frame. It can stay visible when the main content fails.")
    if (below.length) notes.push("Below the first screen at " + px(below) + ".")
    everywhere.push({
      rank: score[c.kind] + (related ? -8 : 0) + (early ? 25 : 0) + (frame ? 22 : 0) + (below.length ? 5 : 0) +
        (c.what === "Page area" ? 2 : 0),
      element: c.element,
      weak: early || frame,
      value: { selector: c.selector, kind: c.kind, what: c.what, notes,
        views: visits.map((v, i) => ({ width: v.width, box: seen[i]!.box })) },
    })
  }
  const partial = new Set(visits.flatMap((v) => v.seen!.candidates.map((c) => c.selector))).size - everywhere.length
  everywhere.sort((a, b) => a.rank - b.rank || a.element - b.element)
  const used = new Set<number>()
  // Offer a weak marker only when nothing on the page is stronger.
  const strong = everywhere.filter((c) => !c.weak)
  const suggestions = (strong.length ? strong : everywhere).filter((c) => !used.has(c.element) && used.add(c.element)).slice(0, 5)
  return { suggestions: suggestions.map((c) => c.value), partial }
}

const name = z.strictObject({ name: key })
export async function diagnose(raw: unknown, signal?: AbortSignal): Promise<Diagnosis> {
  const { name: target } = name.parse(raw)
  const bound = { name: target, stamp: stamp(target), expires: Date.now() + lifetime }
  const profile = site(target)
  const selector = profile.ready
  if (!selector) throw new InputError("This environment has no ready selector to repair.")
  const { tests } = await previewDeployment(target)
  const used = tests.flatMap((t) => (t.status === "ready" || t.status === "agent" ? t.widths : []))
  const widths = [...new Set([...profile.widths, ...used])].slice(0, maxWidths).sort((a, b) => a - b)
  const visits = await exclusive(signal, (browser) =>
    Promise.all(widths.map((w) => visit(browser, target, w, selector))),
  )
  signal?.throwIfAborted()
  const issue = visits.find((v) => v.issue)?.issue
  const outcome = issue ? "unavailable" : visits.every((v) => v.ready) ? "healthy" : "repair"
  if (stamp(target) !== bound.stamp) throw new InputError("The environment changed during the check. Diagnose it again.")
  return {
    id: remember(diagnoses, { ...bound, selector, widths, outcome }),
    selector,
    outcome,
    issue,
    widths: visits.map((v) => ({
      width: v.width,
      state: v.issue ? "failed" : v.invalid ? "invalid" : v.ready ? "ready" : v.found ? "hidden" : "missing",
      issue: v.issue,
    })),
    notes: health(visits),
    ...(outcome === "repair" ? suggest(visits, selector) : { suggestions: [], partial: 0 }),
  }
}

const refusals = {
  page: "covers the whole page, so it cannot tell a loaded page from an empty one",
  hidden: "is hidden after the page settles",
  transient: "belongs to a loading, error, dialog or notice area",
  private: "is inside an area masked in this environment",
  mount: "is an empty container before the app loads",
}

// Rebuild every plan with and without the new selector. A test may keep its
// approval only when nothing except the revision differs.
async function impact(target: string, next: Config, measured: number[]) {
  const cfg = config()
  const { tests } = await previewDeployment(target)
  const revised = new Map<string, Revised>()
  const impacts: Impact[] = []
  for (const t of tests) {
    const review = (note: string) => impacts.push({ name: t.name, keep: false, covered: false, note })
    if (t.status === "separate") {
      review("Submits data. Review it before its next run.")
      continue
    }
    if (t.status !== "ready" && t.status !== "agent") {
      review(t.reason ?? "Already needs review.")
      continue
    }
    const test = loadCase(t.name)
    const rebuild = (c: Config) =>
      plan({ ...test.request, usePi: t.status === "agent" }, c, undefined, { prepared: test.prepared })
    const [before, after] = [await rebuild(cfg), await rebuild(next)]
    const definition = ({ revision, contextRevision, ...rest }: typeof before) => JSON.stringify(rest)
    if (before.revision !== test.revision || definition(before) !== definition(after)) {
      review("Its plan would change. Review it before its next run.")
      continue
    }
    revised.set(t.name, { test, revision: after.revision })
    const other = after.widths.filter((w) => !measured.includes(w))
    const gap = after.account
      ? "Signs in. This check did not see the signed-in page."
      : after.skills?.length
        ? "Uses a setup skill. This check did not run it."
        : other.length && after.request.path === undefined
          ? "Also runs at " + px(other) + ", which this check did not open."
          : undefined
    impacts.push({
      name: t.name,
      keep: true,
      covered: !gap,
      note: gap ?? (api(after)
        ? "API test. It does not wait for this selector."
        : after.request.path !== undefined
          ? "Opens " + after.request.path + ". It does not wait for this selector."
          : "Guest · " + px(after.widths)),
    })
  }
  return { impacts, revised }
}

const selectorSchema = z.string().trim().min(1, "Enter a CSS selector.").max(500).pipe(profileSchema.shape.ready.unwrap())
export async function testReplacement(raw: unknown, signal?: AbortSignal): Promise<Proof> {
  const input = z.strictObject({ id: z.uuidv4(), selector: selectorSchema }).parse(raw)
  const found = recall(diagnoses, input.id, "Diagnose the page again.")
  const { name: target, widths } = found
  const { selector } = input
  if (found.outcome !== "repair") throw new InputError("Only a selector that failed its diagnosis can be replaced.")
  if (selector === found.selector) throw new InputError("This is already the current selector.")
  if (!/[#.[]/.test(selector))
    throw new InputError("Use an ID, class or attribute. A plain tag also matches loading and error pages.")
  const visits = await exclusive(signal, (browser) =>
    Promise.all(widths.map((w) => visit(browser, target, w, selector, selector))),
  )
  signal?.throwIfAborted()
  if (visits.some((v) => v.invalid || v.seen?.invalid)) throw new InputError("Enter a valid CSS selector.")
  for (const v of visits) {
    const at = " at " + v.width + " px"
    if (v.issue) throw new InputError(v.issue)
    if (v.found > 1 || v.seen!.matches! > 1)
      throw new InputError("The selector matches " + v.found + " elements" + at + ". Choose one that matches a single element.")
    if (!v.ready) throw new InputError("The selector was " + (v.found ? "hidden" : "missing") + at + ".")
    // A match inside a shadow root is visible to the runner but not to this review.
    if (!v.found || !v.seen!.facts) throw new InputError("The selector did not stay on the page" + at + ".")
    if (v.seen!.facts.problem) throw new InputError("This element " + refusals[v.seen!.facts.problem] + at + ".")
  }
  const next = config()
  site(target, next).ready = selector
  const { impacts, revised } = await impact(target, next, widths)
  recall(diagnoses, input.id, "Diagnose the page again.")
  const warnings = health(visits)
  if (visits.some((v) => v.seen!.facts!.early))
    warnings.push("This element is in the first HTML, so it can appear before the app finishes loading.")
  if (visits.some((v) => v.seen!.facts!.frame))
    warnings.push("This element is part of the page frame. It can stay visible when the main content fails.")
  return {
    id: remember(proofs, { name: target, stamp: found.stamp, expires: Date.now() + lifetime, selector, revised }),
    before: found.selector,
    selector,
    widths,
    warnings,
    tests: impacts,
  }
}

// A queue reads the profile again before each test. Never change it midway.
function idle(target: string) {
  const queued =
    collections().some((g) => g.batch && !g.batch.ended && !g.batch.error) ||
    latestRecords().some(
      (r) => !r.ended && r.targets.some((t) => t.kind === "collection" || (t.kind === "environment" && t.id === target)),
    )
  if (queued || active()) throw new InputError("Tests are running. Wait for them to finish, then approve the change.")
}

export async function applyReplacement(raw: unknown): Promise<Applied> {
  const { id, tests } = z.strictObject({ id: z.uuidv4(), tests: z.array(key).max(1000) }).parse(raw)
  const proof = recall(proofs, id, "Test the replacement again.")
  const { name: target, selector, revised } = proof
  if (new Set(tests).size !== tests.length || tests.some((t) => !revised.has(t)))
    throw new InputError("Choose only the tests listed in this review.")
  const updated: string[] = []
  withLocalEdit(configPath, "environments", () => {
    idle(target)
    const cfg = config()
    if (stamp(target, cfg) !== proof.stamp)
      throw new InputError("The environment or its saved tests changed. Test the replacement again.")
    site(target, cfg).ready = selector
    saveConfig(cfg)
    proofs.delete(id)
    // Write the selector first. If a test cannot follow, it stays out of date
    // and held for review rather than running under a setup nobody approved.
    for (const t of tests) {
      const { test, revision } = revised.get(t)!
      try {
        storeTest([t, test.request, revision, test.prepared, test.requiresCommit], undefined, undefined, test.updated)
        updated.push(t)
      } catch {
        /* Listed for review below. */
      }
    }
  })
  const after = await previewDeployment(target)
  return {
    selector,
    updated,
    ready: after.tests.filter((t) => t.status === "ready").length,
    review: after.tests.flatMap((t) =>
      t.status === "ready" || (t.status === "agent" && updated.includes(t.name))
        ? []
        : [{ name: t.name, reason: t.reason ?? "Run this test separately." }],
    ),
  }
}

const base = "/api/readiness/"
export function readinessGet(path: string) {
  return overview(key.parse(path.slice(base.length)))
}
export async function readinessPost(path: string, raw: unknown, signal?: AbortSignal) {
  if (path === base + "diagnose") return diagnose(raw, signal)
  if (path === base + "test") return testReplacement(raw, signal)
  if (path === base + "apply") return applyReplacement(raw)
  throw new InputError("Unknown readiness operation.")
}
