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
