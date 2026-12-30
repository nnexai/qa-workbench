import type { PhoneDiff, PhoneRun, PhoneStep, ScreenChange } from "./phone-diff.ts"

// Safe for the browser. The words here are shared by the page and its tests.
type Outcome = "pass" | "fail" | "inconclusive" | "cancelled"
export type Movement =
  | "steady" | "recovered" | "regressed" | "persisted" | "exposed"
  | "reached" | "unconfirmed" | "unreached" | "unmeasured" | "unverified"

// Only two measured outcomes can recover, regress or persist. A step without
// a result on either side is a gap in coverage and never a regression.
export function movement(before: Outcome, after: Outcome, stopped: boolean): Movement {
  const measured = (s: Outcome) => s === "pass" || s === "fail"
  if (measured(before) && measured(after)) {
    if (before === after) return after === "pass" ? "steady" : "persisted"
    return after === "pass" ? "recovered" : "regressed"
  }
  if (measured(after)) return after === "pass" ? "reached" : "exposed"
  if (measured(before)) return stopped ? "unreached" : "unconfirmed"
  return "unmeasured"
}
export const movementText: Record<Movement, [label: string, meaning: string]> = {
  steady: ["Still passes", "Passed in both runs."],
  recovered: ["Recovered", "Failed before and passes now."],
  regressed: ["Regressed", "Passed before and fails now."],
  persisted: ["Still fails", "Failed in both runs."],
  exposed: ["New failure", "Fails now. The earlier run has no result here, so this is not a confirmed regression."],
  reached: ["Newly measured", "Passes now. The earlier run has no result here."],
  unconfirmed: ["No result now", "The later run could not measure this step. It neither recovered nor regressed."],
  unreached: ["Not reached", "The later run stopped at an earlier step. This is not a confirmed regression."],
  unmeasured: ["No result", "Neither run measured this step."],
  unverified: ["Unverified", "Recorded outcomes are kept as history. The evidence can no longer support a comparison."],
}
const same = new Set<Movement>(["steady", "persisted", "unmeasured", "unverified"])
export const outcomeChanged = (s: PhoneStep) => !same.has(s.movement)

// A journey stops at its first problem, so there are at most two of these.
// Passing or skipped steps on either side of them follow from the same stop.
export const keySteps = (steps: PhoneStep[], first?: string) =>
  steps.filter((s) => s.id === first || ["recovered", "regressed", "persisted", "exposed", "unconfirmed"].includes(s.movement))

export const stepNumber = (id: string) => Number(id.slice(5))
type Compared = Exclude<PhoneDiff, { state: "unavailable" }>
export function headline({ state, steps, first }: Compared) {
  if (state === "unverified") return "These outcomes cannot be compared"
  const changed = steps.find((s) => s.id === first)
  if (changed) return "First changed step · " + stepNumber(changed.id) + ". " + changed.title
  const failed = steps.find((s) => s.movement === "persisted")
  if (failed) return "No outcome changed. Step " + stepNumber(failed.id) + " still fails"
  const missing = steps.find((s) => s.movement === "unmeasured")
  if (missing) return "No outcome changed. Both runs stopped without a result at step " + stepNumber(missing.id)
  return "No outcome changed. Every step still passes"
}
export function tail(steps: PhoneStep[], first?: string) {
  const count = (m: Movement) => steps.filter((s) => s.movement === m && s.id !== first).length
  const text = (n: number, words: string) => n ? n + (n === 1 ? " step " : " steps ") + words : ""
  return [text(count("steady"), "still passing"), text(count("reached"), "newly measured"),
    text(count("unreached"), "not reached now"), text(count("unmeasured"), "without a result in either run")]
    .filter(Boolean).join(" · ")
}

// The verdict of the whole report. A journey can pass in a suite that failed.
export const reportVerdict = ({ verdict, suite }: PhoneRun) => (suite ? suite.verdict ?? suite.recorded : verdict)
export const verdictText: Record<PhoneRun["verdict"], string> = {
  pass: "passed", fail: "failed", review: "needs review", inconclusive: "is incomplete", cancelled: "was cancelled",
}
export function suiteNote(run: PhoneRun, journeys?: string[]) {
  const { suite, verdict } = run
  if (!suite) return
  const now = reportVerdict(run)
  const others = suite.open.map((t) => t.id + " " + verdictText[t.verdict]).join(", ")
  return [
    verdict === "pass" && now !== "pass"
      ? (journeys ? run.name : "The Android journey") + " passed but this suite " + verdictText[now] + "."
      : "This suite " + verdictText[now] + ".",
    others ? "Outside this comparison, " + others + "." : "Every other target passed.",
    now !== suite.recorded && "Evidence changed since the suite was recorded.",
    journeys ? "This page compares " + run.name + " only." : "Only the Android journey can be compared.",
  ].filter(Boolean).join(" ")
}

export const percent = (n: number) => (n > 0 && n < 0.01 ? "<0.01" : String(Number(n.toFixed(2)))) + "%"
export function screenText(c: ScreenChange) {
  if (c.issue) return c.issue
  if (c.app) return percent(c.percent) + " of the app area differs"
  return c.status ? "Only the status bar differs" : "No visible difference"
}
