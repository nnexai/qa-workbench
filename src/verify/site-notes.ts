import type { SiteSummary } from "./site-summary.ts"

export function siteNotes(summary: SiteSummary) {
  const { counts, reached, required } = summary
  return [
    [
      reached + "/" + required + " checks reached",
      counts.pass + " passed",
      counts.fail && counts.fail + " failed",
      counts.review && counts.review + " to review",
      counts.inconclusive && counts.inconclusive + " inconclusive",
    ].filter(Boolean).join(" · "),
    ...summary.requests.map((request) => [
      request.source,
      request.status !== undefined && "HTTP " + request.status,
      request.ms !== undefined && request.ms + " ms",
      request.bytes !== undefined && request.bytes + " bytes",
    ].filter(Boolean).join(" · ")),
  ]
}

export function releaseNotes(release: NonNullable<import("./result.ts").Target["release"]>) {
  const { plan, before, after, attempts } = release
  return [
    "Expected release " + plan.expected + " · " + plan.source + " " + plan.path,
    "Before · " + before.reason + (attempts > 1 ? " (" + attempts + " attempts)" : ""),
    "After · " + (after?.reason ?? "No final reading."),
  ]
}

export function visibleScope(item: import("./result.ts").Target | undefined) {
  if (!item || !item.rows.length || (item.kind !== "environment" && item.kind !== "android")) return
  const n = item.rows.length
  const unit = item.kind === "android" ? "step" : "saved test"
  return item.rows.filter((r) => r.status === "pass").length + " of " + n + " " + unit + (n === 1 ? "" : "s") + " passed"
}
