import { z } from "zod"
import { candidates, catalog, initial, readBrief } from "./clauses.ts"
export { readBrief } from "./clauses.ts"
import { key } from "../model.ts"
import { assessed } from "./artifacts.ts"
import { fingerprint, project } from "./projects.ts"
import { assignmentHold, assignmentQualifications } from "./qualification.ts"
import { projectHistory, reviewed } from "./store.ts"
import { briefText, orderSchema, type Order, type Work } from "./types.ts"

type Criterion = NonNullable<Order["criteria"]>[number]
export const draftInput = z.strictObject({ project: key, brief: briefText })

// A corrected mapping is reusable only for this identical brief and ordered
// list, under the same installed profile, with an intact passing receipt.
// A newer incomplete or conflicting submission stops reuse.
function precedent(history: Work[], profile: string, brief: string, clauses: Criterion[]) {
  const latest = history.find((w) => w.plan.order.brief === brief && !w.plan.source.patch)
  if (!latest || latest.plan.profile !== profile || latest.verdict !== "pass") return
  const prior = latest.plan.order.criteria
  if (prior?.length !== clauses.length || !clauses.every((c, i) => prior[i]!.text === c.text)) return
  if (reviewed(assessed(latest)).verdict !== "pass") return
  return { id: latest.id, criteria: prior }
}

export function draft(raw: unknown, ref?: string) {
  const input = draftInput.parse(raw)
  const p = project(input.project)
  const { brief, title, clauses } = readBrief(input.brief)
  const choices = catalog(p.profile)
  const first = clauses.map((c) => initial(c, choices))
  const history = projectHistory(p.id, true)
  const profile = fingerprint(p)
  const previous = precedent(history, profile, brief, first)
  const held = assignmentQualifications(history, profile, p, ref)
  const defaults = p.profile.defaults ?? p.profile.checks.map((c) => c.id)
  const selected = new Set<string>()
  const mappings = first.map((c, i) => {
    const learned = previous?.criteria[i]!.checks
    const challenge = assignmentHold(held, learned ?? c.checks)
    const reuse = challenge ? undefined : learned
    const checks = reuse
      ? [...new Set([...reuse, ...(c.basis === "explicit" ? (c.checks ?? []) : [])])]
      : challenge && c.basis !== "explicit"
        ? undefined
        : c.checks
    const suggestions = checks
      ? []
      : candidates(c.text, choices).map((s) => ({
          ...s,
          optional: !defaults.includes(s.link.split("/")[0]!),
        }))
    // Suggestions can narrow a run to relevant default checks. They never
    // change a criterion's coverage. Optional work needs an explicit choice.
    const suggested = suggestions.filter((s) => s.hits.length >= 2 && !s.optional).map((s) => s.link)
    for (const link of checks ?? suggested) selected.add(link.split("/")[0]!)
    return {
      text: c.text,
      checks,
      explicit: c.basis === "explicit" ? c.checks : undefined,
      basis: reuse ? ("previous" as const) : challenge && !checks ? ("unmapped" as const) : c.basis,
      previous: reuse ? previous!.id : undefined,
      challenge,
      suggestions,
    }
  })
  const order = orderSchema.parse({
    project: p.id,
    ref,
    title,
    brief,
    checks: selected.size ? [...selected] : defaults,
    criteria: mappings.map(({ text, checks }) => ({ text, checks })),
  })
  const holds = held.size ? Object.fromEntries(held) : undefined
  return { format: "qa.work.draft/v1" as const, order, mappings, holds }
}
export type Draft = ReturnType<typeof draft>
