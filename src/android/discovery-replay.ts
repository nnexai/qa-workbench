import { isDeepStrictEqual } from "node:util"
import { explain, InputError } from "../model.ts"
import { background, prepareJob } from "../verify/jobs.ts"
import { requestStop } from "../verify/records.ts"
import { describe, type Definition } from "./registry.ts"

/** A detached verification that was accepted, or why none is known to have started. */
export type Replay = { id: string } | { error: string }

// Hand one saved offline route to an ordinary verification job. The whole plan
// must equal what discovery saved, including the build, steps and emulator. A
// guest or staging binding is a difference too. The worker plans again and
// refuses another stamp, so a later replacement cannot start either. This
// never passes allowCommit.
type OfflineRoute = Pick<Definition, "name" | "info" | "journey">

export async function reviewedReplay(saved: OfflineRoute, signal: AbortSignal) {
  const job = { input: { format: "qa.verify/v1", android: saved.name } }
  const preview = await prepareJob(job)
  const subject = preview.subjects[0]
  if (subject && "blocked" in subject) throw new InputError(subject.blocked)
  if (preview.subjects.length !== 1 || subject?.kind !== "android" || !isDeepStrictEqual(subject.plan, describe(saved)))
    throw new InputError("The saved journey changed before its replay. Review it before running.")
  if (signal.aborted) throw new InputError("The search was stopped before its replay started.")
  return { ...job, expect: preview.stamp }
}

export async function replaySaved(saved: OfflineRoute, signal: AbortSignal): Promise<Replay> {
  try {
    const { id } = await background(await reviewedReplay(saved, signal))
    // Nobody was left to open the report. It still records the cancellation.
    if (signal.aborted)
      try { requestStop(id) } catch { /* It already ended. */ }
    return { id }
  } catch (e) {
    return { error: explain(e) }
  }
}
