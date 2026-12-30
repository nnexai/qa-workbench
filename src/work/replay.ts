import { z } from "zod"
import { parseJson } from "../request-json.ts"
import { replayName, type Artifact, type Attempt, type CheckResult } from "./types.ts"

export const replayLimit = 64 * 1024
export const replaySchema = z.strictObject({
  name: replayName,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  from: z.uuidv4().optional(),
})
export type Replay = z.infer<typeof replaySchema>

// Keep the bytes intact. The fixture owns the format, while the workbench
// checks that it is unambiguous JSON before it crosses an attempt boundary.
export function replayJSON(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > replayLimit) return false
  try {
    parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    return true
  } catch {
    return false
  }
}

type Sample = Pick<Attempt, "check" | "replay">
export function sameReplay(base: Sample | undefined, next: Sample | undefined, source: string) {
  if (!base || !next || base.check !== next.check) return false
  if (!base.replay && !next.replay) return true
  return (
    !!base.replay &&
    next.replay?.from === source &&
    next.replay.name === base.replay.name &&
    next.replay.sha256 === base.replay.sha256
  )
}

type Measurement = Pick<Attempt, "kind" | "check" | "outcome" | "replay">
type Claim = Pick<CheckResult, "id" | "outcome" | "comparison" | "confirmation">
type Context = {
  id: string
  previous?: string
  trial?: { id: string; checks: { id: string; replay?: string }[] }
  isolation?: { id: string }
  calibration?: unknown
}
// Changed-file rules may add a check during a trial. That check has no
// original observation, so its first assignment comes from the trial itself.
export function replaySource(context: Omit<Context, "id">, check: string) {
  const { trial, isolation, previous, calibration } = context
  const original = trial?.checks.find((c) => c.id === check)
  const retryTrial = !!trial && !original && !!previous && previous !== trial.id
  const linked = retryTrial ? previous : (trial?.id ?? isolation?.id ?? previous)
  const required = !!(original || retryTrial || isolation || (calibration && previous))
  return { original, linked, retryTrial, required }
}

// Receipts may honestly report a missing or changed input. Such an attempt
// cannot establish a pass, a confirmed failure, or a revision comparison.
export function consistentReplay<A extends Measurement>(
  context: Context,
  name: string | undefined,
  claim: Claim,
  attempts: A[],
  files?: (a: A) => Artifact[],
) {
  const { id, trial } = context
  const { original, linked, required } = replaySource(context, claim.id)
  if (!name) return !original?.replay && attempts.every((a) => !a.replay)
  const first = attempts[0]
  if (!first || first.kind !== "candidate" || !replayName.safeParse(name).success) return false
  if (first.replay) {
    if (first.replay.from && (first.replay.from !== linked || linked === id || (trial && !required)))
      return false
    if (required && !first.replay.from) return false
    if (original && original.replay !== first.replay.sha256) return false
  }
  const confirmed = claim.confirmation === "consistent" || claim.confirmation === "reproduced"
  const compared = claim.comparison && claim.comparison !== "uncertain"
  if (confirmed && !attempts.some((a) => a.kind === "confirmation")) return false
  if (compared && !attempts.some((a) => a.kind === "reference")) return false
  return attempts.every((a) => {
    if (a.check !== claim.id) return false
    const r = a.replay
    if (!r)
      return (
        a.outcome !== "pass" &&
        claim.outcome !== "pass" &&
        !(confirmed && a.kind !== "reference") &&
        !(compared && a.kind !== "confirmation")
      )
    if (!replaySchema.safeParse(r).success || r.name !== name) return false
    if (a.kind !== "candidate" && !sameReplay(first, a, id)) return false
    const matching = files?.(a).filter((f) => f.name === name)
    if (!matching) return true
    const file = matching[0]
    return (
      matching.length === 1 && !!file && file.sha256 === r.sha256 && file.size > 0 && file.size <= replayLimit
    )
  })
}
