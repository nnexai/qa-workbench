import { count } from "../brief-text.ts"
import { repeated } from "./labels.ts"
import type { CheckReadings, Finding, Stability, TestAgreement } from "./types.ts"

const list = (values: (string | number)[]) => values.join(" and ")
const unique = <T>(values: T[]) => [...new Set(values)]
const at = (c: CheckReadings) => c.title + (c.width ? " at " + c.width + " px" : "")

// Advice names what was observed and where to look. It never states a cause
// that the readings cannot establish.
function unstableAdvice(t: TestAgreement, pinned: boolean, tested: number[]) {
  const next: string[] = []
  const flips = t.checks.filter(
    (c) => c.readings.some((r) => r.status === "pass") && c.readings.some((r) => r.status === "fail"),
  )
  const check = flips[0] ?? t.checks.find((c) => c.differs)
  const http = unique((check?.readings ?? []).flatMap((r) => r.http ?? []))
  if (check?.kind === "http" && http.length > 1)
    next.push(
      "The same request returned HTTP " + list(http) + ". Check service and gateway logs for these times before changing the test.",
    )
  else if (check?.kind === "http")
    next.push(
      "The request succeeded but " + at(check) + " did not always hold. Compare replicas, caches and shared data, then assert a value that is fixed for a guest.",
    )
  else if (check) {
    const passed = t.results.find((r) => r.status === "pass")?.run
    const other = t.results.find((r) => r.status === "fail" || r.status === "review")?.run
    next.push(
      at(check) + " did not always hold. Wait for a visible state instead of a delay, and give the test its own data.",
    )
    if (passed && other) next.push("Compare two differing runs · qa compare " + passed + " " + other)
    const widths = unique(flips.flatMap((c) => c.width ?? []))
    // A width stands out only if the same runs also covered another one.
    if (widths.length === 1 && tested.length > 1 && t.checks.every((c) => c.width === widths[0]))
      next.push("Failures appeared only at " + widths[0] + " px. Check the layout and controls at that width.")
  } else next.push("The outcome differed without a matching check. Open each run and compare its observations.")
  const statuses = t.results.map((r) => r.status)
  if (statuses[0] === "fail" && statuses.length > 2 && statuses.slice(1).every((s) => s === "pass"))
    next.push("Only the first measurement failed. Check for a cold start or an unfilled cache.")
  if (!pinned) next.push("Add --release if the site publishes a build ID. This rules out a rollout between runs.")
  next.push("Do not add a retry. It would hide this result.")
  return next
}

export function testAdvice(t: TestAgreement, pinned: boolean, tested: number[] = []): string[] {
  if (t.agreement === "contradictory") return unstableAdvice(t, pinned, tested)
  const steady = repeated(t)
  if (t.outcome === "fail") {
    const run = t.results.find((r) => r.status === "fail")!.run
    const every = t.agreement === "same" ? "in every measurement" : "each time it was measured"
    return [
      "Failed " + every + (steady ? " at " + at(steady) : "") +
        ". Another rerun will not settle it. Open qa show " + run + " and fix the product or correct the expectation.",
    ]
  }
  if (t.agreement === "incomplete") {
    const gap = t.results.find((r) => !["pass", "fail", "review"].includes(r.status))
    return [
      "Resolve the gap in measurement " + gap?.measurement + " and measure a new series. Do not fill it with a separate pass.",
    ]
  }
  if (t.outcome === "review") {
    const run = t.results.find((r) => r.status === "review")!.run
    // Every run samples page quality again. No saved expectation removes such
    // a warning, so do not suggest one.
    if (steady && /^(quality|smoke)\//.test(steady.ref))
      return [
        at(steady) + " was flagged in every measurement. Open qa show " + run +
          " and check whether it gets in a visitor's way. If it does, fix the page and measure a new series. If it does not, leave the page as it is. The warning will appear again.",
      ]
    if (t.checks.length && t.checks.every((c) => c.readings.length < t.results.length))
      return ["The evidence of a measurement is gone, so nothing confirms that this warning repeats. Measure a new series before deciding."]
    if (!steady && t.checks.some((c) => c.differs))
      return ["The warnings were not the same in every measurement. Open each one and check whether it affects a visitor."]
    return [
      "Decide the open review" + (steady ? " for " + at(steady) : "") + " and save an exact expectation. Another run will ask the same question.",
    ]
  }
  return []
}

export function headline(s: Stability, disputed: boolean) {
  const total = count(s.tests.length, "test")
  const share = (n: number) => (s.tests.length === 1 ? "The test" : n + " of " + total)
  const unstable = s.tests.filter((t) => t.agreement === "contradictory").length
  const failing = s.tests.filter((t) => t.agreement !== "contradictory" && t.outcome === "fail").length
  const review = s.tests.filter((t) => t.agreement === "same" && t.outcome === "review").length
  const runs = s.planned + " runs"
  const parts: string[] = []
  if (unstable) parts.push(share(unstable) + " gave contradictory results.")
  if (failing)
    parts.push(
      share(failing) + " failed " +
        (s.finding === "unconfirmed" || s.finished < s.planned ? "each time measured." : "in all " + runs + "."),
    )
  if (s.finished < s.planned) parts.push("Only " + s.finished + " of " + s.planned + " measurements finished.")
  else if (s.finding === "unconfirmed") parts.push("Some results could not be confirmed.")
  if (review && s.finding !== "unconfirmed") parts.push(share(review) + (review === 1 ? " needs" : " need") + " a decision after all " + runs + ".")
  if (disputed && s.finding === "review" && !review)
    parts.push("All " + runs + " passed, but another report of this release failed.")
  if (s.finding === "stable") parts.push((s.tests.length === 1 ? "The test" : "All " + total) + " passed in all " + runs + ".")
  return parts.join(" ")
}

export function seriesAdvice(s: Stability, disputed: boolean) {
  const next: string[] = []
  if (s.measurements.some((m) => m.verdict === "cancelled"))
    next.push("The series was stopped. Keep these results and measure a complete series later.")
  else if (s.release && s.measurements.some((m) => m.release && m.release.after?.status !== "match"))
    next.push("Wait until the rollout is finished. qa verify --wait-seconds can confirm the release first.")
  else if (s.finding === "unconfirmed")
    next.push("Resolve the listed gaps, then preview a new series. A missing measurement is not a pass.")
  if (disputed) next.push("Find out why this release failed in the other report before accepting it.")
  else if (s.outside?.failed && s.finding === "stable")
    next.push(
      "Another report of this scope failed. If nothing was deployed in between, these passes do not explain it. Treat the test as intermittent.",
    )
  if (s.finding === "unstable")
    next.push("Fix the cause or the test, then measure a new series. Do not pick the passing report.")
  return next
}

export function limits(runs: number, finding: Finding, limited: boolean) {
  const notes: string[] = []
  if (finding === "stable")
    notes.push(
      "A test that fails one time in five still passes " + runs + " independent runs " +
        Math.round(0.8 ** runs * 100) + "% of the time. This series cannot rule out a rare failure.",
    )
  notes.push("Covers only the listed tests, this site and these times.")
  if (limited) notes.push("Only the 500 most recent local reports were searched for other results.")
  return notes
}
