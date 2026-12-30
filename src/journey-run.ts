import { z } from "zod"
import { launch, newTraffic, openPage, settle } from "./browser.ts"
import type { Kit } from "./checks.ts"
import {
  checkable,
  clickable,
  compile,
  focusable,
  fromRequest,
  isCheck,
  journeyRequest,
  keys,
  kinds,
  problems,
  stepLimit,
  stepProblem,
  states,
  statesFor,
  type Journey,
  type Kind,
  type Step,
} from "./journey.ts"
import { config, loadCase } from "./local.ts"
import { measure } from "./measure.ts"
import { InputError, key, widths, type Plan } from "./model.ts"
import { plan, resolve } from "./plan.ts"
import { Prices } from "./prices.ts"
import { screenshotMasks } from "./regions.ts"
import { Scratch } from "./scratch.ts"
import { BrowserSession } from "./session.ts"

const line = z.string().max(1000).trim()
const match = z.number().int().min(1).max(50).optional()
const stepSchema = z.union([
  z.strictObject({ do: z.literal("click"), kind: z.enum(clickable), name: line, match }),
  z.strictObject({ do: z.literal("hover"), kind: z.enum(clickable), name: line, match }),
  z.strictObject({ do: z.literal("focus"), kind: z.enum(focusable), name: line, match }),
  // Spaces can matter in a typed value. Keep it exactly as entered.
  z.strictObject({ do: z.enum(["fill", "value"]), name: line, text: z.string().max(1000), match }),
  z.strictObject({ do: z.enum(["choose", "selected"]), name: line, text: line, match }),
  z.strictObject({ do: z.literal("press"), key: z.enum(keys), times: z.number().int().min(1).max(20) }),
  z.strictObject({ do: z.enum(["reload", "back", "fits", "axe"]) }),
  z.strictObject({ do: z.enum(["see", "miss"]), text: line }),
  z
    .strictObject({
      do: z.literal("item"),
      kind: z.enum(checkable),
      name: line,
      state: z.enum(Object.keys(states) as [keyof typeof states]),
      match,
    })
    .refine((s) => statesFor(s.kind).includes(s.state), "That state doesn't apply to this kind of control."),
])
const journeySchema = z.strictObject({
  site: key,
  goal: line,
  widths: widths.max(3),
  account: key.optional(),
  screenshots: z.boolean(),
  steps: z.array(stepSchema).max(stepLimit),
})

function website(name: string) {
  const { env } = resolve(name, config())
  if (env.builtin || env.localOnly) throw new InputError("Choose a saved website for this journey.")
  return env
}
/** The same scope applies to a preview, a saved test and reading the page. */
async function scoped(journey: Journey, signal?: AbortSignal) {
  website(journey.site)
  const p = await plan(journeyRequest(journey), config(), signal)
  if (p.effect !== "interact" || p.checks.length !== 1 || Object.keys(p.models).length)
    throw new InputError("This journey can't run with the current site setup. Check Test setup.")
  return p
}

export type Edit = { name: string; updated: string }
export async function planJourney(raw: unknown, signal?: AbortSignal) {
  const input = z
    .strictObject({
      journey: journeySchema,
      edit: z.strictObject({ name: key, updated: z.iso.datetime() }).optional(),
    })
    .parse(raw)
  const journey: Journey = input.journey
  const [problem] = problems(journey)
  if (problem) throw new InputError((problem.step === undefined ? "" : "Step " + (problem.step + 1) + " · ") + problem.text)
  if (input.edit) {
    const saved = loadCase(input.edit.name)
    if (saved.updated !== input.edit.updated)
      throw new InputError("The saved test changed since you opened it. Reopen it to edit the latest version.")
    if (saved.request.target !== journey.site || !fromRequest(saved.request))
      throw new InputError("This saved test can't be edited as a journey.")
  }
  return { plan: await scoped(journey, signal), edit: input.edit }
}

export type PageItem = { kind: Kind | "dropdown"; name: string; match?: number; options?: string[]; state?: string }
export type StepResult = {
  status: "done" | "pass" | "fail" | "review" | "inconclusive" | "stopped"
  note?: string
  /** The check already held before the actions it is meant to verify. */
  already?: true
}
export type PageReading = {
  width: number
  path: string
  steps: StepResult[]
  items: PageItem[]
  text: string[]
  unnamed: number
  more: boolean
  blocked: string[]
  image?: string
}

const tags: Record<string, PageItem["kind"]> = {
  button: "button", summary: "button", a: "link", select: "dropdown", textarea: "field", dialog: "dialog",
  h1: "heading", h2: "heading", h3: "heading",
}
function kindOf(el: { tag: string; role?: string; type?: string }): PageItem["kind"] | undefined {
  if (el.role) {
    if (["textbox", "searchbox", "combobox", "spinbutton"].includes(el.role) && el.tag !== "select") return "field"
    if (el.tag !== "select") return Object.hasOwn(kinds, el.role) ? (el.role as Kind) : undefined
  }
  if (el.tag !== "input") return tags[el.tag]
  if (el.type === "checkbox" || el.type === "radio") return el.type
  if (["button", "submit", "reset", "image"].includes(el.type ?? "")) return "button"
  return ["password", "file", "range", "color"].includes(el.type ?? "") ? undefined : "field"
}
// Offer a control only if the name found on the page selects it. A guessed
// name would turn into a journey that stops on its first run.
async function listItems(view: BrowserSession["view"]) {
  const items: PageItem[] = []
  const text: string[] = []
  const seen = new Map<string, number>()
  let unnamed = 0
  let more = false
  for (let offset = 0; ; offset += 70) {
    const page = await view.snapshot(offset)
    for (const el of page.controls) {
      const kind = kindOf(el)
      if (!kind) {
        if (el.name && el.name.length < 140 && !text.includes(el.name)) text.push(el.name)
        continue
      }
      if (!el.name) {
        if (kind !== "dialog" && kind !== "heading") unnamed++
        continue
      }
      const id = kind + " " + el.name
      const index = seen.get(id) ?? 0
      seen.set(id, index + 1)
      const target =
        kind === "field" || kind === "dropdown"
          ? { label: el.name }
          : { role: kind as Exclude<Kind, "field" | "text">, name: el.name }
      const total = await view.locate(target).count()
      if (total < 1 || index >= 50) continue
      const exact = total > 1 ? { ...target, nth: index } : target
      if ((await view.locate(exact).and(view.locate({ ref: el.ref })).count()) !== 1) continue
      items.push({
        kind,
        name: el.name,
        match: total > 1 ? index + 1 : undefined,
        options: el.options?.filter(Boolean),
        state: el.disabled ? "disabled" : undefined,
      })
    }
    more = page.more
    if (!page.more || offset >= 140) break
  }
  return { items, text: text.slice(0, 40), unnamed, more }
}
function plain(e: unknown) {
  const text = e instanceof InputError ? e.message : "The control was unavailable or the action timed out."
  if (/multiple visible matches/i.test(text))
    return "Several matches on the page. Choose which one under More options."
  if (/did not appear|not visible/i.test(text))
    return "Nothing with this name is visible. Check the spelling, the type and the screen size."
  if (/sensitive action/i.test(text)) return "This control may pay, send or delete something. Journeys stop before it."
  return text.replace(/ (?:No result was recorded|Use a ref.*|Supply a specific ref|Inspect the live.*)\.?$/, "")
}

let reading = false
/** Run the draft in a temporary guest or account session and list what the page offers next. */
export async function readPage(raw: unknown, abort: AbortSignal): Promise<PageReading> {
  const { journey, width } = z
    .strictObject({
      journey: journeySchema.extend({ goal: z.string().max(1000) }),
      width: z.number().int().min(280).max(2560),
    })
    .parse(raw)
  const steps: Step[] = journey.steps
  for (const [i, step] of steps.entries()) {
    const problem = stepProblem(step)
    if (problem) throw new InputError("Step " + (i + 1) + " · " + problem.text)
  }
  // Planning applies the permissions, account and origin of a real run. A
  // draft may have no check yet, so close it with one that is never executed.
  const p = await scoped({
    ...journey,
    goal: "Read the page",
    widths: [width],
    steps: [...steps, { do: "fits" }],
  })
  if (reading) throw new InputError("Another page is being read. Try again in a moment.")
  reading = true
  const signal = AbortSignal.any([abort, AbortSignal.timeout(120_000)])
  let browser: Awaited<ReturnType<typeof launch>> | undefined
  const stop = () => void browser?.close().catch(() => {})
  signal.addEventListener("abort", stop, { once: true })
  try {
    signal.throwIfAborted()
    browser = await launch()
    signal.throwIfAborted()
    return await visit(browser, p, steps, width, signal)
  } catch (e) {
    abort.throwIfAborted()
    if (signal.aborted) throw new InputError("The page took too long to read. Try fewer steps.")
    if (e instanceof InputError) throw e
    throw new InputError("Could not open the site. Check its address in Environment setup and that it is running.")
  } finally {
    signal.removeEventListener("abort", stop)
    await browser?.close().catch(() => {})
    reading = false
  }
}
async function visit(
  browser: Awaited<ReturnType<typeof launch>>,
  p: Plan,
  steps: Step[],
  width: number,
  signal: AbortSignal,
): Promise<PageReading> {
  const res = resolve(p.target)
  const traffic = newTraffic()
  const { page } = await openPage(browser, p, res, p.checks[0]!, width, undefined, undefined, traffic)
  const kit: Kit = {
    page,
    width,
    fixture: {},
    screenshots: false,
    step() {},
    record() {},
    capture: async () => undefined,
    audit: async () => {},
    settle: () => settle(page),
  }
  const clean = (s: string) => s
  const session = new BrowserSession({
    kit, res, plan: p, traffic, signal, clean, id: "", scratch: new Scratch(clean), onAction() {},
  })
  const { actions, owners } = compile(steps)
  const results: StepResult[] = []
  const holds = new Set<number>()
  for (const [i, action] of actions.entries()) {
    const index = owners[i]!
    // Before a group of actions, measure the checks that follow it. A check
    // that already holds cannot show that those actions had an effect.
    if (!isCheck(steps[index]!) && owners[i - 1] !== index && (index === 0 || isCheck(steps[index - 1]!))) {
      let next = index
      while (steps[next] && !isCheck(steps[next]!)) next++
      for (; steps[next] && isCheck(steps[next]!); next++) {
        const check = actions[owners.indexOf(next)]!
        if (check.op !== "checkpoint") continue
        const early = await measure(check, session.view, {}, clean, new Prices()).catch(() => undefined)
        if (early?.status === "pass") holds.add(next)
      }
    }
    try {
      const outcome = await session.dispatch(action)
      const finding = isCheck(steps[index]!) ? (outcome as { status: StepResult["status"]; actual: string }) : undefined
      results[index] = finding
        ? { status: finding.status, note: finding.status === "pass" ? undefined : finding.actual.replace(/^the page · /, "") }
        : { status: "done" }
      if (finding?.status === "pass" && holds.has(index)) results[index]!.already = true
    } catch (e) {
      signal.throwIfAborted()
      results[index] = { status: "stopped", note: plain(e) }
      break
    }
  }
  // A blocked navigation can leave an unreadable page. Still explain the step.
  const listed = await listItems(session.view).catch((e: unknown) => {
    if (results.at(-1)?.status !== "stopped") throw e
    return { items: [], text: [], unnamed: 0, more: false }
  })
  const image = p.screenshots
    ? await page
        .screenshot({
          type: "jpeg",
          quality: 72,
          animations: "disabled",
          timeout: 5000,
          mask: screenshotMasks(res.profile, p).map((s) => page.locator(s)),
          maskColor: "#64748b",
        })
        .catch(() => undefined)
    : undefined
  return {
    width,
    path: new URL(page.url()).pathname.slice(0, 200),
    steps: results,
    ...listed,
    blocked: traffic.blockedDetails,
    image: image && "data:image/jpeg;base64," + image.toString("base64"),
  }
}
