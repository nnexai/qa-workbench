import type { Models, Role, Verdict } from "./model.ts"
import type { usageTotals } from "./metrics.ts"

export const resultRatings = {
  useful: "Answered my question",
  incomplete: "Missing evidence",
  misleading: "Misleading result",
  blocked: "Blocked by setup",
}
export const reviewRatings = {
  helpful: "Helpful",
  "too-strict": "Too strict",
  "missed-issue": "Missed an issue",
  unsupported: "Unsupported claim",
}
export const conclusions = {
  met: "Requirement met",
  "not-met": "Requirement not met",
  unclear: "Needs more evidence",
}

export type ResultRating = keyof typeof resultRatings
export type ReviewRating = keyof typeof reviewRatings
export type Conclusion = keyof typeof conclusions
export type Feedback<T extends string> = { rating: T; note?: string; at: string }
export type Candidate = NonNullable<Models[Role]> & { via: Role }
export type SecondOpinion = {
  conclusion: Conclusion
  reason: string
  evidence: string[]
  concerns: { description: string; ref?: string; requirement?: string }[]
}
export type LabReview = Candidate & {
  id: string
  status: "running" | "complete" | "error" | "cancelled"
  started: string
  ended?: string
  durationMs?: number
  evidenceHash: string
  promptHash: string
  usage: ReturnType<typeof usageTotals>
  answer?: SecondOpinion
  error?: string
  feedback?: Feedback<ReviewRating>
  stopping?: boolean
}
export type Evaluation = {
  id: string
  ended: string
  revision: string | null
  feedback?: Feedback<ResultRating> & { resolvedAt?: string }
  reviews: LabReview[]
}

// Only an explicit human judgment puts a result on hold. Second opinions
// remain advisory and never open or close an evidence review on their own.
export function openFeedback(feedback: Evaluation["feedback"]) {
  if (feedback && feedback.rating !== "useful" && !feedback.resolvedAt) return feedback.rating
}
export type LabView = Evaluation & {
  format: "qa.lab/v1"
  verdict: Verdict
  behavior: Verdict
  choices: Candidate[]
  unavailable?: string
  evidence?: { hash: string; count: number; omitted: number; frozen: boolean }
  promptHash: string
}

// A retry replaces a previous answer from the same model setting. Never
// compare different evidence or instructions as though they were identical.
export function latestOpinions(reviews: LabReview[], evidenceHash?: string, promptHash?: string) {
  const seen = new Set<string>()
  return [...reviews].reverse().filter((r) => {
    if (
      r.status !== "complete" ||
      !r.answer ||
      r.evidenceHash !== evidenceHash ||
      r.promptHash !== promptHash
    )
      return false
    const key = r.model + "/" + r.thinking
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function applicable(review: LabReview) {
  return !review.feedback || review.feedback.rating === "helpful"
}
