import type { ReleaseWindowPlan } from "./release-window.ts"
import type { ReleaseSample } from "./release-guard.ts"
import type { Verification } from "./result.ts"

// Shared by the CLI, the offline report and the web app. Keep this file free
// of Node imports.
const checks = (n: number) => n + " release check" + (n === 1 ? "" : "s")
const reading = (s: ReleaseSample) => s.reason + " " + s.at.slice(11, 19) + " UTC"

export const windowLimit =
  "These are readings at single moments. A change that is reverted between them, or different builds behind one address, can go unnoticed."

function uncovered(sites: string[], phone?: string) {
  return [
    sites.length && "No release check for " + sites.join(", ") + ". Those results can come from any build.",
    phone && (phone.includes(",")
      ? "Android journeys read " + phone + ", which have no release checks in this suite."
      : "The Android app reads " + phone + ", which has no release check in this suite."),
  ].filter((s) => typeof s === "string")
}

export function windowPlanNotes({ checks: all, unguarded, phone }: ReleaseWindowPlan) {
  const blocked = all.filter((c) => c.blocked)
  const longest = Math.max(0, ...all.map((c) => c.waitSeconds ?? 0))
  return {
    blocked: blocked.length
      ? "Nothing can run. These release checks are not available · " + blocked.map((c) => c.environment).join(", ")
      : undefined,
    summary: (all.length === 1 ? "The release check" : all.length === 2 ? "Both release checks" : "All " + checks(all.length)) +
      " must match before any target starts." +
      (longest ? " Wait up to " + longest + " seconds." : " There is no wait.") +
      (all.length === 1 ? " It is" : " They are") + " read again after the last target.",
    lines: all.map((c) => ({
      environment: c.environment,
      text: c.release.expected + " at " + c.release.source + " " + c.release.path +
        (c.waitSeconds ? " · wait up to " + c.waitSeconds + " s" : longest ? " · no wait" : ""),
      issue: c.blocked,
    })),
    gaps: uncovered(unguarded, phone),
  }
}

/** Describe the suite-wide readings. Older reports have none. */
export function windowNotes(v: Verification) {
  const w = v.releaseWindow
  if (!w) return
  const n = w.checks.length
  const missed = (side: "before" | "after") => w.checks.filter((c) => c[side]?.status !== "match").length
  const early = missed("before")
  const late = missed("after")
  const finished = w.checks.some((c) => c.after)
  // A site can move and move back while others are tested.
  const moved = v.items.filter((s) => s.release && [s.release.before, s.release.after].some((r) => r && r.status !== "match"))
  const verified = !early && !late && !moved.length
  return {
    verified,
    headline: early
      ? "Nothing was tested. " + early + " of " + checks(n) + " not confirmed before the suite."
      : !finished
        ? "All matched before the suite. It stopped before the final readings."
        : late
          ? late + " of " + checks(n) + " not confirmed after the suite. Individual measurements are kept."
          : moved.length
            ? "All matched before and after the suite, but not in between · " + moved.map((s) => s.id).join(", ")
            : "All matched before the first target and after the last one.",
    lines: w.checks.map((c) => ({
      environment: c.environment,
      state: c.before?.status === "match" && !c.after ? "Matched before only"
        : c.after?.status === "match" && !moved.some((s) => s.id === c.environment) ? "Confirmed" : "Not confirmed",
      expected: c.release.expected + " · " + c.release.source + " " + c.release.path,
      before: "Before the suite · " + (c.before ? reading(c.before) : "Not read.") +
        (c.before && w.attempts > 1 ? " (round " + w.attempts + ")" : ""),
      after: "After the suite · " + (c.after ? reading(c.after) : "Not read."),
    })),
    limits: [
      ...uncovered(
        v.items.filter((s) => s.kind === "environment" && !w.checks.some((c) => c.environment === s.id)).map((s) => s.id),
        [...new Set(v.items.flatMap((s) => s.android?.guest?.environment ?? s.android?.staging?.environment ?? []))]
          .filter((e) => !w.checks.some((c) => c.environment === e)).join(", "),
      ),
      windowLimit,
    ],
  }
}
