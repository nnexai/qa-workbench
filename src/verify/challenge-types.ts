import { z } from "zod"
import { key } from "../keys.ts"

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const fault = z.strictObject({
  id: key,
  check: key,
  title: z.string().min(1).max(240),
  fingerprint: digest,
  patch: digest.optional(),
  state: z.enum(["caught", "missed", "different", "inconclusive", "cancelled", "blocked"]),
  reason: z.string().min(1).max(4096),
  work: z.uuidv4().optional(),
  proof: z
    .strictObject({
      folder: z.string().regex(/^controls\/[0-9]{2}\/[0-9]{2}\/$/),
      verified: z.int().positive(),
    })
    .optional(),
})

export const challengeSchema = z.strictObject({
  profile: digest,
  faults: z.array(fault).max(40),
  uncovered: z.array(key).max(40),
})
export type Challenge = z.infer<typeof challengeSchema>
export function controlFolder(index: number, trial: number) {
  return "controls/" + String(index + 1).padStart(2, "0") + "/" + String(trial + 1).padStart(2, "0") + "/"
}

export function challengeVerdict(c: Challenge) {
  const states = c.faults.map((f) => f.state)
  if (states.includes("cancelled")) return "cancelled" as const
  if (states.some((s) => s === "inconclusive" || s === "blocked")) return "inconclusive" as const
  if (!states.length || states.some((s) => s !== "caught")) return "review" as const
  return "pass" as const
}

export function validChallenge(c: Challenge, checks: string[], index: number) {
  const covered = new Set(c.faults.map((f) => f.check))
  const ids = new Set(c.faults.map((f) => f.id))
  const measured = c.faults.flatMap((f) => (f.work ? [f.work] : []))
  const other = checks.filter((check) => !covered.has(check))
  return (
    ids.size === c.faults.length &&
    new Set(measured).size === measured.length &&
    other.length === c.uncovered.length &&
    other.every((id, i) => id === c.uncovered[i]) &&
    c.faults.every(
      (f, i) =>
        checks.includes(f.check) &&
        (!f.proof || (f.work && f.patch && f.proof.folder === controlFolder(index, i))) &&
        (f.proof || !["caught", "missed", "different"].includes(f.state)),
    )
  )
}
