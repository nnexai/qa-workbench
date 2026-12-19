import { z } from "zod"
import { checkpointId, type Aim, type Finding } from "./model.ts"

export const challengeSchema = z.strictObject({
  id: checkpointId,
  reason: z.enum(["duplicate", "outside-request"]),
  evidence: checkpointId,
  explanation: z.string().trim().min(1).max(400),
})
export type Challenge = z.infer<typeof challengeSchema>

// The reviewer can repair a missed requirement. It cannot turn arbitrary
// release advice into a new acceptance criterion or overwrite a measurement.
export function reviewRequests(proposals: Aim[], goal: string, required: Aim[], findings: Finding[]) {
  const requests: Aim[] = []
  const skipped: string[] = []
  for (const p of proposals) {
    const original = required.find((c) => c.id === p.id)
    if (requests.some((c) => c.id === p.id) || findings.some((f) => f.id === p.id))
      skipped.push(`${p.id} already has a measurement or pending request.`)
    else if (!original && (!p.requirement || !goal.includes(p.requirement)))
      skipped.push(`${p.id} has no matching quote from the request.`)
    else requests.push(original ?? p)
  }
  return { requests, skipped }
}

export function canChallenge(c: Challenge, added: Aim[], findings: Finding[]) {
  return (
    added.some((a) => a.id === c.id) &&
    !findings.some((f) => f.id === c.id) &&
    findings.some(
      (f) =>
        f.id === c.evidence &&
        (f.status === "pass" || f.status === "fail") &&
        (f.source === "browser" || f.source === "audit"),
    )
  )
}
