import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canChallenge,
  repeatedIssue,
  reviewRequests,
  type Challenge,
  wordingNotes,
  attachWordingNote,
} from "../src/review.ts"
import type { Aim, Finding, Row } from "../src/model.ts"

test("wording opinions only annotate a reviewable public quote at the same width", () => {
  const row: Row = {
    check: "agent",
    id: "name",
    title: "Submit button",
    expected: "A Spanish name",
    width: 390,
    time: 123,
    actual: "The accessible name was “Save”.",
    source: "browser",
    status: "review",
    wording: "Save",
  }
  const rows: Row[] = [{ ...row, width: 1280 }, { ...row, check: "reviewer", quality: true }, row]
  const note = {
    checkpoint: "name",
    quote: "Save",
    conclusion: "contradicts" as const,
    explanation: "English word. Canary",
  }
  const clean = (s: string) => s.replace("Canary", "[redacted]")
  assert.deepEqual(wordingNotes([{ ...note, quote: "Safeguard" }], [row], 390, clean), [])
  assert.deepEqual(wordingNotes([note, note], [row], 390, clean), [])
  assert.deepEqual(wordingNotes([note], [{ ...row, wording: undefined }], 390, clean), [])
  assert.deepEqual(wordingNotes([note], [{ ...row, status: "fail" }], 390, clean), [])
  assert.deepEqual(wordingNotes([note], [{ ...row, source: "observation" }], 390, clean), [])
  const annotations = wordingNotes([note], [row], 390, clean)
  assert.equal(annotations.length, 1)
  assert(!attachWordingNote(rows, { ...annotations[0]!, width: 800 }))
  assert(attachWordingNote(rows, annotations[0]!))
  assert(rows.slice(0, 2).every((r) => !r.wordingReview))
  assert.deepEqual(row.wordingReview, { conclusion: "contradicts", explanation: "English word. [redacted]" })
  assert.equal(row.status, "review")
  assert.equal(row.actual, "The accessible name was “Save”.")
})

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

test("repeated quality advice on the same control is kept once", () => {
  const regions = [{ x: 0.1, y: 0.5, width: 0.55, height: 0.04 }]
  const a = {
    title: "Delivery windows lack start and end times",
    actual: "Only morning and afternoon appear in the dropdown with no start and end times shown.",
    regions,
  }
  const b = {
    title: "Delivery windows have no start and end times",
    actual: "The dropdown shows only morning and afternoon with no start or end times.",
    regions,
  }
  assert(repeatedIssue(a, b))
  assert(!repeatedIssue(a, { ...b, regions: [{ ...regions[0]!, x: 0.3 }] }))
  assert(!repeatedIssue(a, { ...b, actual: "Tab does not reach either available option." }))
  assert(!repeatedIssue(a, { ...b, title: "The selected delivery window is lost on reload" }))
  assert(!repeatedIssue(a, { ...b, regions: undefined }))
  assert(repeatedIssue({ ...a, regions: undefined }, { ...a, regions: undefined }))
})
