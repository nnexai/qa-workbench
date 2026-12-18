import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { authDir, config, moduleDir } from "./local.ts"
import { askPi, choice, redact } from "./pi.ts"
import {
  InputError,
  httpUrl,
  profileSchema,
  requestSchema,
  visibleRole,
  type Check,
  type Config,
  type Environment,
  type Plan,
  type Profile,
  type Request,
  type Recipe,
} from "./model.ts"

export const sampleRequest = "test sample for form validation, keyboard navigation and mobile layout"
const base = (id: string, title: string, description: string): Check => ({
  id,
  title,
  effect: "inspect",
  instructions: [description],
  required: [id],
})
const standard = [
  base(
    "render",
    "Page readiness",
    "Open a clean browser and check that the requested page renders visible content.",
  ),
  base(
    "layout",
    "Horizontal overflow",
    "Compare document width with the viewport after fonts and layout settle.",
  ),
  base(
    "accessibility",
    "Accessibility scan",
    "Run axe on the visible page and separate violations from incomplete rules.",
  ),
  base(
    "hit-test",
    "Pointer targets",
    "Sample visible controls at nine inset points and record intercepted hits.",
  ),
  base(
    "keyboard",
    "Keyboard navigation",
    "Use Tab and Shift+Tab in an isolated session and check where focus lands.",
  ),
  base(
    "health",
    "Browser errors",
    "Count uncaught script errors and failed HTTP responses during initial rendering.",
  ),
]
export const genericIds = standard.map((c) => c.id)
const sampleChecks: Check[] = [
  {
    id: "validation",
    title: "Empty title prevents saving",
    effect: "interact",
    required: ["valid", "empty"],
    instructions: [
      "Open a new draft and fill in the title.",
      "Clear the title, leave the field and inspect Save.",
    ],
  },
  {
    id: "dialog",
    title: "Dialog access and focus",
    effect: "interact",
    required: ["name", "escape"],
    instructions: [
      "Focus Preferences and press Enter.",
      "Check the selector name, then press Tab, Shift+Tab and Escape.",
      "Verify the dialog closes and focus returns.",
    ],
  },
  {
    ...base(
      "explore",
      "Explore draft validity",
      "Run a short, local Bombadil exploration of the approved toggle action.",
    ),
    effect: "interact",
  },
]
const keywords: Record<string, string[]> = {
  render: ["render", "load", "smoke", "readiness", "opens", "loads"],
  accessibility: ["accessibility", "accessible", "axe", "a11y", "wcag", "labels"],
  layout: ["layout", "responsive", "overflow", "narrow", "desktop", "mobile", "small screen", "width"],
  "hit-test": [
    "hit test",
    "hit-test",
    "overlap",
    "overlaps",
    "occlusion",
    "click targets",
    "pointer",
    "mobile",
  ],
  keyboard: ["keyboard", "focus", "tab", "tabbing"],
  health: ["console", "errors", "exceptions", "http", "health", "network"],
  validation: ["validation", "title", "save", "forms", "form", "draft", "invalid", "empty"],
  dialog: ["keyboard", "dialog", "modal", "preferences", "escape", "focus"],
  explore: ["bombadil", "exploration", "explore"],
}
export type Resolved = { env: Environment; profile: Profile; fixtureApp?: "sample" | "control" }
const isSample = (s: string): s is "sample" | "control" => s === "sample" || s === "control"
function sampleProfile() {
  // A non-routable synthetic origin is never navigated. The worker opens the bundled file.
  return profileSchema.parse({
    url: "http://localhost",
    description: "Offline editor with seeded checks",
    fixtures: { draft: { title: "Field notes" } },
    fixture: "draft",
    widths: [320, 1024],
    screenshots: true,
    allowModels: true,
  })
}
function fromRecipe(id: string, r: Recipe): Check {
  return {
    id,
    title: r.title,
    effect: r.effect,
    instructions: r.instructions.length
      ? r.instructions
      : (r.steps ?? []).map((step) => {
          switch (step.op) {
            case "expect":
              return step.title
            case "audit":
              return step.title
            case "click":
              return "Activate the configured control."
            case "press":
              return `Press ${step.key}.`
            case "wait":
              return "Wait for the next control to appear."
            case "fill":
              return "Enter the configured fixture value."
          }
        }),
    required: r.required ?? r.steps!.flatMap((step) => ("id" in step ? [step.id] : [])),
  }
}
export function resolve(target: string, cfg = config()): Resolved {
  const builtin = isSample(target)
  const adHoc = httpUrl.safeParse(target).success
  const profile = builtin
    ? sampleProfile()
    : adHoc
      ? profileSchema.parse({ url: target })
      : cfg.environments[target]
  if (!profile || !(builtin || adHoc || Object.hasOwn(cfg.environments, target)))
    throw new InputError(`Unknown environment “${target}”. Add it in Environments or paste an HTTP(S) URL.`)
  const recipes = Object.entries(profile.recipes).map(([id, r]) => fromRecipe(id, r))
  if (
    recipes.some(
      (c) => genericIds.includes(c.id) || c.id === "assertions" || sampleChecks.some((s) => s.id === c.id),
    )
  )
    throw new InputError("Rename any custom recipes that reuse built-in check IDs.")
  const env: Environment = {
    name: target,
    builtin,
    host: builtin ? "Offline" : new URL(profile.url).host,
    description: builtin
      ? target === "sample"
        ? "Editor with planted defects"
        : "Corrected editor"
      : profile.description,
    widths: profile.widths,
    locale: profile.locale,
    timezone: profile.timezone,
    fixtures: Object.keys(profile.fixtures),
    accounts: Object.keys(profile.accounts),
    defaultFixture: profile.fixture,
    journeys: recipes.map((c) => c.id),
    checks: [...recipes, ...(builtin ? sampleChecks : []), ...standard],
    screenshots: profile.screenshots,
    allowModels: profile.allowModels,
  }
  return { env, profile, fixtureApp: builtin ? target : undefined }
}
export function environments(cfg = config()): Environment[] {
  return [...Object.keys(cfg.environments).filter((k) => !isSample(k)), "sample", "control"].map(
    (name) => resolve(name, cfg).env,
  )
}
export function parse(input: unknown): Request {
  if (typeof input !== "string") return requestSchema.parse(input)
  const s = input.trim()
  if (s.startsWith("{")) return requestSchema.parse(JSON.parse(s))
  const match = s.match(/^(?:test\s+)?(\S+)(?:\s+(?:for\s+)?([\s\S]+))?$/i)
  if (!match) throw new InputError("Describe a test or paste a URL.")
  const [, target, goal] = match
  return requestSchema.parse({
    target,
    goal: !goal || goal.toLowerCase() === "for" ? "Page health, layout and accessibility" : goal,
  })
}
export function revision(resolved: Resolved, checks: Check[]) {
  const { profile, fixtureApp } = resolved
  const hash = createHash("sha256").update(JSON.stringify([1, fixtureApp, profile, checks]))
  for (const c of checks) {
    const file = profile.recipes[c.id]?.module
    if (file) {
      const path = join(moduleDir, file)
      if (!existsSync(path)) throw new InputError(`The local recipe for ${c.id} is missing.`)
      hash.update(readFileSync(path))
    }
  }
  return hash.digest("hex").slice(0, 20)
}
function normalize(s: string) {
  return (
    " " +
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim() +
    " "
  )
}
// A quoted UI label must never become an action keyword. Accept only complete visibility requests.
function visibleAssertions(goal: string): Request["assertions"] {
  const assertions: NonNullable<Request["assertions"]> = []
  let remainder = goal.trim()
  const clause =
    /^(?:(?:check(?: for)?|verify|find|expect|there is)\s+)?(?:(?:a|an|the)\s+)?(?:visible\s+)?(text|shows?|contains?|button|heading|link|textbox|checkbox|combobox|tab)\s+(?:(?:named|called)\s+)?(?:"([^"\n]+)"|“([^”\n]+)”|'([^'\n]+)')/i
  while (remainder) {
    const m = remainder.match(clause)
    if (!m) return
    const name = (m[2] || m[3] || m[4])!.trim()
    const role = visibleRole.safeParse(m[1]!.toLowerCase())
    if (!name || name.length > 200 || assertions.length >= 10)
      throw new InputError("Use up to ten quoted labels of 1–200 characters each.")
    if (role.success)
      assertions.push({ title: `Visible ${role.data} named “${name}”`, role: role.data, name })
    else assertions.push({ title: `Visible text “${name}”`, selector: "body", text: name })
    remainder = remainder.slice(m[0].length).trim()
    if (!remainder || remainder === ".") return assertions
    const separator = remainder.match(/^(?:,\s*(?:and\s+)?|and\s+)/i)
    if (!separator) return
    remainder = remainder.slice(separator[0].length).trim()
  }
}
function infer(req: Request, res: Resolved) {
  if (/["“”]|(?:^|\s)'[^']+'/u.test(req.goal)) return []
  const words = normalize(req.goal)
  const comparable = (s: string) =>
    normalize(s)
      .trim()
      .replace(/^(?:check|verify|test) /, "")
  const exact = res.env.checks.filter(
    (c) =>
      res.env.journeys.includes(c.id) && comparable(c.title) && comparable(c.title) === comparable(req.goal),
  )
  if (exact.length === 1) return [exact[0]!.id]
  const all = /^(?:full |deep |quick )?(?:page )?(?:scan|audit|check|test|checks|smoke test)$/.test(
    words.trim(),
  )
  if (all)
    return [
      "render",
      "layout",
      "accessibility",
      "hit-test",
      "keyboard",
      "health",
      ...(res.fixtureApp ? ["validation", "dialog"] : []),
    ]
  return res.env.checks
    .filter((c) =>
      [c.id, ...(res.profile.recipes[c.id]?.keywords ?? keywords[c.id] ?? [])].some(
        (term) => !!normalize(term).trim() && words.includes(normalize(term)),
      ),
    )
    .map((c) => c.id)
}
export async function plan(input: unknown, cfg: Config = config(), signal?: AbortSignal): Promise<Plan> {
  const req = parse(input)
  if (!req.checks && !req.assertions?.length) {
    const inferred = visibleAssertions(req.goal)
    if (inferred) req.assertions = inferred
  }
  const res = resolve(req.target, cfg)
  const { profile, env } = res
  const warnings: string[] = []
  const coverageGaps: string[] = []
  let source: Plan["source"] = req.checks ? "explicit" : "rules"
  let ids = req.checks ?? (req.assertions?.length ? [] : infer(req, res))
  const models = req.usePi ? cfg.models : {}
  if (req.usePi && (!profile.allowModels || !Object.keys(models).length))
    throw new InputError("Pi needs an enabled environment and at least one configured role.")
  if (!req.checks && !req.assertions?.length && models.planner) {
    const options = env.checks
      .filter((c) => c.effect !== "commit")
      .map((c) => ({ id: c.id, title: redact(c.title) }))
    const suggested = await askPi("planner", models, { goal: redact(req.goal), options }, choice, signal)
    if (suggested.checks.some((id) => !options.some((o) => o.id === id)))
      throw new InputError("The planner chose an unavailable check. Select checks manually.")
    ids = [...new Set(suggested.checks)]
    coverageGaps.push(...suggested.gaps.map(redact))
    source = "pi"
  }
  if (!ids.length && !req.assertions?.length) {
    ids = ["render", "layout", "accessibility", "health"]
    coverageGaps.push("No matching journey. These page checks cannot establish the requested behavior.")
  }
  if (new Set(ids).size !== ids.length) throw new InputError("Checks must be unique.")
  const checks = ids.map((id) => {
    const check = env.checks.find((c) => c.id === id)
    if (!check) throw new InputError(`Check “${id}” is unavailable on this environment.`)
    return check
  })
  if (req.assertions?.length)
    checks.push({
      id: "assertions",
      effect: "inspect",
      title: "Page assertions",
      instructions: ["Verify the supplied selectors and expected text on the loaded page."],
      required: req.assertions.map((_, i) => "assert-" + (i + 1)),
    })
  const effect = checks.some((c) => c.effect === "commit")
    ? "commit"
    : checks.some((c) => c.effect === "interact")
      ? "interact"
      : "inspect"
  const recipes = checks.map((c) => profile.recipes[c.id]).filter((r): r is Recipe => !!r)
  const defaults = recipes.flatMap((r) => (r.fixture ? [r.fixture] : []))
  if (!req.fixture && new Set(defaults).size > 1)
    throw new InputError("Select one fixture or split the request into two tests.")
  const fixture = req.fixture || defaults[0] || profile.fixture
  if (fixture && !Object.hasOwn(profile.fixtures, fixture))
    throw new InputError("Unknown fixture for this environment.")
  if (
    req.account &&
    (!Object.hasOwn(profile.accounts, req.account) ||
      !existsSync(join(authDir, profile.accounts[req.account]!)))
  )
    throw new InputError("The requested account has no saved browser state here.")
  for (const recipe of recipes)
    for (const step of recipe.steps ?? []) {
      if ("from" in step && step.from && (!fixture || !Object.hasOwn(profile.fixtures[fixture]!, step.from)))
        throw new InputError(`The chosen fixture needs a value for “${step.from}”.`)
    }
  const widths = req.widths ?? (recipes.length === 1 ? recipes[0]?.widths : undefined) ?? env.widths
  if (req.account && !profile.accountReady && effect !== "inspect")
    throw new InputError(
      "Set accountReady on this environment to verify the selected login before interacting.",
    )
  if (effect === "commit") {
    if (profile.commitOrigins?.length)
      warnings.push(
        "Approved HTTPS destinations for this submission: " + profile.commitOrigins.join(", ") + ".",
      )
    if (profile.pauseRedirects)
      warnings.push("An unfamiliar HTTPS redirect will pause for approval for 60 seconds.")
    if (checks.length !== 1 || widths.length !== 1)
      throw new InputError(
        "A submitting journey must run alone at one width. Choose one check and one width.",
      )
    warnings.push(
      "This journey can submit a transaction. One execution, no automatic retries. Replaying requires fresh approval.",
    )
  }
  if (source === "rules" && !req.assertions?.length && !coverageGaps.length)
    warnings.push("Matched by name and keywords. The verdict covers only the listed checks.")
  if (!res.fixtureApp && effect === "inspect")
    warnings.push("Observation only. Same-origin reads are allowed. Blocked requests are reported.")
  if (req.usePi)
    warnings.push(
      "Configured roles may send the goal and selected check descriptions or outcomes to your model provider.",
    )
  if (req.account && !profile.accountReady)
    coverageGaps.push(
      "No signed-in state marker configured. Add accountReady to confirm that the selected identity is active.",
    )
  if (req.account)
    warnings.push("Uses your selected local browser state. Screenshots are disabled for signed-in runs.")
  return {
    version: 1,
    request: req,
    target: req.target,
    destination: res.fixtureApp ? "Offline example" : new URL(profile.url).origin,
    goal: req.goal,
    checks,
    widths,
    effect,
    locale: env.locale,
    timezone: env.timezone,
    screenshots: env.screenshots && !req.account,
    warnings,
    coverageGaps,
    source,
    fixture,
    account: req.account,
    models,
    revision: revision(res, checks),
  }
}
export function frozen(p: Plan): Request {
  if (p.coverageGaps.length)
    throw new InputError("Resolve the coverage gaps before saving this plan as a regression.")
  const ids = p.checks.filter((c) => c.id !== "assertions").map((c) => c.id)
  return requestSchema.parse({
    ...p.request,
    checks: ids.length ? ids : undefined,
    widths: p.widths,
    fixture: p.fixture,
    usePi: false,
  })
}
