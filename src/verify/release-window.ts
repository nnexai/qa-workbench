import { setTimeout as delay } from "node:timers/promises"
import { selections } from "./deployments.ts"
import type { Input, Subject } from "./plan.ts"
import { backoff, maxAttempts, retryable } from "./release-check.ts"
import { sampleRelease, type Release, type ReleasePlan, type ReleaseSample } from "./release-guard.ts"
import { matched, opened, phoneCheck, phoneGap, type ReleaseWindow } from "./release-window-types.ts"
import type { Target } from "./result.ts"

export type ReleaseWindowPlan = {
  checks: { environment: string; release: Release | ReleasePlan; waitSeconds?: number; blocked?: string }[]
  // Sites in the suite without a release check.
  unguarded: string[]
  // The sites read by Android journeys that no release check covers, by name.
  phone?: string
}

/** Collect every release check in the request, including those that cannot run. */
export function planWindow(input: Input, subjects: Subject[]): ReleaseWindowPlan | undefined {
  if (!input.releaseWindow) return
  const plan: ReleaseWindowPlan = { checks: [], unguarded: [] }
  for (const [i, s] of selections(input).entries()) {
    if ("android" in s) continue
    const subject = subjects[i]!
    if (!s.release) plan.unguarded.push(s.environment)
    else plan.checks.push({
      environment: s.environment,
      release: (!("blocked" in subject) && subject.kind === "environment" && subject.release) || s.release,
      waitSeconds: s.waitSeconds,
      blocked: "blocked" in subject ? subject.blocked : undefined,
    })
  }
  const read = subjects.flatMap((s) => s.kind === "android" && "plan" in s ?
    s.plan.guest?.environment ?? s.plan.staging?.environment ?? [] : [])
  const open = [...new Set(read)].filter((e) => !plan.checks.some((c) => c.environment === e))
  if (open.length) plan.phone = open.join(", ")
  return plan
}

const sampleAll = (checks: ReleaseWindow["checks"], signal?: AbortSignal): Promise<ReleaseSample[]> =>
  Promise.all(checks.map((c) => sampleRelease(c.environment, c.release as ReleasePlan, signal)))

/**
 * Read every check in one round until all match in the same round. An earlier
 * match never counts, because that site can change while another catches up.
 */
export async function openWindow(
  plan: ReleaseWindowPlan,
  publish: (message: string) => void,
  signal?: AbortSignal,
): Promise<ReleaseWindow> {
  const w: ReleaseWindow = {
    attempts: 0,
    checks: plan.checks.map(({ environment, release }) => ({ environment, release: { ...release } })),
  }
  // One check that cannot match keeps the suite closed. Contact nobody.
  if (plan.checks.some((c) => c.blocked)) return w
  const start = performance.now()
  while (true) {
    w.attempts++
    publish("Checking every release ID before the suite" + (w.attempts === 1 ? "" : " · round " + w.attempts))
    for (const [i, sample] of (await sampleAll(w.checks, signal)).entries()) w.checks[i]!.before = sample
    if (opened(w) || signal?.aborted || w.attempts === maxAttempts) return w
    // The round can only succeed if every open check still has time to wait.
    const pending = plan.checks.filter((_, i) => !matched(w.checks[i]!.before))
    if (w.checks.some((c) => !matched(c.before) && !retryable(c.before!))) return w
    const left = Math.min(...pending.map((c) => start + (c.waitSeconds ?? 0) * 1000 - performance.now()))
    if (left <= 250) return w
    publish("Waiting for " + pending.map((c) => c.environment + " " + c.release.expected).join(", ") +
      " · " + Math.ceil(left / 1000) + " s remaining")
    try {
      await delay(Math.min(backoff(w.attempts), left - 150), undefined, { signal })
    } catch (e) {
      if (!signal?.aborted) throw e
      return w
    }
  }
}

/** One final reading of each check. It is never retried. */
export async function closeWindow(w: ReleaseWindow, signal?: AbortSignal) {
  for (const [i, sample] of (await sampleAll(w.checks, signal)).entries()) w.checks[i]!.after = sample
}

const missed = (w: ReleaseWindow) => w.checks.filter((c) => !matched(c.before))
/** Why this target did not start. Name its own check before anyone else's. */
export function heldReason(w: ReleaseWindow, s: Pick<Subject, "kind" | "id">) {
  const own = s.kind === "environment" && missed(w).find((c) => c.environment === s.id)?.before
  return own
    ? "Before the suite · " + own.reason
    : "Nothing ran because these release checks were not confirmed · " + missed(w).map((c) => c.environment).join(", ")
}

const again = (stopped: boolean) => stopped
  ? "Repeat the suite to confirm the release after testing."
  : "Repeat the suite on a stable deployment to verify the intended build."

/**
 * Withdraw the pass of a phone whose site was not confirmed. This runs before
 * its receipt is written, so the receipt and the report hold the same verdict.
 */
export function linkPhone(item: Target, w: ReleaseWindow, own: Target["release"], stopped: boolean) {
  const check = item.android && phoneCheck(w, item.android)
  if (!check) return
  w.phones = true
  const gap = phoneGap(check, own)
  if (!gap || item.verdict === "cancelled") return
  item.issues.push(gap)
  // Another verdict has its own cause and next step, such as a pending cleanup.
  if (item.verdict !== "pass") return
  item.verdict = stopped ? "cancelled" : "inconclusive"
  item.next = again(stopped)
}

/** Withdraw a pass without a matching final reading. Measurements stay as they are. */
export function linkWindow(items: Target[], w: ReleaseWindow, stopped: boolean) {
  if (!opened(w)) return
  for (const c of w.checks) {
    const item = items.find((s) => s.kind === "environment" && s.id === c.environment)!
    if (matched(c.after) || item.verdict === "cancelled") continue
    item.issues.push("After the suite · " + (c.after?.reason ?? "The final release check did not run."))
    if (item.verdict === "fail") continue
    item.verdict = stopped ? "cancelled" : "inconclusive"
    item.next = again(stopped)
  }
}
