import { randomUUID } from "node:crypto"
import { getCollection, saveBatch } from "./collections.ts"
import { config, loadCase } from "./local.ts"
import { explain, InputError, type Batch, type Config, type Plan, type SavedCase } from "./model.ts"
import { plan, resolve } from "./plan.ts"
import { active, recordedHistory, start } from "./run.ts"
import { caseHistory, type CollectionStatus } from "./case-history.ts"
import { behaviorVerdict, usageTotals, type Span } from "./metrics.ts"
import { interruption } from "./interruption.ts"

export type BatchSelection = {
  id: string
  revision?: string
  tests?: { name: string; updated: string; previous?: string }[]
  recheck?: boolean
  allowModels?: boolean
}

type Prior = NonNullable<Batch["items"][number]["before"]>
function collectionTests(group: ReturnType<typeof getCollection>, tests?: SavedCase[]) {
  const status = caseHistory(recordedHistory(group.runs), tests).status(group)
  return new Map(status.tests.map((row) => [row.name, row]))
}
function prior(row?: CollectionStatus["tests"][number]): Prior | undefined {
  const latest = row?.latest
  if (
    latest &&
    (latest.verdict === "fail" || latest.verdict === "review" || latest.verdict === "inconclusive")
  )
    return { run: latest.id, verdict: latest.verdict }
}
const withdrawnReason =
  "The latest expectation was withdrawn. Check the original run and correct the saved test."

function batchOptions(test: SavedCase, cfg: Config) {
  const req = test.request
  const site = resolve(req.target, cfg)
  const separate =
    test.requiresCommit || site.env.checks.some((c) => req.checks?.includes(c.id) && c.effect === "commit")
  const models = req.agentPlan || req.usePi || req.checks?.includes("agent")
  const simulated = (req.skills ?? req.agentPlan?.skills)?.some((use) =>
    site.env.skills?.some((s) => s.name === use.name && s.kind === "simulated"),
  )
  return {
    status: separate ? "separate" : models ? "agent" : "ready",
    ...(simulated ? { simulated: true as const } : {}),
  } as const
}

class ReviewNeeded extends InputError {
  reason: string
  constructor(name: string, reason: string) {
    super(name + " needs a fresh review. " + reason + " Preview it separately before running the collection.")
    this.reason = reason
  }
}

// Only rebuild an existing plan. Never ask a model to fill gaps or execute
// a lookup, sign-in or browser action while inspecting the collection.
async function batchPlan(test: SavedCase, models: boolean, cfg: Config) {
  const { request, name } = test
  if (models && !request.agentPlan) throw new ReviewNeeded(name, "This test needs a saved agent plan.")
  const p = await plan({ ...request, usePi: models }, cfg, undefined, { prepared: test.prepared })
  if (p.effect === "commit") throw new ReviewNeeded(name, "Submission now requires approval.")
  if (p.coverageGaps.length)
    throw new ReviewNeeded(name, "The current plan cannot cover every required check.")
  if (p.revision !== test.revision)
    throw new ReviewNeeded(name, "The setup has changed since this test was saved.")
  return p
}

export type BatchReadiness = {
  name: string
  updated?: string
  status: "ready" | "agent" | "separate" | "review" | "unavailable" | "withdrawn"
  withdrawn?: string
  reason?: string
  simulated?: true
}

export async function previewBatch(id: string, revision?: string) {
  const group = getCollection(id)
  if (revision && group.revision !== revision)
    throw new InputError("The collection changed. Reopen it and choose the tests again.")
  const cfg = config()
  const rows = collectionTests(group)
  const tests: BatchReadiness[] = []
  for (const name of group.tests) {
    let updated: string | undefined
    try {
      const test = loadCase(name)
      updated = test.updated
      const withdrawn = rows.get(name)?.withdrawn
      if (withdrawn) {
        tests.push({ name, updated, status: "withdrawn", withdrawn: withdrawn.id, reason: withdrawnReason })
        continue
      }
      const options = batchOptions(test, cfg)
      if (options.status !== "separate") await batchPlan(test, options.status === "agent", cfg)
      tests.push({ name, updated, ...options })
    } catch (error) {
      tests.push({
        name,
        updated,
        status: updated ? "review" : "unavailable",
        reason: error instanceof ReviewNeeded ? error.reason : explain(error),
      })
    }
  }
  return { format: "qa.collection.preview/v1", collection: id, revision: group.revision, tests }
}

// Build the complete queue before opening a page. Only saved plans can run
// here. A stale environment, a new agent plan or a submission needs its own preview.
export async function beginBatch(selection: BatchSelection) {
  const group = getCollection(selection.id)
  if (selection.revision && group.revision !== selection.revision)
    throw new InputError("The collection changed. Reopen it and choose the tests again.")
  if (active()) throw new InputError("A run is already in progress.")
  const rows = collectionTests(group)
  const before = (name: string) => (selection.recheck ? prior(rows.get(name)) : undefined)
  const choices =
    selection.tests ??
    group.tests
      .filter((name) => !selection.recheck || before(name))
      .map((name) => ({ name, updated: rows.get(name)?.updated, previous: before(name)?.run }))
  if (!choices.length)
    throw new InputError(
      selection.recheck ? "No completed tests need rechecking." : "Choose at least one saved test.",
    )
  const cfg = config()
  const queue = new Map<string, { p: Plan; test: SavedCase }>()
  const skipped: { name: string; reason: string }[] = []
  for (const choice of choices) {
    const { name } = choice
    if (!group.tests.includes(name) || queue.has(name))
      throw new InputError("Choose each test once from this collection.")
    if (rows.get(name)?.withdrawn) {
      if (selection.tests) throw new InputError(name + " · " + withdrawnReason)
      skipped.push({ name, reason: withdrawnReason })
      continue
    }
    if (selection.recheck && (!choice.previous || before(name)?.run !== choice.previous))
      throw new InputError("The previous result changed. Reopen the collection before rechecking.")
    if (!selection.recheck && choice.previous) throw new InputError("Use previous results only for a recheck.")
    const test = loadCase(name)
    if (choice.updated !== undefined && test.updated !== choice.updated)
      throw new InputError("A selected test changed. Review the current selection.")
    const { status: mode } = batchOptions(test, cfg)
    const reason =
      mode === "separate"
        ? "Submissions must be run separately."
        : mode === "agent" && !selection.allowModels
          ? "Enable agent tests to include model calls."
          : undefined
    if (reason) {
      if (selection.tests) throw new InputError(name + " · " + reason)
      skipped.push({ name, reason })
      continue
    }
    const p = await batchPlan(test, mode === "agent", cfg)
    queue.set(name, { p, test })
  }
  if (!queue.size)
    throw new InputError("No eligible saved tests. " + [...new Set(skipped.map((t) => t.reason))].join(" "))
  const state: Batch = {
    id: randomUUID(),
    started: new Date().toISOString(),
    recheck: selection.recheck ? true : undefined,
    items: [...queue.keys()].map((test) => ({ test, before: before(test) })),
    skipped,
  }
  let current: ReturnType<typeof start> | undefined
  let halted = false
  const stop = () => {
    halted = true
    current?.stop()
  }
  async function run() {
    const calls: Span[] = []
    for (const entry of state.items) {
      if (halted) break
      const { p, test } = queue.get(entry.test)!
      try {
        const latest = getCollection(group.id)
        if (!latest.tests.includes(test.name) || loadCase(test.name).updated !== test.updated)
          throw new InputError("A test was changed or removed during this batch.")
        // A correction changes the run's marker, not the collection revision.
        // Re-read it even when the caller selected an ordinary full batch.
        const row = collectionTests(latest, [test]).get(test.name)
        if (row?.withdrawn) throw new InputError(test.name + " · " + withdrawnReason)
        if (entry.before && prior(row)?.run !== entry.before.run)
          throw new InputError("The previous result changed during this batch. Reopen the collection.")
        // A shared test can have separate results for different releases.
        current = start(p, { previous: entry.before?.run, saved: test.name, collections: [group.id] })
        entry.run = current.id
        entry.verdict = "running"
        try {
          saveBatch(group.id, state)
        } catch (error) {
          stop()
          await current.done.catch(() => {})
          throw error
        }
        const result = await current.done
        entry.verdict = result.verdict
        entry.behavior = behaviorVerdict(result.rows, result.verdict)
        calls.push(...(result.trace ?? []).filter((span) => span.kind === "model"))
        state.usage = usageTotals(calls)
        if (interruption(result)?.usageMayBeIncomplete || (p.agent && result.verdict === "cancelled"))
          state.usageIncomplete = true
        if (result.verdict === "cancelled") halted = true
      } catch (e) {
        state.error = explain(e)
        if (entry.run) {
          entry.verdict = "inconclusive"
          entry.behavior = "inconclusive"
          state.usageIncomplete = true
        }
        break
      } finally {
        current = undefined
      }
    }
    state.ended = new Date().toISOString()
    if (halted) state.cancelled = true
    saveBatch(group.id, state)
    return state
  }
  return { id: state.id, done: run(), stop }
}
