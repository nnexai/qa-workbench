import { setTimeout as delay } from "node:timers/promises"
import type { Target } from "./result.ts"
import { sampleRelease, type ReleasePlan, type ReleaseSample } from "./release-guard.ts"

type Evidence = NonNullable<Target["release"]>

// A rollout can briefly report another version, 404, or a gateway failure.
// Do not retry redirects, malformed responses or denied reads.
export const retryable = (s: ReleaseSample) => s.status === "mismatch" || s.http === 404 || (s.http ?? 0) >= 500
export const maxAttempts = 61
export const backoff = (attempts: number) => Math.min(10000, 1000 * 2 ** (attempts - 1))

// Only the public version GET may be repeated. Never replay a browser action
// or a failed assertion while waiting for a deployment to finish rolling out.
export async function awaitRelease(
  environment: string,
  plan: ReleasePlan,
  waitSeconds: number | undefined,
  publish: (message: string) => void,
  signal?: AbortSignal,
): Promise<Evidence> {
  const end = performance.now() + (waitSeconds ?? 0) * 1000
  let attempts = 0
  while (true) {
    attempts++
    publish("Checking release " + plan.expected + (attempts === 1 ? "" : " · attempt " + attempts))
    const remaining = end - performance.now()
    const timeout = waitSeconds ? AbortSignal.timeout(Math.max(1, Math.ceil(remaining))) : undefined
    const scope = timeout && signal ? AbortSignal.any([signal, timeout]) : timeout ?? signal
    const before = await sampleRelease(environment, plan, scope)
    const result = { plan, before, attempts }
    const left = end - performance.now()
    if (!retryable(before) || !waitSeconds || signal?.aborted || left <= 250 || attempts === maxAttempts) return result
    publish("Waiting for release " + plan.expected + " · " + Math.ceil(left / 1000) + " s remaining")
    try {
      await delay(Math.min(backoff(attempts), left - 150), undefined, { signal })
    } catch (e) {
      if (!signal?.aborted) throw e
      return result
    }
    if (performance.now() >= end || signal?.aborted) return result
  }
}

export function linkRelease(item: Target, evidence: Evidence | undefined, cancelled = false) {
  if (!evidence) return item
  item.release = evidence
  if (cancelled) item.verdict = "cancelled"
  if (evidence.before.status !== "match") {
    item.next = cancelled ? "Repeat when the deployment is ready." :
      "Check the expected release and its JSON endpoint. No saved test started."
  } else if (evidence.after?.status !== "match") {
    if (item.verdict === "pass" || item.verdict === "review") item.verdict = "inconclusive"
    item.issues.push("After testing · " + (evidence.after?.reason ?? "No final release reading."))
    item.next = "Repeat on a stable deployment to verify the intended build."
  }
  return item
}
