import {
  clickable,
  compile,
  explainStop,
  focusable,
  fromRequest,
  isCheck,
  kinds,
  stepProblem,
  type Journey,
  type Step,
} from "./journey.ts"
import type { PageItem, PageReading, StepResult } from "./journey-run.ts"
import type { Run } from "./model.ts"

// Connect a measured run to the steps that can be edited. Shared with the web
// builder. Nothing here changes a step. A person chooses every correction.
export type Issue = {
  /** Zero-based. Missing when the run ended before or outside the steps. */
  step?: number
  status: Exclude<StepResult["status"], "done" | "pass">
  note: string
  widths: number[]
  /** Screenshots by width. */
  images: { width: number; file: string }[]
}
export type Cause = { journey: Journey; issues: Issue[]; blocked: string[] }

const order = ["stopped", "fail", "review", "inconclusive"] as const
/** What kept a run from passing, by editable step. Quality findings are separate from the journey. */
export function causeOf(run: Run): Cause | undefined {
  const journey = run.ended ? fromRequest(run.plan.request) : undefined
  if (!journey) return
  const { actions, owners } = compile(journey.steps)
  const issues: Issue[] = []
  for (const row of run.rows) {
    if (row.check !== "recording" || row.quality || row.status === "pass" || row.id === "restricted") continue
    let step: number | undefined
    let note = row.actual.replace(/^the page · /, "")
    let status: Issue["status"] = row.status
    if (row.id === "unreached") {
      // The report counts recorded actions. One step can press a key many times.
      const [, at, total] = /^Recording stopped at step (\d+) of (\d+) · /.exec(note) ?? []
      if (at && Number(total) === actions.length) {
        step = owners[Number(at) - 1]
        status = "stopped"
        if (note.startsWith(row.title + ". ")) note = note.slice(row.title.length + 2)
      }
      note = explainStop(note)
    } else {
      step = owners[actions.findIndex((a) => "id" in a && a.id === row.id)]
      if (step === undefined) continue
    }
    const known = issues.find((i) => i.step === step && i.status === status && i.note === note)
    const issue = known ?? { step, status, note, widths: [], images: [] }
    if (!known) issues.push(issue)
    if (row.width === undefined) continue
    issue.widths.push(row.width)
    if (row.evidence) issue.images.push({ width: row.width, file: row.evidence })
  }
  issues.sort((a, b) => (a.step ?? -1) - (b.step ?? -1) || order.indexOf(a.status) - order.indexOf(b.status))
  return { journey, issues, blocked: [...new Set(run.rows.flatMap((row) => row.blockedDetails ?? []))] }
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
/** From 0 to 1. Only ranks what a person may choose from. */
export function similarity(a: string, b: string) {
  const [left, right] = [words(a), words(b)]
  if (!left || !right) return 0
  if (left === right) return 1
  const pairs = (s: string) => Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2))
  const rest = pairs(right)
  const size = left.length + right.length - 2
  let shared = 0
  for (const pair of pairs(left)) {
    const at = rest.indexOf(pair)
    if (at < 0) continue
    rest.splice(at, 1)
    shared++
  }
  const inside = (" " + left + " ").includes(" " + right + " ") || (" " + right + " ").includes(" " + left + " ")
  return Math.max(size ? (2 * shared) / size : 0, inside ? 0.6 : 0)
}
const same = (a: Step, b: Step) => JSON.stringify(a) === JSON.stringify(b)
const label = (step: Step) => ("name" in step ? step.name : "text" in step ? step.text : "")

/** Where each earlier step is now. -1 when it was removed. */
export function align(before: Step[], after: Step[]): number[] {
  const cost = (a: Step, b: Step) =>
    same(a, b)
      ? 0
      : isCheck(a) !== isCheck(b)
        ? Infinity
        : 1 + (a.do === b.do ? 0 : 0.3) + 0.6 * (1 - similarity(label(a), label(b)))
  // Compare the ends of both lists. Removing or adding one step costs 1.
  const table = Array.from({ length: before.length + 1 }, (_, i) =>
    Array.from({ length: after.length + 1 }, (_, j) => (i === before.length ? after.length - j : before.length - i)),
  )
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      table[i]![j] = Math.min(
        table[i + 1]![j + 1]! + cost(before[i]!, after[j]!),
        table[i + 1]![j]! + 1,
        table[i]![j + 1]! + 1,
      )
  const places: number[] = []
  let j = 0
  for (const [i, step] of before.entries()) {
    while (j < after.length && table[i]![j] === table[i]![j + 1]! + 1) j++
    const kept = j < after.length && table[i]![j] === table[i + 1]![j + 1]! + cost(step, after[j]!)
    places.push(kept ? j++ : -1)
  }
  return places
}

export type Changes = {
  /** By current step. The earlier step, or null when the step is new. */
  was: Map<number, Step | null>
  removed: Step[]
  widths: number[]
  goal?: string
  /** An existing check was changed, removed or moved, or runs at fewer sizes. */
  expectation: boolean
  any: boolean
}
export function changesFrom(before: Journey, after: Journey): Changes {
  const places = align(before.steps, after.steps)
  const was = new Map<number, Step | null>(after.steps.map((_, i) => [i, null]))
  const removed: Step[] = []
  let expectation = false
  for (const [i, step] of before.steps.entries()) {
    const at = places[i]!
    if (at < 0) removed.push(step)
    else if (same(step, after.steps[at]!)) {
      was.delete(at)
      continue
    } else was.set(at, step)
    if (isCheck(step)) expectation = true
  }
  const widths = before.widths.filter((w) => !after.widths.includes(w))
  const goal = before.goal === after.goal ? undefined : before.goal
  return {
    was, removed, widths, goal,
    expectation: expectation || widths.length > 0,
    any: was.size > 0 || removed.length > 0 || widths.length > 0 || goal !== undefined ||
      after.widths.length !== before.widths.length || after.account !== before.account,
  }
}

const match = (item: PageItem) => (item.match ? { match: item.match } : {})
/**
 * Controls on the page that an action which stopped may have meant. Checks are
 * left out on purpose. What the page shows now is not proof of what it should show.
 */
export function replacements(step: Step, items: PageItem[]): Step[] {
  if (isCheck(step) || !("name" in step)) return []
  const found: { step: Step; score: number }[] = []
  const offer = (next: Step, score: number) => {
    if (score >= 0.5 && !same(next, step) && !stepProblem(next) && !found.some((f) => same(f.step, next)))
      found.push({ step: next, score })
  }
  for (const item of items) {
    if (item.state === "disabled") continue
    const score = similarity(step.name, item.name)
    if (step.do === "fill") {
      if (item.kind === "field") offer({ do: "fill", name: item.name, text: step.text, ...match(item) }, score)
    } else if (step.do === "choose") {
      if (item.kind !== "dropdown") continue
      if (item.options?.includes(step.text)) offer({ do: "choose", name: item.name, text: step.text, ...match(item) }, score)
      else if (item.name === step.name && (!step.match || step.match === item.match))
        for (const text of item.options ?? []) offer({ ...step, text }, similarity(step.text, text))
    } else if ((step.do === "click" || step.do === "hover" || step.do === "focus") && item.kind !== "dropdown") {
      const allowed: readonly string[] = step.do === "focus" ? focusable : clickable
      if (allowed.includes(item.kind))
        offer({ do: step.do, kind: item.kind, name: item.name, ...match(item) }, score + (item.kind === step.kind ? 0.1 : 0))
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, 3).map((f) => f.step)
}

/** The closest wording on the page, to explain a check. Never a suggestion to accept it. */
export function closest(step: Step, reading: Pick<PageReading, "items" | "text">): string | undefined {
  if (step.do === "miss" || step.do === "fits" || step.do === "axe" || !isCheck(step)) return
  if (step.do === "item" && step.state === "hidden") return
  const wanted = label(step)
  const kind = step.do === "item" ? step.kind : step.do === "value" ? "field" : step.do === "selected" ? "dropdown" : undefined
  const pool = [
    ...reading.items.filter((i) => !kind || i.kind === kind).map((i) => ({ kind: i.kind, name: i.name })),
    ...(kind ? [] : reading.text.map((name) => ({ kind: "text" as const, name }))),
  ]
  if (pool.some((p) => p.name === wanted)) return
  const [best] = pool
    .map((p) => ({ ...p, score: similarity(wanted, p.name) }))
    .filter((p) => p.score >= 0.4)
    .sort((a, b) => b.score - a.score)
  if (!best) return
  return (best.kind === "dropdown" ? "Dropdown" : kinds[best.kind]) + " “" + best.name + "”"
}
