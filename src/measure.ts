import type { Locator } from "playwright-core"
import type { Assertion, Target } from "./actions.ts"
import type { Observation } from "./observation.ts"
import { InputError, type Outcome } from "./model.ts"
import { hits } from "./checks.ts"

export function hasTarget(t: Target) {
  return !!(t.ref || t.selector || t.role || t.label || t.name)
}
export function input(t: { from?: string; text?: string }, fixture: Record<string, string>) {
  if (t.from && t.text !== undefined) throw new InputError("Supply text or a fixture key, not both.")
  if (t.from && !Object.hasOwn(fixture, t.from)) throw new InputError("Unknown fixture key.")
  const value = t.from ? fixture[t.from] : t.text
  if (value === undefined) throw new InputError("Supply text or a fixture key for this operation.")
  return value
}
export async function visibleOne(el: Locator) {
  await el.first().waitFor({ state: "visible", timeout: 2500 })
  if ((await el.count()) !== 1)
    throw new InputError("Multiple visible matches. Use a ref or a zero-based nth.")
  return el
}

// Keep comparisons and credentials in the browser host. The model never chooses a status.
export async function measure(
  s: Assertion,
  o: Observation,
  fixture: Record<string, string>,
  clean: (s: string) => string,
): Promise<{ status: Outcome; actual: string }> {
  const state = s.state
  const label = o.describe(s)
  const result = (ok: boolean, actual: string) => ({
    status: ok ? ("pass" as const) : ("fail" as const),
    actual: clean(label + " · " + actual),
  })
  const value = () => input(s, fixture)
  const includes = (actual: string, part: string) => {
    const normalize = (text: string) =>
      s.caseSensitive ? text : text.toLowerCase().replace(/\s+/g, " ").trim()
    return normalize(actual).includes(normalize(part))
  }
  const compare = (text: string, mask = false) => {
    const expected = value()
    const matches =
      state === "contains"
        ? includes(text, expected)
        : state === "excludes"
          ? !includes(text, expected)
          : text === expected
    const observed =
      mask || s.from
        ? (matches ? "match" : "mismatch") + " (" + text.length + " characters)"
        : JSON.stringify(clean(text).slice(0, 320))
    const sought = s.from
      ? "fixture " + s.from
      : mask
        ? "the expected value"
        : JSON.stringify(clean(expected).slice(0, 250))
    if (["contains", "excludes"].includes(state))
      return result(
        matches,
        (includes(text, expected) ? "Contains " : "Does not contain ") + sought + " · observed " + observed,
      )
    return result(matches, state + " · " + observed + (s.from ? " · fixture " + s.from : ""))
  }
  if (!hasTarget(s)) {
    if (state === "contains" || state === "excludes") {
      if (!value().trim()) throw new InputError("Use a nonempty comparison.")
      const page = await o.comparisonText()
      const present = includes(page.text, value())
      if (!present && page.truncated)
        return { status: "inconclusive", actual: "The visible text was truncated. Check a specific control." }
      return result(
        present === (state === "contains"),
        (present ? "Found " : "Did not find ") +
          (s.from ? "fixture " + s.from : JSON.stringify(clean(value()))) +
          " in visible text.",
      )
    }
    throw new InputError("Supply a target for this checkpoint.")
  }
  const el = o.locate(s)
  const count = await el.count()
  if (state === "count") return result(String(count) === value(), count + " visible matches")
  if (state === "visible" || state === "hidden") {
    if (!s.strictTarget && !count && s.role && s.name && includes((await o.snapshot()).text, s.name))
      throw new InputError(
        "That role and accessible name did not match, but the phrase is visible. Use the actual ref or check visible text instead.",
      )
    if (
      !count &&
      s.selector &&
      s.ref === undefined &&
      state === "hidden" &&
      !(await o.locate(s, false).count())
    )
      return { status: "inconclusive", actual: label + " · Selector absent. Verify it was present first." }
    return result(
      count > 0 === (state === "visible"),
      count ? count + " visible match" + (count === 1 ? "" : "es") : "not visible",
    )
  }
  if (count !== 1)
    throw new InputError(
      count
        ? "Multiple visible matches. Supply a specific ref."
        : "The target is not visible. Inspect the live controls before checking it.",
    )
  if (state === "enabled" || state === "disabled") {
    const disabled = await el.isDisabled()
    return result(disabled === (state === "disabled"), disabled ? "disabled" : "enabled")
  }
  if (state === "checked" || state === "unchecked") {
    const checked = await el.isChecked()
    return result(checked === (state === "checked"), checked ? "checked" : "unchecked")
  }
  if (state === "focused" || state === "unfocused") {
    const focused = await el.evaluate((e) => e.matches(":focus"))
    return result(focused === (state === "focused"), focused ? "focused" : "not focused")
  }
  if (state === "unobstructed") {
    const h = await hits(el)
    if (!h.samples) return { status: "inconclusive", actual: label + " · No visible, enabled target points." }
    return result(
      !h.intercepted,
      h.intercepted + " of " + h.samples + " sampled pointer positions were intercepted.",
    )
  }
  if (state === "expanded" || state === "collapsed") {
    const expanded = await el.getAttribute("aria-expanded")
    if (expanded === null)
      return { status: "inconclusive", actual: label + " · No expanded state was exposed." }
    return result(expanded === String(state === "expanded"), "aria-expanded=" + expanded)
  }
  if (state === "valid" || state === "invalid") {
    const invalid = await el.evaluate((e) =>
      e.hasAttribute("aria-invalid")
        ? e.getAttribute("aria-invalid") !== "false"
        : e.matches(":invalid")
          ? true
          : e.matches(":valid")
            ? false
            : null,
    )
    if (invalid === null)
      return { status: "inconclusive", actual: label + " · No form validity state was exposed." }
    return result(invalid === (state === "invalid"), invalid ? "invalid" : "valid")
  }
  if (state === "empty" || state === "nonempty" || state === "value") {
    if (await el.evaluate((e) => e.matches("input[type=password],input[type=file]")))
      throw new InputError("Private fields cannot be inspected.")
    const current = await el.inputValue()
    if (state === "value") return compare(current, true)
    return result((current.length === 0) === (state === "empty"), current.length ? "nonempty" : "empty")
  }
  if (state === "selected") {
    const current = await el.evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.text ?? "")
    return compare(current, true)
  }
  if (state === "accessible-name") {
    const aria = await el.ariaSnapshot({ timeout: 2000 })
    const encoded = aria.split("\n")[0]?.match(/^\s*- [a-z]+ ("(?:[^"\\]|\\.)*")/)?.[1]
    return compare(encoded ? JSON.parse(encoded) : "", true)
  }
  if (["contains", "excludes"].includes(state) && !value().trim())
    throw new InputError("Use a nonempty comparison.")
  const { text: observed, truncated } = await o.comparisonText(el)
  if (truncated && (state === "text" || !includes(observed, value())))
    return { status: "inconclusive", actual: "The element text was truncated. Check a more specific target." }
  if (
    !s.strictTarget &&
    value().trim() &&
    !includes(observed, value()) &&
    includes((await o.comparisonText()).text, value())
  )
    throw new InputError(
      "The phrase occurs elsewhere on this page. Choose the correct ref, omit the target to check all visible text, or set strictTarget=true to require this exact element. No result was recorded.",
    )
  return compare(observed)
}

export async function guard(el: Locator, enter = false) {
  const blocked = await el.evaluate((node, enter) => {
    const risky =
      /\b(?:pay(?:ment)?(?: now)?|place (?:an? )?order|purchase|buy now|book now|confirm (?:order|booking)|subscribe|send|delete|erase|transfer|sign out|log out|bestellen|bezahlen|kaufen|zahlungspflichtig|buchen|löschen|senden|payer|acheter|commander|supprimer)\b/i
    function sensitive(e: Element) {
      const label = [
        e.getAttribute("aria-label"),
        e.getAttribute("title"),
        e.matches("input[type=submit],input[type=button]") ? e.getAttribute("value") : "",
        (e as HTMLElement).innerText,
      ]
        .filter(Boolean)
        .join(" ")
      return (
        risky.test(label) ||
        e.matches("input[type=file],input[type=password],input[autocomplete^='cc-'],a[download]")
      )
    }
    const button = node.closest("a,button,[role=button],input[type=submit],input[type=button]")
    if (sensitive(button ?? node)) return true
    const form = node.closest("form")
    return !!enter && !!form && Array.from(form.querySelectorAll("button,input[type=submit]")).some(sensitive)
  }, enter)
  if (blocked)
    throw new InputError("This control may submit a sensitive action. Stop before it and record a gap.")
}
