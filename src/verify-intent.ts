import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { getRun, read, runDir, runPath, withRunEdit, write } from "./local.ts"
import type { Run, Verdict } from "./model.ts"
import { identity, live } from "./process-owner.ts"
import type { SavedReplay } from "./promote-verify.ts"
import type { start } from "./run.ts"
import { combined, promoteRun, readReplay, type Replay } from "./verify-as.ts"

// The user's request to save one run and replay it. It lives beside that run,
// so a reloaded page or a restarted server can still say what became of it.
type Intent = {
  name: string
  owner: string
  phase: "waiting" | "saving" | "settled"
  saved?: boolean
  replay?: SavedReplay
}
export type Followup = {
  name: string
  /** Absent while it is unknown. */
  saved?: boolean
  replay: Omit<Replay, "status"> & { status: Replay["status"] | "working" }
  /** The run and its replay together, once both are settled. */
  outcome?: Verdict
}

const file = (id: string) => join(runPath(id), "verify-as.json")
const self = () => identity(process.pid)
const working = new Set<string>()

/**
 * Save this run when it ends and start one replay. Only the caller that started
 * the run may follow it, and nothing resumes an intent, so no request, reload
 * or restart can start a second replay.
 */
export function follow({ id, done, stop }: ReturnType<typeof start>, name: string, signal: AbortSignal) {
  const intent: Intent = { name, owner: self(), phase: "waiting" }
  const note = (next: Partial<Intent> = {}) => withRunEdit(id, () => write(file(id), Object.assign(intent, next)))
  try {
    note()
  } catch (e) {
    stop()
    throw e
  }
  working.add(id)
  return done
    .then(async (run) => {
      // Note this first. A crash from here on leaves an uncertain result, not a second try.
      note({ phase: "saving" })
      const { saved, replay } = await promoteRun(run, name, signal)
      note({ phase: "settled", saved: !!saved, replay })
    })
    .catch(() => console.error("Could not finish saving and verifying a run. Check disk access."))
    .finally(() => working.delete(id))
}

async function replayOf(id: string, { name, owner, phase, replay }: Intent): Promise<Followup["replay"]> {
  if (replay) return replay.status === "queued" ? readReplay(replay.id, name) : replay
  if (owner === self() ? working.has(id) : live(owner)) return { status: "working" }
  return phase === "waiting"
    ? { status: "not-started", reason: "Workbench stopped before the test was saved." }
    : { status: "unknown", reason: "Workbench stopped while saving it." }
}

/** What became of the request to save and verify this run, if there was one. */
export async function followup(run: Run): Promise<Followup | undefined> {
  if (!existsSync(file(run.id))) return
  const intent: Intent = read(file(run.id))
  const replay = await replayOf(run.id, intent)
  const settled = replay.status !== "working" && replay.status !== "running"
  return {
    name: intent.name,
    saved: intent.saved ?? (replay.status === "not-started" ? false : undefined),
    replay,
    outcome: settled
      ? combined([run.verdict === "running" ? "inconclusive" : run.verdict, replay.verdict ?? "inconclusive"])
      : undefined,
  }
}

/** The agent run behind a replay. A passing report must not hide how that run ended. */
export function originalRun(report: string) {
  for (const id of readdirSync(runDir)) {
    try {
      if (!existsSync(file(id))) continue
      const { replay }: Intent = read(file(id))
      if (replay?.status === "queued" && replay.id === report) return { id, verdict: getRun(id).verdict }
    } catch {
      /* An unrelated or damaged directory does not hide the others. */
    }
  }
}
