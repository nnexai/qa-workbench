import type { Action, Target } from "./actions.ts"
import type { Aim, Recording, Request } from "./model.ts"
import { privateField, privateValue, riskyControl } from "./sensitive.ts"

// A journey is a small, readable subset of a browser recording. It compiles
// to that format, so saving, replay, evidence and deployment checks stay the
// same. Shared by the web builder and the server. Keep it free of Node code.
export const kinds = {
  button: "Button",
  link: "Link",
  tab: "Tab",
  menuitem: "Menu item",
  checkbox: "Checkbox",
  radio: "Radio button",
  switch: "Switch",
  option: "List option",
  field: "Field",
  heading: "Heading",
  dialog: "Dialog",
  text: "Text",
} as const
export type Kind = keyof typeof kinds
export const clickable = [
  "button", "link", "tab", "menuitem", "checkbox", "radio", "switch", "option", "text",
] as const satisfies Kind[]
export const focusable = [
  "button", "link", "field", "tab", "menuitem", "checkbox", "radio", "switch",
] as const satisfies Kind[]
export const checkable = [
  "button", "link", "field", "heading", "tab", "menuitem", "checkbox", "radio", "switch", "option", "dialog",
] as const satisfies Kind[]
export const states = {
  visible: "is shown",
  hidden: "is not shown",
  enabled: "is enabled",
  disabled: "is disabled",
  checked: "is checked",
  unchecked: "is not checked",
  active: "is selected",
  inactive: "is not selected",
  expanded: "is expanded",
  collapsed: "is collapsed",
  focused: "has keyboard focus",
} as const
export type State = keyof typeof states
export function statesFor(kind: Kind): State[] {
  const list: State[] = ["visible", "hidden"]
  if (kind === "heading" || kind === "dialog") return list
  if (kind !== "link") list.push("enabled", "disabled")
  if (["checkbox", "radio", "switch"].includes(kind)) list.push("checked", "unchecked")
  if (["tab", "button", "link", "option"].includes(kind)) list.push("active", "inactive")
  if (["button", "link", "menuitem"].includes(kind)) list.push("expanded", "collapsed")
  if (kind !== "option") list.push("focused")
  return list
}
export const keys = [
  "Tab", "Shift+Tab", "Enter", "Space", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageDown", "PageUp", "Backspace", "Delete",
] as const
export type Key = (typeof keys)[number]

// match is one-based, as people count. Omit it when the name is unique.
export type Step =
  | { do: "click" | "hover" | "focus"; kind: Kind; name: string; match?: number }
  | { do: "fill"; name: string; text: string; match?: number }
  | { do: "choose"; name: string; text: string; match?: number }
  | { do: "press"; key: Key; times: number }
  | { do: "reload" | "back" }
  | { do: "see" | "miss"; text: string }
  | { do: "item"; kind: Kind; name: string; state: State; match?: number }
  | { do: "value" | "selected"; name: string; text: string; match?: number }
  | { do: "fits" | "axe" }
export type Do = Step["do"]
export const actionNames = {
  click: "Click",
  fill: "Fill a field",
  choose: "Choose from a dropdown",
  press: "Press a key",
  hover: "Point at something",
  focus: "Move focus to a control",
  reload: "Reload the page",
  back: "Go back",
} as const
export const checkNames = {
  see: "Text is shown",
  miss: "Text is not shown",
  item: "State of a control or heading",
  value: "Field contains a value",
  selected: "Dropdown shows an option",
  fits: "Page fits the screen",
  axe: "No accessibility violations",
} as const
export const isCheck = (step: Step) => Object.hasOwn(checkNames, step.do)

export type Journey = {
  site: string
  goal: string
  widths: number[]
  account?: string
  screenshots: boolean
  steps: Step[]
}
export const stepLimit = 40
export const textLimit = 200
// A deployed page can render its result a moment after the click settles.
export const checkWait = 5000

const quote = (s: string) => "“" + s + "”"
const place = (n?: number) => (n ? " (match " + n + ")" : "")
const noun = (kind: Kind) => (kind === "text" ? "the text" : "the " + kinds[kind].toLowerCase())
export function sentence(step: Step): string {
  switch (step.do) {
    case "click":
      return "Click " + noun(step.kind) + " " + quote(step.name) + place(step.match)
    case "hover":
      return "Point at " + noun(step.kind) + " " + quote(step.name) + place(step.match)
    case "focus":
      return "Move focus to " + noun(step.kind) + " " + quote(step.name) + place(step.match)
    case "fill":
      return step.text
        ? "Fill " + quote(step.name) + place(step.match) + " with " + quote(step.text)
        : "Clear " + quote(step.name) + place(step.match)
    case "choose":
      return "Choose " + quote(step.text) + " in " + quote(step.name) + place(step.match)
    case "press":
      return "Press " + step.key + (step.times > 1 ? " " + step.times + " times" : "")
    case "reload":
      return "Reload the page"
    case "back":
      return "Go back"
    case "see":
      return "The text " + quote(step.text) + " is shown"
    case "miss":
      return "The text " + quote(step.text) + " is not shown"
    case "item":
      return kinds[step.kind] + " " + quote(step.name) + place(step.match) + " " + states[step.state]
    case "value":
      return step.text
        ? "Field " + quote(step.name) + place(step.match) + " contains exactly " + quote(step.text)
        : "Field " + quote(step.name) + place(step.match) + " is empty"
    case "selected":
      return "Dropdown " + quote(step.name) + place(step.match) + " shows " + quote(step.text)
    case "fits":
      return "The page fits the screen without sideways scrolling"
    case "axe":
      return "The accessibility scan finds no violations"
  }
}

function locate(kind: Kind | "dropdown", name: string, match?: number): Target {
  const nth = match ? { nth: match - 1 } : {}
  if (kind === "field" || kind === "dropdown") return { label: name, ...nth }
  return kind === "text" ? { name, ...nth } : { role: kind, name, ...nth }
}
function check(step: Step, id: string): Action | undefined {
  switch (step.do) {
    case "see":
    case "miss":
      return { op: "checkpoint", id, state: step.do === "see" ? "contains" : "excludes", text: step.text }
    case "item":
      // Judge this exact control, even if the same words appear elsewhere.
      return {
        op: "checkpoint", id, state: step.state, strictTarget: true,
        ...locate(step.kind, step.name, step.match),
      }
    case "value":
      return {
        op: "checkpoint", id, ...locate("field", step.name, step.match),
        ...(step.text ? { state: "value", text: step.text } : { state: "empty" }),
      }
    case "selected":
      return {
        op: "checkpoint", id, state: "selected", text: step.text, ...locate("dropdown", step.name, step.match),
      }
    case "fits":
      return { op: "audit", id, probe: "layout" }
    case "axe":
      return { op: "audit", id, probe: "accessibility" }
  }
}
function act(step: Step): Action[] {
  switch (step.do) {
    case "click":
      return step.kind === "text"
        ? [{ op: "click_text", text: step.name, ...(step.match ? { nth: step.match - 1 } : {}) }]
        : [{ op: "click", ...locate(step.kind, step.name, step.match) }]
    case "hover":
    case "focus":
      return [{ op: step.do, ...locate(step.kind, step.name, step.match) }]
    case "fill":
      return [{ op: "fill", text: step.text, ...locate("field", step.name, step.match) }]
    case "choose":
      return [{ op: "select", option: step.text, ...locate("dropdown", step.name, step.match) }]
    case "press":
      return Array.from({ length: step.times }, () => ({ op: "press", key: step.key }))
    case "reload":
    case "back":
      return [{ op: step.do }]
    default:
      return []
  }
}
export function compile(steps: Step[]) {
  const actions: Action[] = []
  const checkpoints: Aim[] = []
  /** The step that each action belongs to. */
  const owners: number[] = []
  for (const [index, step] of steps.entries()) {
    const id = "check-" + (checkpoints.length + 1)
    const measured = check(step, id)
    if (measured) checkpoints.push({ id, title: sentence(step).slice(0, 240), expected: sentence(step) + "." })
    for (const action of measured ? [measured] : act(step)) {
      actions.push(action)
      owners.push(index)
    }
  }
  return { actions, checkpoints, owners }
}
export function journeyRequest(journey: Journey) {
  const { actions, checkpoints } = compile(journey.steps)
  return {
    target: journey.site,
    goal: journey.goal,
    widths: journey.widths,
    account: journey.account,
    screenshots: journey.screenshots,
    recording: { actions, checkpoints, waitMs: checkWait } satisfies Recording,
    environmentData: false,
    usePi: false,
  }
}

// Re-open only what this builder can express in full. Anything else, such as
// guards from an agent recording, would be lost silently on the next save.
function read(a: Action): Step | undefined {
  const t = a as Target
  const match = t.nth === undefined ? {} : { match: t.nth + 1 }
  const kind = t.label ? "field" : ((t.role ?? "text") as Kind)
  if (!Object.hasOwn(kinds, kind)) return
  const name = t.label ?? t.name ?? ""
  switch (a.op) {
    case "click":
    case "hover":
    case "focus":
      return { do: a.op, kind, name, ...match }
    case "click_text":
      return { do: "click", kind: "text", name: a.text ?? "", ...match }
    case "fill":
      return { do: "fill", name, text: a.text ?? "", ...match }
    case "select":
      return { do: "choose", name, text: a.option ?? "", ...match }
    case "press":
      return { do: "press", key: a.key, times: 1 }
    case "reload":
    case "back":
      return { do: a.op }
    case "audit":
      return a.probe === "layout" ? { do: "fits" } : { do: "axe" }
    case "checkpoint":
      if (a.state === "contains") return { do: "see", text: a.text ?? "" }
      if (a.state === "excludes") return { do: "miss", text: a.text ?? "" }
      if (a.state === "value" || a.state === "empty") return { do: "value", name, text: a.text ?? "", ...match }
      if (a.state === "selected") return { do: "selected", name, text: a.text ?? "", ...match }
      return { do: "item", kind, name, state: a.state as State, ...match }
  }
}
function same(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return a === b
  const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined)
  const [left, right] = [keys(a), keys(b)]
  return (
    left.length === right.length &&
    left.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  )
}
export function fromRequest(request: Request): Journey | undefined {
  const { recording, probes, assertions, skills, fixture, readPaths, agentPlan } = request
  if (!recording || probes || assertions || skills || fixture || readPaths || agentPlan) return
  const steps: Step[] = []
  for (const action of recording.actions) {
    const step = read(action)
    if (!step) return
    const last = steps.at(-1)
    if (step.do === "press" && last?.do === "press" && last.key === step.key && last.times < 20) last.times++
    else steps.push(step)
  }
  const journey: Journey = {
    site: request.target,
    goal: request.goal,
    widths: request.widths ?? [],
    account: request.account,
    screenshots: request.screenshots !== false,
    steps,
  }
  if (!problems(journey).length && same(journeyRequest(journey).recording, recording)) return journey
}

/** Say why a step could not run, in terms of what the editor can change. */
export function explainStop(text: string) {
  if (/multiple visible matches|matched more than one/i.test(text))
    return "Several matches on the page. Choose which one under More options."
  if (/did not appear|not visible/i.test(text))
    return "Nothing with this name is visible. Check the spelling, the type and the screen size."
  if (/sensitive action/i.test(text)) return "This control may pay, send or delete something. Journeys stop before it."
  return text.replace(/ (?:No result was recorded|Use a ref.*|Supply a specific ref|Inspect the live.*)\.?$/, "")
}

export type Problem = { step?: number; field?: string; text: string }
const blank = (s: string) => !s.trim()
export function stepProblem(step: Step): Omit<Problem, "step"> | undefined {
  const at = (field: string, text: string) => ({ field, text })
  if ("name" in step) {
    if (blank(step.name)) return at("name", "Enter the name shown on the page.")
    if (step.do === "click" && riskyControl(step.name))
      return at("name", "Journeys can't pay, order, send, delete, subscribe or sign out. Stop before this control.")
    if ((step.do === "fill" || step.do === "value") && privateField(step.name))
      return at("name", "Journeys can't read or fill passwords, codes or payment details.")
  }
  if ("text" in step) {
    if (step.do !== "fill" && step.do !== "value" && blank(step.text))
      return at("text", step.do === "see" || step.do === "miss" ? "Enter the text to look for." : "Enter the option.")
    const secret = privateValue(step.text)
    if (secret) return at("text", secret)
  }
  for (const field of ["name", "text"] as const) {
    const value = (step as Record<string, unknown>)[field]
    if (typeof value !== "string") continue
    if (value.length > textLimit) return at(field, "Use up to " + textLimit + " characters.")
    if (/\p{Cc}/u.test(value)) return at(field, "Use a single line of text.")
    if (/\[fixture\b/i.test(value)) return at(field, "Enter the actual words shown on the page.")
  }
  if ("match" in step && step.match !== undefined && !(Number.isInteger(step.match) && step.match >= 1 && step.match <= 50))
    return at("match", "Choose a match from 1 to 50.")
  if (step.do === "press" && !(Number.isInteger(step.times) && step.times >= 1 && step.times <= 20))
    return at("times", "Press a key 1 to 20 times.")
}
/** A check that can only succeed when the page shows or holds something specific. */
const positive = (step: Step) =>
  step.do === "see" || step.do === "value" || step.do === "selected" ||
  (step.do === "item" && step.state !== "hidden")
export function problems(journey: Journey): Problem[] {
  const { goal, widths, steps } = journey
  const found: Problem[] = []
  if (blank(goal)) found.push({ field: "goal", text: "Say what this journey proves." })
  else if (goal.length > textLimit) found.push({ field: "goal", text: "Use up to " + textLimit + " characters." })
  else if (privateValue(goal)) found.push({ field: "goal", text: privateValue(goal)! })
  if (!widths.length) found.push({ field: "widths", text: "Choose at least one screen size." })
  if (steps.length > stepLimit) found.push({ text: "Use up to " + stepLimit + " steps. Split longer journeys." })
  for (const [index, step] of steps.entries()) {
    const problem = stepProblem(step)
    if (problem) found.push({ step: index, ...problem })
  }
  if (found.length) return found
  if (!steps.some(positive))
    found.push({ text: "Add a check for something the page must show. Without one, a blank page could pass." })
  else if (!isCheck(steps.at(-1)!))
    found.push({ step: steps.length - 1, text: "Add a check after the last action. Nothing verifies its result yet." })
  return found
}

/** Valid journeys that prove less than they appear to. */
export function cautions(steps: Step[]): Problem[] {
  const notes: Problem[] = []
  for (const [step, s] of steps.entries()) {
    const before = steps.slice(0, step)
    const absent = s.do === "miss" || (s.do === "item" && s.state === "hidden")
    if (absent) {
      const shown = before.some((b) =>
        s.do === "miss"
          ? b.do === "see" && b.text.toLowerCase() === s.text.toLowerCase()
          : s.do === "item" && "kind" in b && b.kind === s.kind && b.name === s.name,
      )
      if (!shown)
        notes.push({ step, text: "A misspelled name would also pass. Check that it's shown first, then that it's gone." })
    }
    const last = before.findLast((b) => !isCheck(b))
    if (s.do === "value" && last?.do === "fill" && last.name === s.name && last.text === s.text && s.text)
      notes.push({ step, text: "This only confirms what the test typed. Also check how the page responds." })
  }
  if (!steps.some((s) => !isCheck(s))) notes.push({ text: "No actions. This journey only checks the opening page." })
  return notes
}
