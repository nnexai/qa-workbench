import { signature } from "./case-history.ts"
import { storeTest } from "./collections.ts"
import { config, hasCase, loadCase } from "./local.ts"
import { explain, InputError, type Plan, type Request, type SavedCase } from "./model.ts"
import { frozen, plan, resolvePlan } from "./plan.ts"
import { active, preparePromotion, type PromoteOptions } from "./run.ts"
import { background, prepareJob } from "./verify/jobs.ts"
import { latestRecords } from "./verify/records.ts"

/** What is known about the replay of a test that is already saved. None of these is a pass. */
export type SavedReplay = { status: "queued"; id: string } | { status: "not-started" | "unknown"; reason: string }

const refuse = (text: string) => new InputError(text + " Nothing was saved.")

// Refuse here what a deployment check would refuse later, so that asking for
// both never leaves a saved test that could not have been verified.
async function checkScope(next: Plan, request: Request) {
  const { env } = resolvePlan(next)
  if (!Object.hasOwn(config().environments, next.target) || env.builtin || env.localOnly)
    throw refuse("Save and verify needs a configured website environment.")
  if (next.effect === "commit") throw refuse("Submissions must be run separately.")
  if (next.skills?.some((use) => env.skills?.some((s) => s.name === use.name && s.kind === "simulated")))
    throw refuse("A simulated setup cannot verify a deployment.")
  if (!next.widths.length) {
    const sources = next.checks.flatMap((c) => c.sources ?? [])
    if (!sources.length || sources.some((s) => s.kind !== "http"))
      throw refuse("Only recordings and HTTP comparisons can be verified here.")
  }
  // The replay rebuilds this plan from the saved request alone.
  const rebuilt = await plan({ ...request, usePi: false })
  if (rebuilt.revision !== next.revision || Object.keys(rebuilt.models).length || rebuilt.coverageGaps.length)
    throw refuse("The environment changed or this test cannot be replayed without a model.")
}

/** One ordinary verification, limited to a single saved test. */
export const replayJob = ({ name, request }: SavedCase) => ({
  input: { format: "qa.verify/v1", environment: request.target, tests: [name], title: "Saved test · " + name },
})

// Hand exactly this definition to a detached verification. A ready row means
// its revision still matches the environment. The stamp covers the row, and
// the worker plans again, so a later change cannot start either.
export async function verifySaved(
  saved: SavedCase,
  signal?: AbortSignal,
  queue = background,
): Promise<SavedReplay> {
  let stamp: string | undefined
  const completed = new Set<string>()
  try {
    const job = replayJob(saved)
    const preview = await prepareJob(job)
    const subject = preview.subjects[0]
    if (subject && "blocked" in subject) throw new InputError(subject.blocked)
    const changed = () => new InputError("The saved test changed before its replay. Review it before running.")
    if (preview.subjects.length !== 1 || subject?.kind !== "environment" || subject.id !== saved.request.target)
      throw changed()
    const [row, ...others] = subject.plan.tests
    if (!row || others.length || row.name !== saved.name || row.updated !== saved.updated || row.identity !== signature(saved))
      throw changed()
    if (row.status !== "ready") throw new InputError(row.reason ?? "Review the saved test before running it.")
    if (signal?.aborted) throw new InputError("The page was closed before the replay started.")
    // A busy runner would only leave an inconclusive report behind.
    if (active()) throw new InputError("Another run is in progress. Run this test when it finishes.")
    // Identical retests can have the same stamp. A past pass is never an
    // acknowledgement of the call below.
    for (const r of latestRecords()) if (r.stamp === preview.stamp && r.ended) completed.add(r.id)
    stamp = preview.stamp
    const { id } = await queue({ ...job, expect: stamp })
    return { status: "queued", id }
  } catch (e) {
    const reason = explain(e)
    if (!stamp) return { status: "not-started", reason }
    // Delivery can fail on either side of admission. Absence of a record
    // right now does not prove that the detached worker stopped.
    try {
      const known = latestRecords().find((r) => r.stamp === stamp && !completed.has(r.id))
      return known ? { status: "queued", id: known.id } : { status: "unknown", reason }
    } catch {
      return { status: "unknown", reason }
    }
  }
}

function stored(name: string, definition: string) {
  try {
    const saved = loadCase(name)
    return signature(saved) === definition ? saved : undefined
  } catch {
    return
  }
}

/** Save one recording or API comparison under a new name, then replay only that test. */
export async function promoteAndVerify(
  id: string,
  name: string,
  options: PromoteOptions = {},
  signal?: AbortSignal,
): Promise<{ saved: SavedCase; verification: SavedReplay }> {
  if (options.agent)
    throw refuse("An agent plan needs models on every run. Choose a recording, or save the plan without verifying it.")
  if (active()) throw refuse("Another run is in progress. Save and verify this test when it finishes.")
  const { plan: next } = await preparePromotion(id, name, options)
  const request = frozen(next)
  await checkScope(next, request)
  if (signal?.aborted) throw refuse("The page was closed.")
  if (hasCase(name)) throw refuse("That test name is already in use.")
  let saved: SavedCase
  try {
    saved = storeTest([name, request, next.revision], undefined, { run: id }, null)
  } catch (e) {
    // The definition is written before the collection index.
    const kept = stored(name, signature({ request, revision: next.revision }))
    if (!kept) throw e
    return { saved: kept, verification: { status: "not-started", reason: explain(e) } }
  }
  return { saved, verification: await verifySaved(saved, signal) }
}

/** The terminal's account of a replay. It names the next command and never a verdict. */
export function replayReceipt({ name, request }: SavedCase, replay: SavedReplay) {
  if (replay.status === "queued")
    return {
      ...replay,
      note: "The test is saved and its replay is queued. This is not a pass. Read the verdict in the report.",
      view: "#runs/report/" + replay.id,
      next: "qa verify --result " + replay.id + " --wait --brief",
    }
  return {
    ...replay,
    note:
      replay.status === "unknown"
        ? "The test is saved. Its replay may have started. Check the list before running it again."
        : "The test is saved but not verified. No replay started.",
    next: replay.status === "unknown" ? "qa verify --list" : "qa verify --environment " + request.target + " --tests " + name,
  }
}
