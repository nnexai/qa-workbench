import { z } from "zod"
import { InputError } from "../model.ts"
import { cleanupPlan, pendingCleanups, retryCleanup } from "./staging-cleanup.ts"

const base = "/api/android/cleanup"
const submission = z.strictObject({
  run: z.uuidv4(),
  expect: z.string().regex(/^[0-9a-f]{64}$/, "Review this cleanup again before submitting."),
  allowCommit: z.literal(true),
})

export type CleanupList = ReturnType<typeof pendingCleanups>
export type CleanupReview =
  | { state: "ready"; plan: ReturnType<typeof cleanupPlan> }
  /** Its job or an earlier submission still owns the record. */
  | { state: "active" }
  /** There is no record. This says nothing about the data on the backend. */
  | { state: "missing" }
  | { state: "unreadable" }
  /** The record is intact, but may not be used with the current settings. */
  | { state: "blocked"; reason: string }

function review(run: string): CleanupReview {
  const entry = pendingCleanups().outstanding.find((item) => item.run === run)
  if (!entry) return { state: "missing" }
  if ("unreadable" in entry) return { state: "unreadable" }
  if (entry.busy) return { state: "active" }
  try {
    return { state: "ready", plan: cleanupPlan(run) }
  } catch (e) {
    if (e instanceof InputError) return { state: "blocked", reason: e.message }
    throw e
  }
}

/** Reads local records only. A view never contacts the backend. */
export function cleanupGet(path: string): CleanupList | CleanupReview {
  return path === base ? pendingCleanups() : review(z.uuidv4("Invalid run ID.").parse(path.slice(base.length + 1)))
}

/** The same two values as the CLI. The destination comes from the record. */
export function cleanupPost(raw: unknown) {
  const { run, expect } = submission.parse(raw)
  return retryCleanup(run, expect)
}
