import type { Action, LiveRule } from "./actions.ts"
import type { Observation } from "./observation.ts"
import { InputError } from "./model.ts"
import type { Locator } from "playwright-core"
import { compareLabels } from "./list-comparison.ts"

type Target = Extract<Action, { op: "live" }>
type Reading =
  | { kind: "list"; value: string[] }
  | { kind: "text"; value: string }
  | { kind: "integer" | "count"; value: number; caption?: string }

function wholeNumber(text: string) {
  // Avoid turning a date, currency, range, formatted decimal or several
  // counters in one ancestor into an arbitrary number.
  const part = /^(?:[^\p{N}\p{Sc}+.,−-]*?[\s:(\[])?([+−-]?[0-9]+)(?:[\s)\]][^\p{N}\p{Sc}+.,−-]*)?$/u.exec(
    text,
  )
  const value = Number(part?.[1]?.replace("−", "-"))
  if (!Number.isSafeInteger(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER / 2)
    throw new InputError(
      "Select just one unambiguous whole number, optionally with a label. For a combined line, pass part with its separator and zero-based index. No measurement was recorded.",
    )
  return value
}
const signed = (n: number) => (n > 0 ? "+" + n : String(n))
function literal(value: string, clean: (s: string) => string) {
  const safe = clean(value)
  return JSON.stringify(safe.length > 200 ? safe.slice(0, 197) + "…" : safe)
}

async function observe(
  view: Observation,
  target: Target,
  rule: LiveRule,
  el: Locator,
  clean: (s: string) => string,
): Promise<Reading> {
  if (target.part && /count|list/.test(rule.op))
    throw new InputError("For counts and lists, select the complete set of entries without part.")
  if (rule.op === "read-list" || rule.op === "same-list") {
    if (
      target.nth !== undefined ||
      target.ref !== undefined ||
      target.name ||
      target.label ||
      !(target.selector || target.role) ||
      /:(?:text|has-text)\b/i.test(target.selector ?? "")
    )
      throw new InputError(
        "Select the whole visible list using a role or a CSS selector for one label per item. Omit name, nth and ref.",
      )
    return { kind: "list", value: (await view.comparisonLabels(el)).labels }
  }
  const collection = rule.op === "read-count" || rule.op === "count-change"
  if (
    collection &&
    (target.nth !== undefined || target.ref !== undefined || !(target.selector || target.role))
  )
    throw new InputError("Count the whole set using a role or selector, without ref or nth.")
  const n = await el.count()
  if (collection) return { kind: "count", value: n }
  if (n !== 1)
    throw new InputError("Choose exactly one visible field to compare. No measurement was recorded.")
  if (await el.evaluate((e) => e.matches("html,body") || (e as HTMLElement).isContentEditable))
    throw new InputError("Select a single non-editable field, not the whole page.")
  const { text: raw, truncated } = await view.comparisonText(el)
  let value = raw.replace(/\s+/gu, " ").trim().normalize("NFC")
  if (clean(raw) !== raw || clean(value) !== value)
    throw new InputError("The live field contains protected data. Use a supplied value or a state check.")
  if (truncated || value.length > 2000)
    throw new InputError("The live field is too long. Select a smaller element.")
  if (target.part) {
    // Check masking and truncation on the entire field before narrowing it.
    // Never use a regular expression or discard blanks and shift the index.
    const { separator, index } = target.part
    const fields = value.split(separator)
    const parts = fields.map((s) => s.trim())
    if (parts.length < 2 || parts.length > 20 || !parts[index] || parts.some((s) => !s))
      throw new InputError("Choose a visible divider and a zero-based field index in a complete line.")
    if (fields.some((s, i) => i > 0 && /\p{N}$/u.test(fields[i - 1]!) && /^\p{N}/u.test(s)))
      throw new InputError("Do not split an unbroken numeric expression. Choose an unambiguous field.")
    value = parts[index]
    if (clean(value) !== value) throw new InputError("This field contains protected data.")
  }
  if (
    (target.name && !target.role) ||
    /:(?:text|has-text)\b/i.test(target.selector ?? "") ||
    (value && [target.label, target.name].some((v) => v?.includes(value)))
  )
    throw new InputError("Choose a stable locator independent of the value being compared.")
  if (rule.op === "read-integer" || rule.op === "integer-change")
    return {
      kind: "integer",
      value: wholeNumber(value),
      caption: target.part ? literal(value, clean) : undefined,
    }
  return { kind: "text", value }
}

// One instance per session and width. A reusable recording contains only
// the rule, the locator and the earlier checkpoint id, never a frozen value.
export class LiveReadings {
  private readings = new Map<
    string,
    { value: Reading; field: Locator; step: number; part?: Target["part"] }
  >()
  private step = 0
  advanced() {
    this.step++
  }
  labels(id: string) {
    const reading = this.readings.get(id)?.value
    if (reading?.kind !== "list")
      throw new InputError("Measure the planned list with qa_live before downloading the file at this width.")
    return reading.value
  }
  async positions(view: Observation, id: string) {
    const base = this.readings.get(id)
    if (base?.value.kind !== "list") return
    const initial = base.value.value
    const current = await view.comparisonLabels(base.field).catch(() => undefined)
    // Only draw on the export screenshot if the original list is still there.
    if (
      current &&
      current.labels.length === initial.length &&
      current.labels.every((item, i) => item === initial[i])
    )
      return current.boxes
  }
  async check(view: Observation, target: Target, rule: LiveRule, clean: (s: string) => string) {
    const baseline = rule.against ? this.readings.get(rule.against) : undefined
    const base = baseline?.value
    if (rule.against && !base)
      throw new InputError("Measure the baseline first in this browser session and width.")
    const field = view.locate(target)
    const current = await observe(view, target, rule, field, clean)
    if (
      baseline &&
      baseline.step === this.step &&
      !(
        baseline.part &&
        target.part &&
        baseline.part.separator === target.part.separator &&
        baseline.part.index !== target.part.index
      ) &&
      (rule.op === "same-text" || rule.op === "same-list" || rule.delta === 0)
    ) {
      const n = await field.count()
      if (n > 0 && n === (await baseline.field.count()) && n === (await field.and(baseline.field).count()))
        throw new InputError(
          "The same field was read twice without an intervening action. Perform the step being tested or choose the other field.",
        )
    }
    const result = (ok: boolean, actual: string) => ({
      status: ok ? ("pass" as const) : ("fail" as const),
      actual: clean(
        actual +
          (current.kind === "integer" && current.caption
            ? " The selected field showed " + current.caption + "."
            : ""),
      ),
      live: rule,
    })
    if (!base) {
      if (current.kind === "text" && !current.value) return result(false, "The field was blank.")
      this.readings.set(target.id, { value: current, field, step: this.step, part: target.part })
      if (current.kind === "list")
        return result(
          true,
          "The page showed " + current.value.length + (current.value.length === 1 ? " label." : " labels."),
        )
      if (current.kind === "text")
        return result(true, "The starting text was " + literal(current.value, clean) + ".")
      const matches = rule.equals === undefined || current.value === rule.equals
      const mismatch = matches ? "" : " Expected " + rule.equals + "."
      if (current.kind === "integer")
        return result(matches, "The starting number was " + current.value + "." + mismatch)
      return result(
        matches,
        (current.value === 1 ? "One visible item matched." : current.value + " visible items matched.") +
          mismatch,
      )
    }
    if (base.kind === "list" || current.kind === "list") {
      if (base.kind !== "list" || current.kind !== "list" || rule.op !== "same-list" || !rule.order)
        throw new InputError("Choose a list of labels for both measurements.")
      const comparison = compareLabels(base.value, current.value, rule.order)
      return { ...result(comparison.ok, comparison.actual), listProof: comparison.listProof }
    }
    if (base.kind === "text" && current.kind === "text") {
      if (!current.value) return result(false, "The field became blank.")
      const same = base.value === current.value
      const now = literal(current.value, clean)
      const before = literal(base.value, clean)
      const actual = same
        ? "The text stayed " + now + "."
        : before === now
          ? "The text changed outside the displayed excerpt or within a masked value."
          : "The text changed from " + before + " to " + now + "."
      return result(same === (rule.op === "same-text"), actual)
    }
    if (base.kind === "text" || base.kind !== current.kind || rule.delta === undefined)
      throw new InputError("Use the earlier reading with the same type of measurement.")
    if (current.kind === "count" && base.value === 0 && current.value === 0)
      throw new InputError(
        "The selector never matched a visible item. The count comparison could not be verified.",
      )
    const delta = current.value - base.value
    const subject = current.kind === "count" ? "The visible count" : "The number"
    const summary =
      delta === 0
        ? subject + " stayed at " + current.value + "."
        : subject + " went from " + base.value + " to " + current.value + " (" + signed(delta) + ")."
    return result(
      delta === rule.delta,
      summary + (delta === rule.delta ? "" : " Expected a change of " + signed(rule.delta) + "."),
    )
  }
}
