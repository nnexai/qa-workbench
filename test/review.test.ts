import { test } from "node:test"
import assert from "node:assert/strict"
import { canChallenge, reviewRequests, type Challenge } from "../src/review.ts"
import type { Aim, Finding } from "../src/model.ts"

test("review proposals cannot erase a measured failure or widen a requirement by themselves", () => {
  const goal = "Keep the label after refresh."
  const existing: Aim = { id: "keep", title: "Label", expected: "Still shown" }
  const pending: Aim = { id: "refresh", title: "Refresh", expected: "Reload the page." }
  const failed: Finding = { ...existing, status: "fail", source: "browser", actual: "Label disappeared" }
  const extra = {
    id: "again",
    title: "Re-read the label",
    expected: "Still shown",
    requirement: "Keep the label",
  }
  const { requests, skipped } = reviewRequests(
    [
      existing,
      extra,
      { ...pending, expected: "A different test" },
      extra,
      { ...extra, id: "rename", requirement: "Edit the label" },
      { ...extra, id: "size", requirement: undefined },
    ],
    goal,
    [existing, pending],
    [failed],
  )
  assert.deepEqual(requests, [extra, pending])
  assert.equal(skipped.length, 4)
  const c: Challenge = {
    id: "again",
    reason: "duplicate",
    evidence: "keep",
    explanation: "Already measured.",
  }
  assert(canChallenge(c, [extra], [failed]))
  assert(!canChallenge({ ...c, id: "refresh" }, [extra], [failed]))
  assert(!canChallenge({ ...c, id: "keep" }, [extra], [failed]))
  assert(!canChallenge(c, [extra], [{ ...failed, source: "observation" }]))
  assert(!canChallenge(c, [extra], [{ ...failed, status: "inconclusive" }]))
  assert(!canChallenge(c, [extra], [failed, { ...failed, id: "again" }]))
})
