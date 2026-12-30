import { completeTraffic, type StageAssertion, type StageProof } from "../android/staging-spec.ts"
import type { Target } from "./result.ts"

type Tone = "pass" | "fail" | "inconclusive"
type Note = { label: string; state: string; tone: Tone; text: string }

const plural = (n: number, unit: string) => n + " " + unit + (n === 1 ? "" : "s")
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const wanted = (a: StageAssertion) => a.pointer + " = " + JSON.stringify(a.equals) + " from GET " + a.path

// The issues that phoneResult derives from the staging counts and states.
// An unfamiliar issue is never treated as explained by the summary.
const derived = [
  "The phone made a request outside the reviewed staging policy.",
  "An approved staging request did not complete successfully.",
  "The app did not complete every required staging request.",
  "The backend returned a different result from the expected staging state.",
  "The staging result could not be checked on the backend.",
]
export const cleanupIssue = (stage: StageProof, issue: string) =>
  issue === "Cleanup is unconfirmed. Run qa android cleanup " + stage.run + " --plan."
export const stagingIssue = (stage: StageProof, issue: string) =>
  derived.includes(issue) || cleanupIssue(stage, issue)
export const cleanupOutstanding = (stage: StageProof) =>
  stage.cleanup === "unconfirmed" || stage.cleanup === "pending"

/** Totals without endpoints or identities. Safe to use in a CI report. */
export function stagingCounts(s: Target, stage: StageProof) {
  const { routes } = stage.policy
  const required = routes.flatMap((r, i) => (r.required ? [stage.traffic[i]!] : []))
  const received = sum(stage.traffic.map((t) => t.received))
  return {
    required: required.length,
    optional: routes.length - required.length,
    completed: required.filter((t) => t.delivered > 0 && t.received === t.delivered).length,
    received,
    delivered: sum(stage.traffic.map((t) => t.delivered)),
    contacted: !!(received || stage.blocked || stage.errors),
    // Only a passed or failed step was observed in the foreground app.
    observed: s.rows.some((r) => r.status === "pass" || r.status === "fail"),
    complete: completeTraffic(stage),
  }
}

/** The next step in fixed wording. The private recovery command is separate. */
export function stagingNext(s: Target, stage: StageProof) {
  if (cleanupOutstanding(stage)) return "Recover the pending cleanup before repeating this journey."
  if (!s.proof || s.verdict === "pass") return s.next
  if (s.verdict === "cancelled") return "Repeat the unfinished journey."
  if (s.rows.some((r) => r.status === "fail"))
    return stage.policy.screenshots ? s.next
      : "Read the recorded reason for the first failing step, then repeat against the next APK."
  if (stage.blocked)
    return "Compare the app's requests with the reviewed policy and its limits, then repeat the journey."
  if (stage.errors) return "Check the staging service for failed or refused responses, then repeat the journey."
  if (stage.verification === "unavailable") return "Check the backend assertion endpoint, then repeat the journey."
  if (s.rows.every((r) => r.status === "pass") && !completeTraffic(stage))
    return "Check why the app skipped a required request, then repeat the journey."
  return s.next
}

function traffic(s: Target, stage: StageProof): Note {
  const n = stagingCounts(s, stage)
  return {
    label: "Staging traffic",
    state: n.complete ? "Complete" : n.contacted ? "Incomplete" : "None received",
    tone: n.complete ? "pass" : "inconclusive",
    text: [
      "Expected " + plural(n.required, "required endpoint") + (n.optional ? " and allowed " + n.optional + " optional" : ""),
      n.completed + " of " + n.required + " required completed",
      n.received + " received, " + n.delivered + " delivered",
      stage.blocked && stage.blocked + " refused by the policy or its limits",
      stage.errors && stage.errors + " failed",
    ].filter(Boolean).join(" · "),
  }
}

function assertion({ policy, verification }: StageProof): Note {
  const label = "Backend assertion"
  const check = policy.verify
  if (!check)
    return { label, state: "Not configured", tone: "inconclusive",
      text: "The steps and traffic alone do not establish the backend state." }
  const expected = "Expected " + wanted(check) + ". "
  switch (verification) {
    case "matched":
      return { label, state: "Matched", tone: "pass", text: expected + "Workbench read this value independently of the app." }
    case "mismatch":
      return { label, state: "Mismatch", tone: "fail", text: expected + "The backend state differed. The actual value is not recorded." }
    case "unavailable":
      return { label, state: "Unavailable", tone: "inconclusive", text: expected + "The backend gave no usable answer." }
    default:
      return { label, state: "Not run", tone: "inconclusive", text: expected + "The journey or its traffic did not finish cleanly." }
  }
}

function cleanup({ policy, cleanup }: StageProof): Note {
  const label = "State cleanup"
  const check = policy.cleanup
  if (!check)
    return { label, state: "Not configured", tone: "inconclusive", text: "The reviewed policy has no cleanup step." }
  const expected = "Expected " + wanted(check.verify) + " after release. "
  if (cleanup === "verified")
    return { label, state: "Confirmed", tone: "pass", text: expected + "The backend returned it." }
  if (cleanup === "not needed")
    return { label, state: "Not needed", tone: "inconclusive", text: "No approved request was sent to staging." }
  return { label, state: "Unconfirmed", tone: "inconclusive", text: expected + "Test data may remain on the backend." }
}

export function stagingNotes(s: Target) {
  const stage = s.android?.staging
  if (!stage) return
  const n = stagingCounts(s, stage)
  const routes = stage.policy.routes.map((r, i) => {
    const { received, delivered } = stage.traffic[i]!
    const least = r.required ? 1 : 0
    const met = received === delivered && delivered >= least
    return {
      met,
      text: [
        r.method + " " + (r.origin ?? "") + r.path,
        ...(r.expectStatus === undefined ? [] : ["expected HTTP " + r.expectStatus]),
        "expected " + (least === r.limit ? r.limit : least + " to " + r.limit),
        received + " received",
        delivered + " delivered",
      ].join(" · "),
    }
  })
  const limits = [
    !n.observed && (n.contacted
      ? "The staging gateway was contacted, but no journey step was confirmed."
      : "The app was not confirmed to have run. No step result or staging request was recorded."),
    !stage.policy.screenshots &&
      "Screenshots were off by choice. Step results have a recorded reason but no image to review.",
    !s.proof && "The original receipt is unavailable. These values are as recorded and were not verified again.",
  ].filter((line) => typeof line === "string")
  return {
    lines: [traffic(s, stage), assertion(stage), cleanup(stage)],
    routes,
    limits,
    next: stagingNext(s, stage),
    recovery: cleanupOutstanding(stage) ? {
      command: "qa android cleanup " + stage.run + " --plan",
      text: "Run this on the machine that ran the check. It shows the cleanup for review and sends nothing. " +
        "This report does not change after recovery.",
    } : undefined,
  }
}
