import { readEvaluation } from "./lab-store.ts"
import type { Listing, Run } from "./model.ts"
import { behaviorVerdict } from "./metrics.ts"
import {
  applicable,
  latestOpinions,
  openFeedback,
  resultRatings,
  reviewRatings,
  type LabReview,
} from "./lab-types.ts"

// Keep a gap visible next to a green result. Individual opinions are
// advisory, and a human can explicitly reject an overreaching review.
export function evaluationHint(run: Run): { running: boolean; text: string; detail?: string } | null {
  if (!run.ended) return null
  const state = readEvaluation(run)
  const running = state.reviews.some((r) => r.status === "running")
  const rating = openFeedback(state.feedback)
  if (rating) return { running, text: "Your feedback · " + resultRatings[rating] }
  const last = state.reviews.findLast((r) => r.status === "complete" && r.answer)
  const answers = latestOpinions(state.reviews, last?.evidenceHash, last?.promptHash).filter(applicable)
  const behavior = behaviorVerdict(run.rows, run.verdict)
  const outcome = behavior === "pass" ? "met" : behavior === "fail" ? "not-met" : "unclear"
  const other = answers.find((r) => r.answer!.conclusion !== outcome)?.answer
  if (other) {
    const unanimous = answers.every((r) => r.answer!.conclusion === other.conclusion)
    const subject = answers.length > 1 ? answers.length + " reviews" : "A reviewer"
    const text = !unanimous
      ? "Reviewers disagree about the result."
      : other.conclusion === "unclear"
        ? subject + " found missing evidence."
        : subject + " reached a different conclusion."
    return { running, text, detail: other.reason }
  }
  const concern = answers.find((r) => r.answer!.concerns.length)?.answer?.concerns[0]
  if (concern)
    return { running, text: "A reviewer raised a concern about this test.", detail: concern.description }
  return running ? { running, text: "An independent review is in progress." } : null
}

function histogram<T extends string>(labels: Record<T, string>, values: (T | undefined)[]) {
  const counts = Object.fromEntries(Object.keys(labels).map((key) => [key, 0])) as Record<T, number>
  for (const key of values) if (key) counts[key]++
  return counts
}

function measurements(group: LabReview[]) {
  const finished = group.filter((r) => r.status === "complete")
  const durations = finished
    .flatMap((r) => (r.durationMs === undefined ? [] : [r.durationMs]))
    .sort((a, b) => a - b)
  const sum = (field: "total" | "calls" | "metered" | "priced" | "usd") =>
    group.reduce((n, r) => n + (r.usage[field] ?? 0), 0)
  return {
    attempts: group.length,
    completed: finished.length,
    errors: group.filter((r) => r.status === "error").length,
    cancelled: group.filter((r) => r.status === "cancelled").length,
    rated: finished.filter((r) => r.feedback).length,
    ratings: histogram(
      reviewRatings,
      finished.map((r) => r.feedback?.rating),
    ),
    medianMs: durations[Math.floor((durations.length - 1) / 2)],
    tokens: sum("total"),
    calls: sum("calls"),
    metered: sum("metered"),
    priced: sum("priced"),
    usd: sum("priced") ? Math.round(sum("usd") * 1e9) / 1e9 : undefined,
    estimated: group.some((r) => r.usage.pricing === "estimate" || r.usage.pricing === "mixed"),
  }
}

export function labSummary(runs: Listing[]) {
  const finished = runs.filter((r) => r.ended)
  const unreadable: string[] = []
  const followUp: {
    id: string
    verdict: Listing["verdict"]
    rating: NonNullable<ReturnType<typeof openFeedback>>
    at: string
  }[] = []
  const judged = finished.flatMap((row) => {
    try {
      const data = readEvaluation(row)
      if (!data.feedback && !data.reviews.length) return []
      const rating = openFeedback(data.feedback)
      if (rating && !row.mark?.correction)
        followUp.push({ id: row.id, verdict: row.verdict, rating, at: data.feedback!.at })
      // Agreement is only meaningful on the same record, evidence and
      // instructions. Collapse retries to one latest opinion per setting.
      const sets = new Map<string, Map<string, LabReview>>()
      for (const r of data.reviews)
        if (r.status === "complete" && r.answer) {
          const group = r.evidenceHash + "/" + r.promptHash
          const seen = sets.get(group) ?? new Map()
          seen.set(r.model + "/" + r.thinking, r)
          sets.set(group, seen)
        }
      const comparisons = [...sets.values()]
        .filter((s) => s.size > 1)
        .map((s) => {
          const choices = [...s.values()].map(({ id, model, thinking, answer }) => ({
            id,
            model,
            thinking,
            conclusion: answer!.conclusion,
          }))
          return { agree: new Set(choices.map((c) => c.conclusion)).size === 1, choices }
        })
      return [
        {
          id: row.id,
          verdict: row.verdict,
          result: data.feedback?.rating,
          resolvedAt: data.feedback?.resolvedAt,
          reviews: data.reviews,
          comparisons,
        },
      ]
    } catch {
      unreadable.push(row.id)
      return []
    }
  })
  const groups = new Map<string, LabReview[]>()
  for (const row of judged)
    for (const review of row.reviews) {
      const key = [review.model, review.thinking, review.promptHash].join("/")
      const group = groups.get(key) ?? []
      group.push(review)
      groups.set(key, group)
    }
  const comparisons = judged.flatMap((j) => j.comparisons)
  return {
    format: "qa.lab.summary/v1",
    completed: finished.length,
    followUp: followUp.sort((a, b) => b.at.localeCompare(a.at)),
    unreadable,
    rated: judged.filter((j) => j.result).length,
    ratings: histogram(
      resultRatings,
      judged.map((j) => j.result),
    ),
    compared: comparisons.length,
    disagreed: comparisons.filter((c) => !c.agree).length,
    models: [...groups.values()].map((group) => {
      const { model, thinking, promptHash } = group[0]!
      return { model, thinking, promptHash, ...measurements(group) }
    }),
    runs: judged.map(({ reviews, ...row }) => ({
      ...row,
      reviews: reviews.map(({ id, status, model, thinking, answer, feedback }) => ({
        id,
        status,
        model,
        thinking,
        conclusion: answer?.conclusion,
        rating: feedback?.rating,
      })),
    })),
  }
}
