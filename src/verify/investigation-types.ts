import { z } from "zod"
import { key } from "../keys.ts"
import { boundary } from "./investigation-notes.ts"
import type { Target } from "./result.ts"

const plan = z.strictObject({
  origin: z.enum(["chosen", "since", "pass", "parent"]),
  baseline: z.uuidv4().optional(),
  distance: z.int().positive().max(65536),
  limit: z.literal(6),
})
const probe = z.strictObject({
  id: z.uuidv4(),
  commit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  outcome: z.enum(["pass", "fail"]),
  proof: z.strictObject({
    folder: z.string().regex(/^probes\/[0-9]{2}\/[0-9]{2}\/$/),
    verified: z.int().positive(),
  }),
})
export const investigationSchema = z.union([
  plan.extend({
    check: key,
    status: z.enum(["isolated", "limited"]),
    stamp: z.string().regex(/^[0-9a-f]{64}$/),
    probes: z.array(probe).max(6),
  }),
  plan.extend({
    check: key.optional(),
    status: z.enum(["not-needed", "inconclusive", "cancelled"]),
    reason: z.string().min(1).max(4096),
  }),
])
export type InvestigationPlan = z.infer<typeof plan>
export type Investigation = z.infer<typeof investigationSchema>

export function probeFolder(index: number, position: number) {
  return "probes/" + String(index + 1).padStart(2, "0") + "/" + String(position + 1).padStart(2, "0") + "/"
}

export function validInvestigation(s: Target, index: number) {
  const d = s.investigation!
  if (
    s.kind !== "project" ||
    !s.work ||
    !s.commit ||
    s.patch ||
    !s.reference ||
    s.reference === s.commit ||
    (d.origin === "parent" && d.distance !== 1) ||
    (d.origin === "pass") !== !!d.baseline
  )
    return false
  if (!("probes" in d)) return !d.check || s.rows.some((r) => r.id === d.check)
  const b = boundary(d, s.reference, s.commit)
  return (
    !!s.proof &&
    s.verdict === "fail" &&
    s.rows.some(
      (r) =>
        r.id === d.check &&
        r.status === "fail" &&
        r.comparison === "regression" &&
        r.confirmation === "reproduced",
    ) &&
    !!b &&
    (d.status === "isolated" ? b.remaining === 1 : b.remaining > 1 && d.probes.length === d.limit) &&
    new Set([s.work, ...d.probes.map((p) => p.id)]).size === d.probes.length + 1 &&
    new Set([s.reference, s.commit, ...d.probes.map((p) => p.commit)]).size === d.probes.length + 2 &&
    d.probes.every((p, i) => p.proof.folder === probeFolder(index, i) && p.commit.length === s.commit!.length)
  )
}
