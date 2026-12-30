import { z } from "zod"

// Model calls, isolated scripts and recordings share a vocabulary and a budget.
const short = z.string().trim().min(1).max(240)
const key = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const text = z.string().max(800)
const css = z
  .string()
  .min(1)
  .max(480)
  .refine((s) => !s.includes(">>"), "Use a plain CSS selector.")
export const target = z.strictObject({
  ref: z.number().int().positive().optional(),
  selector: css.optional(),
  role: z
    .enum([
      "button",
      "link",
      "textbox",
      "checkbox",
      "radio",
      "switch",
      "combobox",
      "listbox",
      "option",
      "heading",
      "dialog",
      "tab",
      "status",
      "menuitem",
      "slider",
      "spinbutton",
      "alert",
      "group",
      "row",
      "cell",
      "article",
      "list",
      "listitem",
      "table",
      "rowheader",
      "columnheader",
      "searchbox",
      "region",
      "navigation",
      "tabpanel",
    ])
    .optional(),
  name: short.optional(),
  label: short.optional(),
  nth: z.number().int().min(0).max(500).optional(),
})
const field = target.extend({ from: key.optional(), text: text.optional() })
const point = { id: key, title: short.optional(), expected: z.string().min(1).max(600).optional() }
const motion = {
  dx: z.number().min(-4000).max(4000).optional(),
  dy: z.number().min(-4000).max(4000).optional(),
}
export const keyboardKey = z.enum([
  "Tab",
  "Shift+Tab",
  "Escape",
  "Enter",
  "Space",
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Backspace",
  "Delete",
])
export const clockTime = /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/
export const priceStates = ["price", "same-price", "lower-price", "higher-price"] as const
const decimal = z.string().regex(/^\d{1,68}\.\d{2}$/)
const currency = z.string().regex(/^(?:[A-Z]{3}|[$£¥])$/u)
export const priceProofSchema = z.strictObject({
  amount: decimal,
  currency,
  reference: z
    .strictObject({
      field: key,
      relation: z.enum(["equal", "lower", "higher", "different-currency"]),
    })
    .optional(),
  comparison: z
    .strictObject({
      against: key,
      amount: decimal,
      currency,
      relation: z.enum(["equal", "lower", "higher", "different-currency"]),
    })
    .optional(),
})
export type PriceProof = z.infer<typeof priceProofSchema>
export const sumProofSchema = z.strictObject({
  currency,
  lines: z.array(decimal).min(1).max(100),
  sum: decimal,
  displayed: decimal,
})
export type SumProof = z.infer<typeof sumProofSchema>
export const listOrder = z
  .enum(["same", "any"])
  .describe("Use same when positions matter, any when only membership and duplicate counts matter.")
export type ListOrder = z.infer<typeof listOrder>
export const listProofSchema = z.strictObject({
  order: listOrder,
  initial: z.int().min(1),
  observed: z.int().nonnegative(),
  matched: z.int().nonnegative(),
  firstMissing: z.int().min(1).optional(),
  firstUnexpected: z.int().min(1).optional(),
  firstMoved: z.int().min(1).optional(),
})
export type ListProof = z.infer<typeof listProofSchema>
export const liveRuleSchema = z
  .strictObject({
    op: z.enum([
      "read-text",
      "same-text",
      "changed-text",
      "read-integer",
      "integer-change",
      "read-count",
      "count-change",
      "read-list",
      "same-list",
    ]),
    order: listOrder.optional(),
    equals: z
      .int()
      .min(-1000000000)
      .max(1000000000)
      .optional()
      .describe(
        "For read-integer or read-count only. Require a specific starting value explicitly stated by the user.",
      ),
    against: key.optional().describe("For comparisons, the earlier read checkpoint id at this width."),
    delta: z
      .number()
      .int()
      .min(-1000000000)
      .max(1000000000)
      .optional()
      .describe("For count-change or integer-change, the exact signed change. Zero means unchanged."),
  })
  .superRefine((rule, ctx) => {
    if (
      rule.equals !== undefined &&
      ((rule.op !== "read-integer" && rule.op !== "read-count") ||
        (rule.op === "read-count" && rule.equals < 0))
    )
      ctx.addIssue({
        code: "custom",
        message: "Only initial integers and nonnegative counts can specify equals.",
      })
    if ((rule.op === "same-list") !== (rule.order !== undefined))
      ctx.addIssue({ code: "custom", message: "Only same-list needs an explicit order of same or any." })
    if (rule.op.startsWith("read-") === !!rule.against)
      ctx.addIssue({
        code: "custom",
        message: "A read has no against. A comparison needs one earlier read id.",
      })
    if (rule.op.endsWith("-change") !== (rule.delta !== undefined))
      ctx.addIssue({
        code: "custom",
        message: "Only integer-change and count-change require a signed delta.",
      })
  })
export type LiveRule = z.infer<typeof liveRuleSchema>
export const orderProofSchema = z.strictObject({
  kind: z.literal("reversed-responses"),
  outcome: z.enum(["reordered", "cancelled", "ambiguous", "interrupted", "no-first", "no-second"]),
  firstStatus: z.number().int().min(100).max(599).optional(),
  secondStatus: z.number().int().min(100).max(599).optional(),
  heldMs: z.number().int().nonnegative().optional(),
  newerMatched: z.boolean().optional(),
})
export type OrderProof = z.infer<typeof orderProofSchema>
const publicInput = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}]+$/u)
export const actionSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("look"), offset: z.number().int().min(0).max(5000).optional() }),
  target.extend({ op: z.literal("click") }),
  target.extend({ op: z.literal("download"), id: key }),
  target.extend({
    op: z.literal("live"),
    ...point,
    part: z
      .strictObject({
        separator: z.enum(["|", "·", "•", ";", "‧", "∙", "¦"]),
        index: z.int().min(0).max(19),
      })
      .optional()
      .describe(
        "For text or integer only. Select one field in a visibly separated line by its literal divider and zero-based index.",
      ),
  }),
  target.pick({ selector: true, role: true }).extend({ op: z.literal("match_api"), ...point }),
  target.extend({ op: z.literal("focus") }),
  target.extend({ op: z.literal("hover") }),
  z.strictObject({
    op: z.literal("click_text"),
    text: short.optional(),
    from: key.optional(),
    exact: z.boolean().optional(),
    nth: target.shape.nth,
  }),
  field.extend({ op: z.literal("fill") }),
  field.extend({ op: z.literal("type"), replace: z.boolean().optional() }),
  z.strictObject({ op: z.literal("fill_form"), fields: z.array(field).min(1).max(24) }),
  target.extend({ op: z.literal("press"), key: keyboardKey }),
  target.extend({
    op: z.literal("select"),
    option: short.optional(),
    from: key.optional(),
    by: z.enum(["label", "value"]).optional(),
  }),
  target.extend({ op: z.literal("wheel"), ...motion }),
  target.extend({ op: z.literal("drag"), ...motion }),
  target.extend({ op: z.literal("wait"), ms: z.number().int().min(0).max(6000).optional() }),
  z.strictObject({ op: z.literal("back") }),
  z.strictObject({ op: z.literal("reset") }),
  z.strictObject({ op: z.literal("reload") }),
  z.strictObject({ op: z.literal("fresh_guest") }),
  z.strictObject({ op: z.literal("guest_tab"), tab: z.enum(["original", "second"]) }),
  target.extend({
    op: z.literal("overlap"),
    ...point,
    first: publicInput,
    second: publicInput,
    method: z.enum(["fill", "select"]).optional(),
    result: target.omit({ ref: true }).extend({
      state: z.enum(["text", "contains", "value", "selected"]),
      text: short,
      caseSensitive: z.boolean().optional(),
    }),
  }),
  z.strictObject({
    op: z.literal("watch_reload"),
    ...point,
    text: short,
    ms: z.number().int().min(100).max(3000).optional(),
  }),
  target.extend({
    op: z.literal("checkpoint"),
    ...point,
    state: z.enum([
      "visible",
      "hidden",
      "enabled",
      "disabled",
      "focused",
      "focus-within",
      "unfocused",
      "unobstructed",
      "checked",
      "unchecked",
      "expanded",
      "collapsed",
      "active",
      "inactive",
      "invalid",
      "valid",
      "contains",
      "excludes",
      "clock-time",
      ...priceStates,
      "price-sum",
      "has-text",
      "text",
      "blocking-message",
      "digits",
      "value",
      "different-value",
      "selected",
      "accessible-name",
      "count",
      "empty",
      "nonempty",
    ]),
    text: text.optional(),
    from: key.optional(),
    caseSensitive: z.boolean().optional(),
    strictTarget: z.boolean().optional(),
    failureText: z.string().trim().min(1).max(300).optional(),
    linePrices: z
      .union([
        css,
        z
          .array(z.union([css, z.number().int().positive()]))
          .min(1)
          .max(100),
      ])
      .optional()
      .describe(
        "Only for price-sum. Select one extended price per line with one CSS selector or a list of price refs. Exclude the summary and total.",
      ),
    against: key.optional(),
    currency: z.string().trim().min(1).max(3).optional(),
  }),
  z.strictObject({
    op: z.literal("audit"),
    ...point,
    probe: z.enum([
      "render",
      "layout",
      "accessibility",
      "hit-test",
      "keyboard",
      "health",
      "same-document",
      "explore",
    ]),
  }),
  target.extend({
    op: z.literal("observe"),
    ...point,
    impact: z.string().trim().min(1).max(300),
    actual: z.string().trim().min(1).max(900),
  }),
])
export type Action = z.infer<typeof actionSchema>
export function stepCost(a: Action) {
  return a.op === "fill_form" ? a.fields.length * 2 : a.op === "overlap" ? 3 : 1
}
export type Target = z.infer<typeof target>
export type Assertion = Extract<Action, { op: "checkpoint" }>
export const descriptions: Record<Action["op"], string> = {
  match_api: "Compare one visible text label per entry with a planned API list. Only for a saved recording.",
  live: 'Measure a planned live checkpoint by id. Use a stable target independent of its value. For text or integer select one field. If a line contains multiple fields separated by a divider, use part, for example {"separator":"|","index":0} for the first field. For a count or list use a selector or role for all matching visible rows without name, nth or ref. For a list select one text label per entry. The runner compares fresh values at this width.',
  download:
    "Click the single export control for a planned download id. All comparisons for that file run together. Give one planned id and the triggering control. Do not first click or repeat that export.",
  overlap:
    "Test a late reply on one guest input. Give its ref or locator, first and second (different, public strings), and result with a separate stable locator, comparison state and expected text. Chrome holds the first read until the next reply finishes. Only same-origin GET fetch/XHR with matching query values. Default fill, or select by option value. The runner performs both changes and the assertion for this id in one call. Do not pre-fill the first value.",
  look: "Inspect visible text, headings, focus and numbered controls. Use offset to read more controls.",
  click: "Click one control by ref, exact role and name, label or CSS selector. nth is zero-based.",
  click_text:
    "Click visible text. Use text or from with a saved field name. Ignores hidden and zero-size matches. Exact by default.",
  focus: "Focus a control without activating it.",
  hover: "Hover the pointer over a control.",
  type: "Type text with keyboard events. Replaces the field with select-all by default. Set replace=false to append.",
  fill: "Replace a field using text (including empty string) OR a fixture alias from. Use aliases for personal data.",
  fill_form:
    "Fill several fields by ref, label or selector, pressing Tab after each field. Each field consumes two steps including Tab.",
  press:
    "Press one key on the focused element, or on the specified target. Supports Tab, Escape, Enter, Space and arrows.",
  select:
    "Choose a native select option by label or value. Supply option for public text or from with a saved field name for a private option.",
  drag: "Drag from the center of the target by relative dx, dy pixels.",
  wheel: "Scroll by dx, dy pixels over the target or over the viewport.",
  wait: "Wait for a visible control, or for ms (up to 6000).",
  back: "Navigate back within the test session.",
  reset:
    "Return to the configured entry page. May leave the current document intact. Use reload to test refresh.",
  reload:
    "Refresh the current URL in the same browser session. Preserves the route, cookies and storage. Unavailable for submitting tests or after a form POST.",
  fresh_guest:
    "Revisit first-visit state once, after all same-session checks. The current guest already starts fresh. This discards the session and refs, reopens the entry page with empty storage and disables writes. Never use for setup, persistence, retrying a submission or repeating a write.",
  guest_tab:
    "Switch to original or second in one guest session. First use of second opens the current site address in one new tab. They share cookies and local storage, with separate page state and session storage. Later switches neither reload nor repeat actions. Inspect fresh refs after switching.",
  watch_reload:
    "Reload once and measure that a single short phrase stays off screen throughout the load. This is a checkpoint. Pass an id and exact public text from one visible text node. Samples main-document animation frames from startup through ms after settling (100–3000, default 600). Verify the destination separately. No submissions or form POSTs.",
  checkpoint:
    "With state price, use from to compare the displayed amount and currency against a named reference field. Omit from for a baseline reading. " +
    "To check arithmetic use price-sum on the displayed total, with linePrices as a list of refs for the visible line amounts or one CSS selector matching them all. " +
    "Use text for the message inside an alert or status region and accessible-name for a control's computed name. Omit the comparison operand to capture the words for review. " +
    "Use digits on a text field with text or from when a mask may insert spaces, slashes, dots or hyphens but must preserve every digit, including leading zeroes. Use value for exact formatting. " +
    "State value requires equality. For a nonempty field that must differ from a supplied field use different-value with from. A failed equality assertion is a failure, never proof of a successful difference. " +
    "For a known success control use visible with that target and optional failureText for an exact public error. If you have only an explicit blocking error use blocking-message with the planned id, the error target and its exact short public text. An absent error never proves success. " +
    "Measure a planned id against the actual page. Use state and a target, plus text or from for comparisons. For tab, filter or link selection use active or inactive on a control exposing aria-selected, aria-pressed or aria-current. No text. For a native select use selected with text or from to match the chosen option. For dynamic content, clock-time finds a valid H:MM or HH:MM and has-text requires non-blank visible text. Both need a specific element and no comparison text. For prices use state price on a single price including currency. Compare to an earlier price with lower-price, higher-price or same-price and against set to that checkpoint id. Optional currency accepts an ISO code or symbol. Price checks never take text. contains and excludes match phrases ignoring case by default. text matches exactly. Inspect the actual wording first. If a phrase appears elsewhere, use strictTarget=true only when this specific target is required. For extra checks include title and expected.",
  audit:
    "Run an instrumented probe on the current state under a checkpoint id. Use same-document after the flow to check for page reloads since entry. The optional offline explore probe uses Bombadil.",
  observe:
    "Only for a separate, unplanned quality issue with a new id. Record a user-facing problem with observed impact on a specific task, decision or access need. Omit cosmetic preferences. Include the affected control’s ref or locator, if any, to highlight it in the screenshot. This cannot produce a pass.",
}
