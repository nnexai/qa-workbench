import { priceStates, type Assertion, type PriceProof, type SumProof } from "./actions.ts"
import type { Observation } from "./observation.ts"
import { InputError } from "./model.ts"

const codes = new Set(Intl.supportedValuesOf("currency"))
function unit(token: string) {
  // A bare dollar or yen sign does not uniquely identify an ISO currency.
  if (token === "€") return "EUR"
  if (token === "₹") return "INR"
  return codes.has(token) || ["$", "£", "¥"].includes(token) ? token : undefined
}

export const displayedPrice = /^(?:([A-Z]{3}|[$€£¥₹]) *(\d[\d.,'’ ]*)|(\d[\d.,'’ ]*?) *([A-Z]{3}|[$€£¥₹]))$/u

// An isolated, visibly denominated amount. Reject ranges, crossed-out pairs,
// mixed separators and ambiguous precision rather than guessing or rounding.
export function readPrice(text: string) {
  const display = text.trim().replace(/\s+/g, " ")
  if (display.length > 64) return
  const match = displayedPrice.exec(display)
  if (!match) return
  const currency = unit(match[1] ?? match[4]!)
  if (!currency) return
  const amount = match[2] ?? match[3]!
  const parts = /^(\d+|\d{1,3}([.,'’ ])\d{3}(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/.exec(amount)
  if (!parts || (parts[2] && parts[2] === parts[3])) return
  // A single punctuation mark with three trailing digits is ambiguous.
  if ((parts[2] === "." || parts[2] === ",") && !parts[3]) return
  const value = BigInt(parts[1]!.replace(/\D/g, "") + (parts[4] ?? "").padEnd(2, "0"))
  return { display, currency, value }
}

type Price = NonNullable<ReturnType<typeof readPrice>>
function comparePrice(now: Price, before: Price) {
  if (now.currency !== before.currency) return "different-currency"
  if (now.value === before.value) return "equal"
  return now.value < before.value ? "lower" : "higher"
}
const decimal = (n: bigint) => (n / 100n).toString() + "." + (n % 100n).toString().padStart(2, "0")

// All operands come from the same render. Quantities must already be
// included in each line. Never infer discounts, taxes or exchange rates.
export function sumPrices(values: string[]) {
  const [total, ...prices] = values.map(readPrice)
  if (!total || !prices.length || prices.length > 100 || !prices.every((p): p is Price => !!p))
    throw new InputError("Select the total and one amount with its currency per line, up to 100 lines.")
  if (prices.some((p) => p.currency !== total.currency))
    throw new InputError("The amounts use different currencies. No sum was calculated.")
  const sum = prices.reduce((n, p) => n + p.value, 0n)
  const sumProof: SumProof = {
    currency: total.currency,
    lines: prices.map((p) => decimal(p.value)),
    sum: decimal(sum),
    displayed: decimal(total.value),
  }
  const matched = total.value === sum
  const calculation =
    prices.length >= 2 && prices.length <= 6
      ? sumProof.lines.join(" + ") + " = "
      : prices.length === 1
        ? "One line was "
        : prices.length + " lines added up to "
  return {
    status: matched ? ("pass" as const) : ("fail" as const),
    actual:
      calculation +
      sumProof.sum +
      " " +
      total.currency +
      ". " +
      (matched ? "The displayed total matched." : "The page showed " + total.display + "."),
    sumProof,
  }
}

export async function priceBreakdown(s: Assertion, view: Observation) {
  const lines = s.linePrices
  if (!lines || s.against || s.currency)
    throw new InputError("For price-sum provide the total and linePrices. Omit against and currency.")
  const selectors =
    typeof lines === "string"
      ? [lines]
      : lines.map((t) => (typeof t === "number" ? view.expand({ ref: t }).selector! : t))
  if (selectors.some((text) => /:(?:has-)?text\b/i.test(text)))
    throw new InputError("Select prices independently of their values. Omit text filters.")
  if (Array.isArray(lines)) {
    const counts = await Promise.all(selectors.map((selector) => view.locate({ selector }).count()))
    if (counts.some((count) => count !== 1))
      throw new InputError("Each selected price must match exactly one line.")
  }
  const fields = view.locate({ selector: selectors.join(",") })
  const { labels, boxes } = await view.comparisonLabels(fields, view.locate(s))
  if (Array.isArray(lines) && labels.length !== lines.length + 1)
    throw new InputError("Select each line amount exactly once.")
  if (
    labels.some((text) =>
      [...selectors, s.selector, s.name, s.label].some((t) => t && text && t.includes(text)),
    )
  )
    throw new InputError("Select prices independently of their values.")
  return { ...sumPrices(labels), boxes }
}

type PriceCheck = Pick<Assertion, "id" | "state" | "against" | "currency" | "strictTarget">

// Lives in one browser session, including scripts and the reviewer's follow-up.
// Replay reads each baseline anew. No numeric values are copied into the plan.
export class Prices {
  private readings = new Map<string, Price>()

  check(
    s: PriceCheck,
    text: string,
    reference?: { field: string; value: string },
  ): { ok: boolean; detail: string; priceProof?: PriceProof } {
    if (!priceStates.some((state) => state === s.state))
      throw new InputError("Use a price checkpoint for comparisons.")
    if ((s.state === "price") === !!s.against)
      throw new InputError(
        "Use price alone to record a baseline. To compare, supply against with an earlier price id.",
      )
    const base = s.against ? this.readings.get(s.against) : undefined
    if (s.against && !base)
      throw new InputError(
        "No price was recorded for that id at this width. Use an earlier price checkpoint.",
      )
    const expected = s.currency === undefined ? undefined : unit(s.currency)
    if (s.currency !== undefined && !expected)
      throw new InputError("Use a supported currency symbol or uppercase ISO currency code.")
    const supplied = reference && readPrice(reference.value)
    if (reference && (!supplied || s.state !== "price"))
      throw new InputError("Use state price with a reference field containing one amount and its currency.")
    const now = readPrice(text)
    if (!now) {
      if (s.strictTarget)
        return { ok: false, detail: "Expected one price with a currency. No unambiguous price was found." }
      throw new InputError(
        "Select just one visible price including its currency, with up to two decimals. Use strictTarget=true to require this exact field.",
      )
    }
    this.readings.set(s.id, now)
    const priceProof: PriceProof = { amount: decimal(now.value), currency: now.currency }
    if (base && s.against) {
      priceProof.comparison = {
        against: s.against,
        amount: decimal(base.value),
        currency: base.currency,
        relation: comparePrice(now, base),
      }
    }
    if (expected && now.currency !== expected)
      return { ok: false, priceProof, detail: `Observed ${now.display}. Expected currency ${s.currency}.` }
    if (reference && supplied) {
      const relation = comparePrice(now, supplied)
      // The reference is local test data. Report the browser reading and
      // the comparison without copying the source value to the report.
      priceProof.reference = { field: reference.field, relation }
      const meaning =
        relation === "equal"
          ? "The amount and currency matched the reference."
          : relation === "different-currency"
            ? "The reference uses a different currency."
            : "The displayed price was " + relation + " than the reference."
      return { ok: relation === "equal", priceProof, detail: `The page showed ${now.display}. ${meaning}` }
    }
    if (!base) return { ok: true, priceProof, detail: `The displayed price was ${now.display}.` }
    if (now.currency !== base.currency)
      return { ok: false, priceProof, detail: `The currency changed from ${base.display} to ${now.display}.` }
    const order = priceProof.comparison!.relation
    const wanted = s.state === "same-price" ? "equal" : s.state === "lower-price" ? "lower" : "higher"
    const change =
      order === "equal"
        ? `The price stayed at ${now.display}.`
        : `The price ${order === "lower" ? "fell" : "rose"} from ${base.display} to ${now.display}.`
    return {
      ok: order === wanted,
      priceProof,
      detail:
        change +
        (order === wanted
          ? ""
          : wanted === "equal"
            ? " Expected the same price."
            : ` Expected a ${wanted} price.`),
    }
  }
}
