import { z } from "zod"
import { checkpointId, wordingReview, type Aim, type Finding, type Row, type WordingNote } from "./model.ts"

export const wordingAnswer = wordingReview.extend({
  checkpoint: checkpointId,
  quote: z.string().min(1).max(320),
})

// Reviewer opinions travel separately from measurements. Require the exact
// public words from the same observation. Never bind to a hidden value,
// partial quote, failed literal comparison or another screen width.
export function wordingNotes(
  answers: z.infer<typeof wordingAnswer>[],
  findings: Finding[],
  width: number,
  clean: (s: string) => string,
): WordingNote[] {
  const pending = new Map(
    findings
      .filter((f) => f.source === "browser" && f.status === "review" && f.wording)
      .map((f) => [f.id, f.wording]),
  )
  return answers.flatMap(({ checkpoint: id, quote, conclusion, explanation }) => {
    if (pending.get(id) !== quote || answers.filter((a) => a.checkpoint === id).length !== 1) return []
    const reason = clean(explanation).trim().slice(0, 400)
    return reason ? [{ id, width, review: { conclusion, explanation: reason } }] : []
  })
}

export function attachWordingNote(rows: Row[], note: WordingNote) {
  const row = rows.find(
    (r) => r.id === note.id && r.width === note.width && r.check === "agent" && !r.quality,
  )
  if (row?.wording && row.status === "review" && row.source === "browser") {
    row.wordingReview = note.review
    return true
  }
  return false
}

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

// Keep a repeated observation on the same element out of the ticket list.
// Matching position alone is weak evidence. Different issues on the same
// control and similar issues on distinct controls must remain independent.
type Reported = Pick<Finding, "title" | "actual" | "regions">
function words(s: string) {
  return new Set((s.toLowerCase().match(/[\p{Letter}\p{Number}]+/gu) ?? []).filter((w) => w.length >= 3))
}
function overlap(a: string, b: string) {
  const x = words(a),
    y = words(b)
  const count = [...x].filter((w) => y.has(w)).length
  return count >= 4 && count >= 0.65 * Math.max(x.size, y.size)
}
export function repeatedIssue(a: Reported, b: Reported) {
  const first = a.regions?.[0],
    second = b.regions?.[0]
  if (first && second) {
    if (
      Math.abs(first.x - second.x) > 0.005 ||
      Math.abs(first.y - second.y) > 0.005 ||
      Math.abs(first.width - second.width) > 0.005 ||
      Math.abs(first.height - second.height) > 0.005
    )
      return false
    return (
      (a.title === b.title && a.actual === b.actual) ||
      (overlap(a.title, b.title) && overlap(a.actual, b.actual))
    )
  }
  return a.title === b.title && a.actual === b.actual
}
