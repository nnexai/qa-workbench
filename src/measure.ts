import { containsPhrase, phraseIndex } from "./phrases.ts"
import type { Locator } from "playwright-core"
import { priceBreakdown, type Prices } from "./prices.ts"
import type { Box } from "./regions.ts"
import type { PriceProof, SumProof } from "./actions.ts"
import { clockTime, priceStates, type Assertion, type Target } from "./actions.ts"
import type { Observation, TextPart, TextRange } from "./observation.ts"
import { InputError, type Outcome } from "./model.ts"
import { hits } from "./checks.ts"
import { paymentLabel, unsafeLabel } from "./sensitive.ts"

export function hasTarget(t: Target) {
  return !!(t.ref || t.selector || t.role || t.label || t.name)
}
export function input(t: { from?: string; text?: string }, fixture: Record<string, string>) {
  if (t.from && t.text !== undefined) throw new InputError("Supply text or a fixture key, not both.")
  if (t.from && !Object.hasOwn(fixture, t.from)) throw new InputError("Unknown fixture key.")
  if (t.text && /\[fixture [^\]]+\]/i.test(t.text))
    throw new InputError(
      "A fixture marker is redacted. Use from with its key or the actual text from the requirement.",
    )
  const value = t.from ? fixture[t.from] : t.text
  if (value === undefined) throw new InputError("Supply text or a fixture key for this operation.")
  return value
}
export async function visibleOne(el: Locator, timeout = 2500) {
  try {
    await el.first().waitFor({ state: "visible", timeout })
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError")
      throw new InputError("The target did not appear within " + timeout / 1000 + " seconds.")
    throw e
  }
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
  prices: Prices,
  example?: string,
): Promise<{
  status: Outcome
  actual: string
  advice?: string
  wording?: string
  highlight?: Locator | Box[]
  sumProof?: SumProof
  priceProof?: PriceProof
}> {
  const state = s.state
  const normalizeMessage = (text: string) => text.trim().replace(/\s+/gu, " ")
  const publicMessage = (text?: string): text is string =>
    !!text?.trim() &&
    text.length <= 300 &&
    clean(text) === text &&
    !Object.values(fixture).includes(text) &&
    !/\[fixture\b/i.test(text)
  const report = (message: string) =>
    "The page reported “" + message + "”" + (/[.!?…]$/u.test(message) ? "" : ".")
  if (
    s.failureText !== undefined &&
    (state !== "visible" || !hasTarget(s) || s.text !== undefined || s.from || !publicMessage(s.failureText))
  )
    throw new InputError("Use failureText only with a visible success target and a short public error.")
  if (s.linePrices && state !== "price-sum") throw new InputError("Use linePrices with price-sum only.")
  const price = state === "price-sum" || priceStates.some((v) => state === v)
  if (!price && (s.against !== undefined || s.currency !== undefined))
    throw new InputError("Only price measurements accept against or currency.")
  if (price && (s.text !== undefined || (s.from && state !== "price")))
    throw new InputError(
      "Prices are measured live. Omit text. Only state price accepts a reference via from.",
    )
  const label = o.describe(s)
  const reading = (ok: boolean, actual: string) => ({
    status: ok ? ("pass" as const) : ("fail" as const),
    actual: clean(actual),
  })
  // Recorded selectors and redacted labels identify the action. They do
  // not explain what a person saw and can obscure the actual measurement.
  const result = (ok: boolean, actual: string) =>
    reading(ok, (s.selector || label.includes("[fixture ") ? "" : label + " · ") + actual)
  const value = () => input(s, fixture)
  const wording = async (text: string) => {
    const name = state === "accessible-name"
    const literal = s.from || s.text !== undefined ? value() : undefined
    const subject = name ? "accessible name" : "visible text"
    const quote = (v: string) => "“" + (v.length > 320 ? v.slice(0, 320) + "…" : v) + "”"
    const hidden =
      s.from ||
      clean(text) !== text ||
      Object.values(fixture).includes(text) ||
      (name && (/@|\d{5}/.test(text) || !(await o.canQuoteName(el))))
    const actual = !text
      ? "No " + subject + " was found."
      : hidden
        ? "The " + subject + " is hidden for privacy."
        : "The " + subject + " was " + quote(text) + (/[.!?…]$/u.test(text) ? "" : ".")
    if (!s.from && (example || literal === undefined)) {
      if (!text) return { status: "fail" as const, actual }
      if (text === example) return { status: "pass" as const, actual }
      return {
        status: "review" as const,
        actual,
        wording: !hidden && text.length <= 320 ? text : undefined,
        advice: hidden
          ? "Review the wording in the application. This label is private."
          : example
            ? "Check whether the wording conveys the requested meaning. Other wording is allowed."
            : "Check whether the wording conveys the requested meaning.",
      }
    }
    const matches = text === literal
    if (hidden)
      return {
        status: matches ? ("pass" as const) : ("fail" as const),
        actual:
          actual + (matches ? " It matched the expected value." : " It differed from the expected value."),
      }
    const expected = literal ? quote(clean(literal)) : name ? "an empty name" : "empty text"
    return {
      status: matches ? ("pass" as const) : ("fail" as const),
      actual: actual + (matches ? "" : " Expected " + expected + "."),
    }
  }
  const normalize = (text: string) =>
    s.caseSensitive ? text : text.toLowerCase().replace(/\s+/g, " ").trim()
  const includes = (actual: string, part: string) => containsPhrase(normalize(actual), normalize(part))
  const markPhrase = (state === "contains" || state === "excludes") && !s.from && publicMessage(s.text)
  const highlightMatch = (text: string, ranges?: TextRange[]) => {
    if (!markPhrase || !ranges?.length || clean(text) !== text) return
    const phrase = normalize(s.text!)
    const whole = normalize(text)
    // Keep the original target when more than one occurrence could explain
    // the observation. Nested matches favour the smallest visible block.
    if (!containsPhrase(whole, phrase) || whole.indexOf(phrase) !== whole.lastIndexOf(phrase)) return
    let best: Box | undefined
    for (const { start, end, box } of ranges) {
      if (!box || !includes(text.slice(start, end), phrase)) continue
      if (!best || box.width * box.height < best.width * best.height) best = box
    }
    return best ? [best] : undefined
  }
  // Keep the matched words and their context in the evidence. Clean the
  // entire string before cutting it to avoid exposing a partial secret.
  const excerpt = (text: string, expected: string) => {
    const full = clean(text).replace(/\s+/g, " ").trim()
    const phrase = clean(expected).replace(/\s+/g, " ").trim()
    const match = phraseIndex(normalize(full), normalize(phrase))
    const offset = match >= 0 ? match : normalize(full).indexOf(normalize(phrase))
    const start = Math.max(0, Math.min(offset - 80, full.length - 320))
    return JSON.stringify(
      (start ? "…" : "") + full.slice(start, start + 320) + (start + 320 < full.length ? "…" : ""),
    )
  }
  function matchLocation(text: string, contexts?: TextPart[]) {
    if (!contexts?.length) return ""
    const needle = value()
    const exact = contexts.filter((p) => text.slice(p.start, p.end) === needle)
    const matches = exact.length
      ? exact
      : contexts.filter((p) => includes(text.slice(p.start, p.end), needle))
    if (!matches.length) return ""
    const names = [...new Set(matches.map((p) => p.context))]
    return " · " + (exact.length ? "Exact text" : "Matching text") + " inside " + names.join(", ")
  }
  const compare = (text: string, mask = false, contexts?: TextPart[]) => {
    const expected = value()
    const matches =
      state === "contains"
        ? includes(text, expected)
        : state === "excludes"
          ? !includes(text, expected)
          : text === expected
    if (mask || (s.from && state === "text")) {
      const field = s.from ? "the supplied " + s.from.replaceAll("-", " ") : "the expected value"
      const subject =
        state === "selected"
          ? "The selected option"
          : state === "text"
            ? "The visible text"
            : "The field value"
      return reading(matches, subject + (matches ? " matched " : " differed from ") + field + ".")
    }
    const sought = s.from
      ? "the supplied " + s.from.replaceAll("-", " ")
      : JSON.stringify(clean(expected).slice(0, 250))
    if (["contains", "excludes"].includes(state)) {
      if (s.from)
        return reading(
          matches,
          "The text " +
            (includes(text, expected) ? "included " : "did not include ") +
            sought +
            "." +
            matchLocation(text, contexts),
        )
      const observed = text
        ? "The visible text was " + excerpt(text, expected) + "."
        : "The element had no visible text."
      const difference = matches
        ? ""
        : (state === "contains" ? " Expected it to include " : " Expected it to exclude ") + sought + "."
      return reading(matches, observed + difference + matchLocation(text, contexts))
    }
    return result(matches, state + " · " + JSON.stringify(clean(text).slice(0, 320)))
  }
  if (!hasTarget(s)) {
    if (state === "contains" || state === "excludes") {
      if (!value().trim()) throw new InputError("Use a nonempty comparison.")
      let page = await o.comparisonText(undefined, markPhrase)
      if (page.truncated && !includes(page.text, value())) {
        // Look for the phrase in the rest of a long page. A match has to
        // satisfy the same comparison as text from the beginning.
        const match = !s.from && (await o.findText(value(), (text) => includes(text, value())))
        if (!match)
          throw new InputError(
            "The visible text was truncated. Retry this id on a smaller target. No result was recorded.",
          )
        page = match
      }
      const present = includes(page.text, value())
      const measured = result(
        present === (state === "contains"),
        (present ? "Found " : "Did not find ") +
          (s.from ? "the supplied " + s.from.replaceAll("-", " ") : JSON.stringify(clean(value()))) +
          " in visible text." +
          (!s.from && (present || normalize(page.text).includes(normalize(value())))
            ? " Observed " + excerpt(page.text, value())
            : "") +
          (present ? matchLocation(page.text, page.contexts) : ""),
      )
      return { ...measured, highlight: highlightMatch(page.text, page.ranges) }
    }
    throw new InputError("Supply a target for this checkpoint.")
  }
  const el = o.locate(s)
  // A known alternate result lets a replay explain the failure and later
  // verify a fix. Disappearance of the error cannot satisfy the criterion.
  if (s.failureText) {
    const alert = o.locate({ name: s.failureText })
    await el
      .or(alert)
      .first()
      .waitFor({ state: "visible", timeout: 4000 })
      .catch(() => {})
    if (await alert.count()) {
      const { text, truncated } = await o.comparisonText(alert.first())
      const message = normalizeMessage(text)
      if (!truncated && normalizeMessage(s.failureText) === message && publicMessage(message)) {
        const both = !!(await el.count())
        const control =
          !s.selector && !s.ref && (s.name || s.label) && publicMessage(label) && label.length <= 90
            ? "“" + label + "”"
            : "The expected control"
        return {
          status: both ? "review" : "fail",
          actual: report(message) + " " + control + (both ? " was also visible." : " was missing."),
          advice: both ? "Check why the page showed both outcomes." : undefined,
          highlight: alert.first(),
        }
      }
    }
  }
  const count = await el.count()
  if (state === "count") {
    const expected = value()
    if (!/^(?:0|[1-9]\d*)$/.test(expected)) throw new InputError("Use a nonnegative whole number for count.")
    const matches = String(count) === expected
    const seen =
      count === 1 ? "1 matching item was visible." : (count || "No") + " matching items were visible."
    return result(matches, seen + (matches || s.from ? "" : " Expected " + expected + "."))
  }
  if (state === "visible" || state === "hidden") {
    if (!s.strictTarget && !count) {
      // A guessed tag can miss a phrase shown by a different element. Let
      // the agent inspect that discrepancy before consuming the checkpoint.
      // Never silently substitute another target or turn a miss into a pass.
      const phrase = s.role
        ? s.name
        : s.selector?.match(/:(?:text-is|text|has-text)\(\s*(["'])([^\\\r\n]+?)\1\s*\)\s*$/i)?.[2]
      if (phrase?.trim() && includes((await o.comparisonText()).text, phrase))
        throw new InputError(
          "The target did not match, but the phrase is visible. Use the actual ref or check visible text. Use strictTarget=true if this exact element is required. No result was recorded.",
        )
    }
    if (
      !count &&
      s.selector &&
      s.ref === undefined &&
      state === "hidden" &&
      !(await o.locate(s, false).count())
    )
      return { status: "inconclusive", actual: label + " · Selector absent. Verify it was present first." }
    const caption = count === 1 ? await o.visibleCaption(el) : undefined
    return result(
      count > 0 === (state === "visible"),
      count
        ? count +
            " visible match" +
            (count === 1 ? "" : "es") +
            (caption ? " · nearby text " + JSON.stringify(caption) : "")
        : "not visible",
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
  if (state === "focus-within") {
    const contained = await el.evaluate((e) => document.hasFocus() && e.matches(":focus-within"))
    return result(
      contained,
      contained ? "keyboard focus within this region" : "keyboard focus outside this region",
    )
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
  if (
    state === "active" ||
    state === "inactive" ||
    (state === "selected" && s.text === undefined && !s.from)
  ) {
    if (s.text !== undefined || s.from)
      throw new InputError("Active and inactive check the current control state. Omit text and from.")
    const signals = await el.evaluate((e) => {
      const flags = []
      for (const attr of ["aria-pressed", "aria-selected", "aria-current"]) {
        const value = e.getAttribute(attr)?.trim().toLowerCase()
        if (!value) continue
        if (
          value === "true" ||
          value === "false" ||
          (attr === "aria-current" && /^(page|step|location|date|time)$/.test(value))
        )
          flags.push({ attr, value, active: value !== "false" })
        else return []
      }
      return flags
    })
    if (!signals.length || signals.some((x) => x.active !== signals[0]?.active))
      throw new InputError(
        "No unambiguous active state. Inspect aria-pressed, aria-selected or aria-current. For a native select, use selected with text or from. No result was recorded.",
      )
    return result(
      signals[0]!.active === (state !== "inactive"),
      signals.map((s) => s.attr + "=" + s.value).join(", "),
    )
  }
  if (state === "expanded" || state === "collapsed") {
    const expanded = await el.getAttribute("aria-expanded")
    if (expanded === null)
      return { status: "inconclusive", actual: label + " · No expanded state was exposed." }
    return result(expanded === String(state === "expanded"), "aria-expanded=" + expanded)
  }
  if (state === "valid" || state === "invalid") {
    const invalid = await el.evaluate((e) => {
      const aria = e.getAttribute("aria-invalid")?.toLowerCase()
      if (e.matches(":invalid") || (aria && aria !== "false")) return true
      return e.matches(":valid") || aria === "false" ? false : null
    })
    if (invalid === null)
      return { status: "inconclusive", actual: label + " · No form validity state was exposed." }
    const field = !label || s.selector || label.includes("[fixture ") ? "The field" : "“" + label + "”"
    return reading(
      invalid === (state === "invalid"),
      field + (invalid ? " was marked invalid." : " was marked valid."),
    )
  }
  if (
    state === "empty" ||
    state === "nonempty" ||
    state === "value" ||
    state === "different-value" ||
    state === "digits"
  ) {
    if (await el.evaluate((e) => e.matches("input[type=password],input[type=file]")))
      throw new InputError("Private fields cannot be inspected.")
    if (state === "digits") {
      if (
        !(await el.evaluate(
          (e) =>
            e instanceof HTMLInputElement &&
            e.type === "text" &&
            !e.matches('[autocomplete*="cc-" i],[autocomplete="one-time-code" i]'),
        ))
      )
        throw new InputError("Choose a non-payment text input for a digit comparison.")
      const expected = value()
      if (!/^\d+$/.test(expected))
        throw new InputError("Supply the expected digits only. Use value to verify punctuation.")
      const current = (await el.inputValue()).trim()
      const observed = current.replace(/(?<=\d)[ ./-]+(?=\d)/g, "")
      const equal = observed === expected
      return reading(
        equal,
        equal
          ? "The field preserved every digit in order, ignoring separators."
          : !current
            ? "The field was empty."
            : !/^\d+$/.test(observed)
              ? "The field contained a sign or characters outside the allowed digit format."
              : "The digits differed, even after ignoring separators.",
      )
    }
    const current = await el.inputValue()
    if (state === "different-value") {
      const expected = value()
      if (!expected.trim()) throw new InputError("Provide a nonempty comparison value.")
      if (!current.trim()) return reading(false, "The field was empty.")
      const different = current !== expected
      return reading(
        different,
        different
          ? "The nonempty field differed from the comparison value."
          : "The field still matched the comparison value.",
      )
    }
    if (state === "value") return compare(current, true)
    return reading(
      (current.length === 0) === (state === "empty"),
      current.length ? "The field contained a value." : "The field was empty.",
    )
  }
  if (state === "selected") {
    const current = await el.evaluate((e) =>
      e instanceof HTMLSelectElement ? (e.selectedOptions[0]?.text ?? "") : null,
    )
    if (current === null)
      throw new InputError(
        "Use selected with text on a native select. Use active or inactive to check a tab or filter. No result was recorded.",
      )
    return compare(current, true)
  }
  if (state === "accessible-name") {
    // A snapshot's YAML rendering may quote the whole role, including the name.
    const nodes = await el.ariaSnapshotJSON({ timeout: 2000 })
    const name = nodes.length === 1 ? nodes[0]?.name : undefined
    // The accessible name of a live region and the message it announces
    // are separate. Ask for the intended reading before recording a failure.
    if (
      !name &&
      !s.strictTarget &&
      !s.from &&
      s.text === undefined &&
      !example &&
      ["alert", "status", "log", "timer", "marquee"].includes(nodes[0]?.role ?? "") &&
      (await el.evaluate((e) => !!e.textContent?.trim()))
    )
      throw new InputError(
        "This region contains a message and has no separate accessible name. Read the message with state text. Only repeat accessible-name with strictTarget=true if its name is a requirement. No result was recorded.",
      )
    return wording(typeof name === "string" ? name : "")
  }
  if (["contains", "excludes"].includes(state) && !value().trim())
    throw new InputError("Use a nonempty comparison.")
  if (state === "price-sum") {
    const { boxes, ...reading } = await priceBreakdown(s, o)
    if (
      clean(reading.actual) !== reading.actual ||
      [...reading.sumProof.lines, reading.sumProof.sum, reading.sumProof.displayed].some(
        (v) => clean(v) !== v,
      )
    )
      throw new InputError("Price calculation contains protected data.")
    return { ...reading, highlight: boxes }
  }
  if (price) {
    const { display, item } = await o.priceField(el)
    if ([s.selector, s.name, s.label].some((target) => target && display && target.includes(display)))
      throw new InputError("Use the price ref or a stable locator independent of the amount.")
    const { ok, detail, priceProof } = prices.check(
      s,
      display,
      s.from ? { field: s.from, value: value() } : undefined,
    )
    const caption = item || (s.name || s.label ? label : "")
    const visible = [
      display,
      detail,
      priceProof?.amount,
      priceProof?.currency,
      priceProof?.comparison?.amount,
      priceProof?.comparison?.currency,
    ].every((v) => !v || clean(v) === v)
    return {
      status: ok ? "pass" : "fail",
      actual: visible
        ? clean((caption ? caption + " · " : "") + detail)
        : s.from && priceProof?.reference
          ? ok
            ? "The amount and currency matched the private reference."
            : "The price differed from the private reference."
          : "The price comparison used protected data.",
      priceProof: visible ? priceProof : undefined,
    }
  }
  const { text: observed, truncated, contexts, ranges } = await o.comparisonText(el, markPhrase)
  if (state === "blocking-message") {
    if (s.from || !publicMessage(s.text))
      throw new InputError("Provide the exact short public failure message on a specific visible target.")
    const message = normalizeMessage(observed)
    if (
      truncated ||
      message !== normalizeMessage(s.text) ||
      !publicMessage(message) ||
      clean(observed) !== observed
    )
      throw new InputError(
        "The exact failure message was not confirmed. Measure the requested outcome or inspect the current message. No result was recorded.",
      )
    return reading(false, report(message))
  }
  if (state === "text" && !s.from && (example || s.text === undefined)) {
    if (truncated) throw new InputError("The text was truncated. Retry this id on a smaller target.")
    return wording(observed)
  }
  if (state === "clock-time" || state === "has-text") {
    if (s.text !== undefined || s.from)
      throw new InputError("Use contains or text for a fixed comparison. Dynamic checks take only a target.")
    const found = state === "clock-time" ? observed.match(clockTime)?.[0] : observed.trim()
    if (!found && truncated)
      throw new InputError("The text was truncated. Retry this id on a smaller target.")
    if (
      !found &&
      state === "clock-time" &&
      !s.strictTarget &&
      clockTime.test((await o.comparisonText()).text)
    )
      throw new InputError(
        "There is a time elsewhere on the page. Select the intended row, or use strictTarget=true if this exact element must contain the time. No result was recorded.",
      )
    const description = state === "clock-time" ? "Clock time" : "Nonblank text"
    return result(
      !!found,
      description +
        (found ? " found: " + JSON.stringify(found.slice(0, 160)) : " not found") +
        " · observed " +
        JSON.stringify(clean(observed).slice(0, 320)),
    )
  }
  if (truncated && (state === "text" || !includes(observed, value())))
    throw new InputError(
      "The element text was truncated. Retry this id on a smaller target. No result was recorded.",
    )
  if (
    !s.strictTarget &&
    value().trim() &&
    !includes(observed, value()) &&
    includes((await o.comparisonText()).text, value())
  )
    throw new InputError(
      "The phrase occurs elsewhere on this page. Choose the correct ref, omit the target to check all visible text, or set strictTarget=true to require this exact element. No result was recorded.",
    )
  if (state === "text" && !s.from) return wording(observed)
  return { ...compare(observed, false, contexts), highlight: highlightMatch(observed, ranges) }
}

// Track activations across single actions, batches and scripts in this one
// browser. An indeterminate click consumes the attempt as well.
export async function guard(
  el: Locator,
  options: { enter?: boolean; submissions?: Set<string>; literal?: boolean; download?: boolean } = {},
) {
  const { blocked, card, sensitive, action } = await el.evaluate(
    (node, { enter, download, labels }) => {
      const unsafe = new RegExp(labels.unsafe, "i")
      const payment = new RegExp(labels.payment, "i")
      const label = (e: Element) =>
        [
          e.getAttribute("aria-label"),
          e.getAttribute("title"),
          e.matches("input[type=submit],input[type=button]") ? e.getAttribute("value") : "",
          (e as HTMLElement).innerText,
        ]
          .filter(Boolean)
          .join(" ")
          .trim()
          .replace(/\s+/g, " ")
          .toLowerCase()
      const activator = "a,button,[role=button],input[type=submit],input[type=button],input[type=image]"
      const control = node.closest(activator) ?? node
      // A label can activate a different control, including one outside its subtree.
      const linked = !control.matches(activator) && node.closest("label")?.control
      const form = node.closest("form")
      const candidates =
        enter && form && !control.matches(activator)
          ? [
              control,
              ...form.querySelectorAll(
                "button:not([type]),button[type=submit],input[type=submit],input[type=image]",
              ),
            ]
          : [control]
      if (linked && !candidates.includes(linked)) candidates.push(linked)
      const blocked = candidates.some(
        (e) =>
          e.matches("input[type=file],input[type=password]") ||
          (!download && e.matches("a[download]")) ||
          unsafe.test(label(e)),
      )
      const card = candidates.some((e) =>
        e.matches("input[autocomplete*='cc-' i],input[autocomplete='one-time-code' i]"),
      )
      // A field labelled "Payment card" is still sensitive. Editing or
      // focusing it does not consume the attempt on the actual Pay button.
      const sensitive = candidates.some((e) => payment.test(label(e)))
      const button = candidates.find((e) => e.matches(activator) && payment.test(label(e)))
      return { blocked, card, sensitive, action: button ? location.origin + " " + label(button) : null }
    },
    {
      enter: !!options.enter,
      download: !!options.download,
      labels: { unsafe: unsafeLabel.source, payment: paymentLabel.source },
    },
  )
  if (blocked || ((card || sensitive) && !options.submissions))
    throw new InputError("This control may submit a sensitive action. Stop before it and record a gap.")
  if (card && options.literal) throw new InputError("Use a fixture key with from for test payment data.")
  if (action && options.submissions) {
    if (options.submissions.has(action))
      throw new InputError("This payment action was already attempted. Check the outcome without retrying.")
    options.submissions.add(action)
  }
}
