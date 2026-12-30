import { setTimeout as delay } from "node:timers/promises"
import type { Page } from "playwright-core"
import { z } from "zod"
import { launch, openPage, settle } from "./browser.ts"
import { documentList } from "./document-checks.ts"
import { key } from "./keys.ts"
import { labelLimits } from "./list-comparison.ts"
import { config } from "./local.ts"
import { guard, visibleOne } from "./measure.ts"
import { InputError, widths, type Check } from "./model.ts"
import { Observation } from "./observation.ts"
import { jsonEndpoint } from "./page-api.ts"
import { matchLimits, openStep, type OpenStep } from "./page-api-spec.ts"
import { scrubber } from "./pi.ts"
import { isSample, resolve } from "./plan.ts"
import { clickPoint } from "./pointer.ts"
import { readSource } from "./source-registry.ts"

// A one-time helper for writing a test. It opens the page and reads one
// registered endpoint, pairs lists that look alike, then discards both. It
// returns selectors, pointers, counts and a few labels visible on the page.
const request = z.strictObject({
  target: key,
  source: key,
  widths,
  open: z.array(openStep).max(matchLimits.opens).default([]),
})
export type FinderRequest = z.input<typeof request>
export type ListMatch = {
  selector: string
  path: string
  itemPath: string
  page: number
  api: number
  matched: number
  /** Leading means that the page equals the start of a longer API list. */
  state: "equal" | "reordered" | "leading" | "partial"
  ignoreCase: boolean
  sample: string[]
  /** Selected widths where this selector finds no readable list. */
  missingAt: number[]
}

type Pointer = { path: string; itemPath: string; labels: string[]; total: number }
const fieldName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
const escape = (name: string) => name.replaceAll("~", "~0").replaceAll("/", "~1")

// Only follow ordinary field names. An object keyed by an email address or a
// token is data, not structure, and must not appear in a suggested pointer.
export function documentLists(document: unknown): Pointer[] {
  const found: Pointer[] = []
  const queue: { value: unknown; path: string; depth: number }[] = [{ value: document, path: "", depth: 0 }]
  let visited = 0
  while (queue.length && visited++ < 400 && found.length < 60) {
    const { value, path, depth } = queue.shift()!
    if (Array.isArray(value)) {
      const fields = [""]
      const walk = (item: unknown, base: string, level: number) => {
        if (!item || typeof item !== "object" || Array.isArray(item) || fields.length > 24) return
        for (const [name, child] of Object.entries(item).slice(0, 60)) {
          if (!fieldName.test(name)) continue
          if (typeof child === "string") fields.push(base + "/" + escape(name))
          else if (level < 2) walk(child, base + "/" + escape(name), level + 1)
        }
      }
      walk(value[0], "", 0)
      for (const itemPath of fields) {
        try {
          const { labels, total } = documentList(value, "", itemPath, labelLimits.entries)
          if (labels.length) found.push({ path, itemPath, labels, total })
        } catch {
          /* This field is not a complete text label. */
        }
      }
    } else if (value && typeof value === "object" && depth < 5)
      for (const [name, child] of Object.entries(value).slice(0, 60))
        if (fieldName.test(name)) queue.push({ value: child, path: path + "/" + escape(name), depth: depth + 1 })
  }
  return found
}

// Collect repeated labels on the page. No API value is passed to the browser.
async function pageLists(page: Page, masks: string[]) {
  return page.evaluate((masks) => {
    const stable = /^[A-Za-z][A-Za-z_-]{1,40}$/
    const skip = ["input", "textarea", "select", "[contenteditable]", "script", "style", ...masks].join(",")
    const only = (selector: string) => {
      try {
        return document.querySelectorAll(selector).length === 1
      } catch {
        return false
      }
    }
    const attribute = (el: Element) => {
      const name = ["data-testid", "data-test"].find((n) => stable.test(el.getAttribute(n) ?? ""))
      return name ? "[" + name + '="' + el.getAttribute(name) + '"]' : ""
    }
    const step = (el: Element) => {
      const tag = CSS.escape(el.localName)
      const twins = Array.from(el.parentElement?.children ?? []).filter((e) => e.localName === el.localName)
      return twins.length > 1 ? tag + ":nth-of-type(" + (twins.indexOf(el) + 1) + ")" : tag
    }
    const known = new Map<Element, string>()
    function address(el: Element): string {
      const saved = known.get(el)
      if (saved) return saved
      const tag = CSS.escape(el.localName)
      const names = [
        stable.test(el.id) ? "#" + el.id : "",
        attribute(el),
        ...Array.from(el.classList)
          .filter((c) => stable.test(c))
          .slice(0, 4)
          .map((c) => tag + "." + c),
        // A bare tag stops being unique as soon as the page gains another one.
        tag,
      ]
      const short = names.find((s) => s && only(s))
      const result =
        short ?? (el.parentElement ? address(el.parentElement) + " > " + step(el) : tag)
      known.set(el, result)
      return result
    }
    const groups = new Map<string, string[]>()
    const add = (selector: string, text: string) => {
      if (selector.length > 400) return
      const group = groups.get(selector)
      if (group) {
        if (group.length <= 500) group.push(text)
      } else if (groups.size < 4000) groups.set(selector, [text])
    }
    let seen = 0
    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      if (seen >= 3000) break
      if (
        !(el instanceof HTMLElement) ||
        !Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim()) ||
        el.closest(skip) ||
        el.querySelector(skip) ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue
      const text = el.innerText
      if (!text.trim() || text.length > 500) continue
      seen++
      let inner = ""
      let item: Element = el
      for (let level = 0; level < 7 && item.parentElement && item !== document.body; level++) {
        const parent: Element = item.parentElement
        if (Array.from(parent.children).filter((e) => e.localName === item.localName).length > 1)
          add(address(parent) + " > " + CSS.escape(item.localName) + inner, text)
        inner = " > " + step(item) + inner
        item = parent
      }
      const own = attribute(el)
      if (own) add(own, text)
      for (const name of Array.from(el.classList).slice(0, 6))
        if (stable.test(name)) add(CSS.escape(el.localName) + "." + name, text)
    }
    return Array.from(groups, ([selector, labels]) => ({ selector, labels }))
      .filter((g) => g.labels.length > 1 && g.labels.length <= 500)
      .slice(0, 400)
  }, masks)
}

const tidy = (s: string) => s.replace(/\s+/gu, " ").trim().normalize("NFC")
function overlap(page: string[], api: string[]) {
  const left = new Map<string, number>()
  for (const label of api) left.set(label, (left.get(label) ?? 0) + 1)
  let matched = 0
  for (const label of page) {
    const n = left.get(label) ?? 0
    if (!n) continue
    matched++
    left.set(label, n - 1)
  }
  return matched
}

type Candidate = Omit<ListMatch, "missingAt" | "sample"> & { labels: string[]; rank: number }
export function pairLists(page: { selector: string; labels: string[] }[], api: Pointer[]) {
  const fold = (labels: string[]) => labels.map((s) => s.toLowerCase())
  const right = api.map((a) => ({ ...a, folded: fold(a.labels) }))
  const pairs: Candidate[] = []
  for (const { selector, labels: raw } of page) {
    const labels = raw.map(tidy)
    const folded = fold(labels)
    for (const a of right) {
      const exact = overlap(labels, a.labels)
      const loose = overlap(folded, a.folded)
      const ignoreCase = loose > exact
      const matched = ignoreCase ? loose : exact
      // Show a likely pair even while the page has a defect. Two shared words
      // in unrelated lists are not enough.
      if (matched < 2 || matched / labels.length < 0.5) continue
      const [left, listed] = ignoreCase ? [folded, a.folded] : [labels, a.labels]
      const leading = left.length < a.total && left.every((s, i) => s === listed[i])
      const complete = left.length === a.total && matched === left.length
      pairs.push({
        selector,
        path: a.path,
        itemPath: a.itemPath,
        labels,
        page: labels.length,
        api: a.total,
        matched,
        state: leading
          ? "leading"
          : !complete
            ? "partial"
            : left.every((s, i) => s === listed[i])
              ? "equal"
              : "reordered",
        ignoreCase,
        rank: matched / Math.max(labels.length, Math.min(a.total, labelLimits.entries)),
      })
    }
  }
  pairs.sort(
    (a, b) =>
      b.rank - a.rank ||
      b.matched - a.matched ||
      Number(a.ignoreCase) - Number(b.ignoreCase) ||
      a.selector.length - b.selector.length,
  )
  // Several selectors often describe the same visible labels. Keep the shortest.
  const seen = new Set<string>()
  return pairs.filter((p) => {
    const id = JSON.stringify([p.path, p.itemPath, p.labels])
    return !seen.has(id) && seen.add(id)
  })
}

const check: Check = { id: "find-lists", title: "Find lists", effect: "inspect", required: [], instructions: [] }
let busy = false
export async function findLists(raw: unknown, signal: AbortSignal): Promise<{ matches: ListMatch[] }> {
  const input = request.parse(raw)
  if (isSample(input.target)) throw new InputError("Choose a saved website environment.")
  const res = resolve(input.target, config())
  const source = jsonEndpoint(res.profile, input.source)
  if (busy) throw new InputError("Another search is still running. Try again in a moment.")
  busy = true
  let browser: Awaited<ReturnType<typeof launch>> | undefined
  const stop = () => void browser?.close().catch(() => {})
  signal.addEventListener("abort", stop, { once: true })
  try {
    const snapshot = await readSource(res.profile, source, signal)
    if (snapshot.status !== 200) throw new InputError("The API returned HTTP " + snapshot.status + ".")
    if (snapshot.format !== "json") throw new InputError("The API did not return JSON.")
    const lists = documentLists(snapshot.document())
    if (!lists.length) throw new InputError("The API response has no list of text values to compare.")
    browser = await launch()
    signal.throwIfAborted()
    const clean = scrubber({})
    let matches: ListMatch[] = []
    // Look at the widest screen first. Narrow layouts tend to hide columns.
    for (const [index, width] of [...input.widths].sort((a, b) => b - a).entries()) {
      signal.throwIfAborted()
      const { page, context } = await openPage(browser, { ...res.env }, res, check, width)
      try {
        const view = new Observation(page, res, clean)
        await openList(page, view, input.open)
        if (index === 0) matches = await search(page, view, res.profile.masks, lists, signal)
        else
          for (const m of matches)
            if (!(await listAt(view, m.selector))) m.missingAt.push(width)
      } finally {
        await context.close().catch(() => {})
      }
      if (!matches.length) break
    }
    return { matches }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof InputError) throw e
    throw new InputError("The page could not be inspected. Check that the site is available.")
  } finally {
    busy = false
    signal.removeEventListener("abort", stop)
    await browser?.close().catch(() => {})
  }
}

async function openList(page: Page, view: Observation, steps: OpenStep[]) {
  for (const step of steps) {
    const el = await visibleOne(view.locate(step), 6000).catch((e: unknown) => {
      throw new InputError(
        "Could not open the " + step.role + " “" + step.name + "”. " + (e instanceof InputError ? e.message : ""),
      )
    })
    await guard(el)
    await el.click({ timeout: 3600, position: await clickPoint(el, 3600) })
    view.assertScope()
    await settle(page)
  }
}
const listAt = async (view: Observation, selector: string) => {
  // A list on another width may still be loading.
  for (let i = 0; i < 8; i++) {
    const list = await view.comparisonLabels(view.locate({ selector })).catch(() => undefined)
    if (list) return list
    await delay(250)
  }
}

async function search(
  page: Page,
  view: Observation,
  masks: string[],
  lists: Pointer[],
  signal: AbortSignal,
) {
  const deadline = Date.now() + 4000
  let best = ""
  let since = Date.now()
  while (true) {
    signal.throwIfAborted()
    view.assertScope()
    const pairs = pairLists(await pageLists(page, masks), lists)
    // A page with a defect never reaches a full match. Stop once the best pair is steady.
    const current = JSON.stringify(pairs[0] ?? "")
    if (current !== best) since = Date.now()
    best = current
    const steady = pairs.length > 0 && Date.now() - since >= 1000
    const done = pairs[0]?.rank === 1 || steady || Date.now() >= deadline
    if (done) {
      const matches: ListMatch[] = []
      for (const { labels, rank, ...pair } of pairs.slice(0, 12)) {
        // Suggest only what the runner itself can measure on this page.
        const list = await view.comparisonLabels(view.locate({ selector: pair.selector })).catch(() => undefined)
        if (!list || list.labels.join("\n") !== labels.join("\n")) continue
        const sample = labels.slice(0, 3).map((s) => (s.length > 60 ? s.slice(0, 59) + "…" : s))
        matches.push({ ...pair, sample, missingAt: [] })
        if (matches.length === 5) break
      }
      return matches
    }
    await delay(300, undefined, { signal })
  }
}
