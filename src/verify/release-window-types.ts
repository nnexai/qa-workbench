import { z } from "zod"
import { key } from "../keys.ts"
import { maxSites } from "./deployments.ts"
import { releasePlanSchema, releaseSampleSchema, type ReleaseSample } from "./release-guard.ts"
import type { Verification } from "./result.ts"

// One reading of every release check before the first target and one after the
// last. A check that could not be planned has no binding and is never read.
export const releaseWindowSchema = z.strictObject({
  attempts: z.int().min(0).max(61),
  checks: z.array(z.strictObject({
    environment: key,
    release: releasePlanSchema.partial({ binding: true }),
    before: releaseSampleSchema.optional(),
    after: releaseSampleSchema.optional(),
  })).min(1).max(maxSites),
})
export type ReleaseWindow = z.infer<typeof releaseWindowSchema>

export const matched = (sample?: ReleaseSample) => sample?.status === "match"
/** False if a release check for this site has no matching reading after its tests or after the suite. */
export function releaseConfirmed(v: Verification, item: Verification["items"][number]) {
  const check = item.kind === "environment" && v.releaseWindow?.checks.find((c) => c.environment === item.id)
  return (!item.release || matched(item.release.after)) && (!check || matched(check.after))
}
/** Targets may start only if this is true. */
export const opened = (w: ReleaseWindow) => w.checks.every((c) => matched(c.before))

/** Check that the readings surround all recorded work and agree with each target. */
export function validWindow(v: Verification) {
  const w = v.releaseWindow
  if (!w) return true
  const time = Date.parse
  const sites = v.items.filter((s) => s.kind === "environment")
  // Every release check in the suite takes part, in the order of the report.
  const ids = w.checks.map((c) => c.environment)
  const listed = sites.map((s) => s.id).filter((id) => ids.includes(id))
  if (new Set(ids).size !== ids.length || listed.join() !== ids.join() ||
      sites.some((s) => s.release && !ids.includes(s.id))) return false

  const open = opened(w)
  const readings = w.checks.flatMap((c) => c.before ?? [])
  const final = w.checks.flatMap((c) => c.after ?? [])
  const complete = (n: number) => n === 0 || n === ids.length
  if (!complete(readings.length) || !complete(final.length) || !!w.attempts !== !!readings.length ||
      (final.length && !open) ||
      (readings.length && w.checks.some((c) => !c.release.binding)) ||
      [...readings, ...final].some((s) => (matched(s) && s.http !== 200) ||
        time(s.at) < time(v.started) || time(s.at) > time(v.ended))) return false
  if (!open)
    return v.items.every((s) => (s.verdict === "inconclusive" || s.verdict === "cancelled") &&
      !s.android && !s.proof && !s.release && s.rows.every((r) => !r.run && r.status !== "pass" && r.status !== "fail"))

  const first = Math.max(...readings.map((s) => time(s.at)))
  const last = Math.min(...final.map((s) => time(s.at)))
  return w.checks.every((c) => {
    const s = sites.find((s) => s.id === c.environment)!
    if (s.verdict === "pass" && !matched(c.after)) return false
    if (!s.release) return s.verdict !== "pass"
    const { plan, before, after } = s.release
    return plan.binding === c.release.binding && plan.expected === c.release.expected &&
      plan.source === c.release.source && plan.path === c.release.path &&
      time(before.at) >= first && time((after ?? before).at) <= last
  })
}
