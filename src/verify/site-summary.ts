import { z } from "zod"
import type { Handoff } from "../handoff.ts"
import { portableText } from "../work/export.ts"

const n = z.int().nonnegative()
export const siteSummary = z.strictObject({
  required: n,
  reached: n,
  counts: z.strictObject({ pass: n, fail: n, review: n, inconclusive: n }),
  requests: z.array(z.strictObject({
    source: z.string().max(80),
    status: n.optional(),
    ms: n.optional(),
    bytes: n.optional(),
  })).max(12),
  attention: z.array(z.string().max(480)).max(4),
})
export type SiteSummary = z.infer<typeof siteSummary>
const bounded = (value: string) => {
  const clean = portableText(value).replace(/\s+/gu, " ").trim()
  return clean.length <= 480 ? clean : clean.slice(0, 478).replace(/[\uD800-\uDBFF]$/u, "") + "…"
}

// Reconstruct the short explanation from the same checked handoff as the
// evidence ZIP. Do not fetch the current endpoint or the latest attempt.
export function summarizeSite(proof: Handoff): SiteSummary {
  const counts = { pass: 0, fail: 0, review: 0, inconclusive: 0 }
  const requests = new Map<string, SiteSummary["requests"][number]>()
  const attention: string[] = []
  const groups = [...proof.findings, ...proof.passed]
  for (const group of groups) {
    for (const obs of group.observations) {
      counts[obs.status]++
      const api = obs.proof
      if (api?.kind === "http" && !requests.has(api.name))
        requests.set(api.name, {
          source: api.name,
          ...(api.status !== undefined && { status: api.status }),
          ...(api.ms !== undefined && { ms: api.ms }),
          ...(api.bytes !== undefined && { bytes: api.bytes }),
        })
    }
    if (group.status === "pass" || attention.length === 4) continue
    const relevant = group.observations.filter((o) => o.status !== "pass")
    const first = relevant.find((o) => o.status === group.status) ?? relevant[0]
    const widths = relevant.flatMap((o) => o.width ? [o.width] : [])
    const heading = group.title + (widths.length ? " at " + [...new Set(widths)].join(" / ") + " px" : "")
    attention.push(bounded(heading + (first?.actual ? " · " + first.actual : "")))
  }
  return {
    required: proof.coverage.required, reached: proof.coverage.reached,
    counts, requests: [...requests.values()], attention,
  }
}
