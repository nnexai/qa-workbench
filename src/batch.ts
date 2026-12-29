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
  remaining?: boolean
  allowModels?: boolean
}

type Prior = NonNullable<Batch["items"][number]["before"]>
type Queue = Map<string, { p: Plan; test: SavedCase }>
function collectionStatus(group: ReturnType<typeof getCollection>, tests?: SavedCase[]) {
  return caseHistory(recordedHistory(group.runs), tests).status(group)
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
const staleReason = "The setup has changed since this test was saved."

function blocked(status: BatchReadiness["status"], allowModels?: boolean) {
  if (status === "separate") return "Submissions must be run separately."
  if (status === "agent" && !allowModels) return "Enable agent tests to include model calls."
}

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
  if (p.revision !== test.revision) throw new ReviewNeeded(name, staleReason)
  return p
}

export type BatchReadiness = {
  name: string
  updated?: string
  status: "ready" | "agent" | "separate" | "review" | "unavailable" | "withdrawn"
  withdrawn?: string
  reason?: string
  simulated?: true
  before?: Prior
}

// Keep rebuilt plans private. A remaining run uses this same readiness pass,
// rebuilt at launch, so its exclusions never depend on a caller's skip list.
async function readiness(
  status: CollectionStatus,
  options: Pick<BatchSelection, "remaining" | "allowModels">,
) {
  const cfg = config()
  const tests: BatchReadiness[] = []
  const queue: Queue = new Map()
  for (const row of status.tests) {
    const { name, withdrawn } = row
    if (options.remaining && row.latest?.verdict === "pass") continue
    const before = options.remaining && prior(row)
    const identity = before ? { name, before } : { name }
    let updated: string | undefined
    try {
      const test = loadCase(name)
      updated = test.updated
      if (updated !== row.updated) throw new ReviewNeeded(name, "The saved test changed. Preview it again.")
      if (withdrawn) {
        tests.push({ name, updated, status: "withdrawn", withdrawn: withdrawn.id, reason: withdrawnReason })
        continue
      }
      if (row.stale) throw new ReviewNeeded(name, staleReason)
      const mode = batchOptions(test, cfg)
      if (mode.status !== "separate") {
        const p = await batchPlan(test, mode.status === "agent", cfg)
        if (options.remaining && !blocked(mode.status, options.allowModels)) queue.set(name, { p, test })
      }
      tests.push({ ...identity, updated, ...mode })
    } catch (error) {
      tests.push({
        ...identity,
        updated,
        status: updated ? "review" : "unavailable",
        reason: error instanceof ReviewNeeded ? error.reason : explain(error),
      })
    }
  }
  const skipped: Batch["skipped"] = []
  if (options.remaining) {
    for (const t of tests) {
      const reason = t.reason ?? blocked(t.status, options.allowModels)
      if (reason) skipped.push({ name: t.name, reason })
    }
  }
  return { tests, skipped, queue }
}

export async function previewBatch(
  id: string,
  revision?: string,
  options: Pick<BatchSelection, "remaining" | "allowModels"> = {},
) {
  const group = getCollection(id)
  if (revision && group.revision !== revision)
    throw new InputError("The collection changed. Reopen it and choose the tests again.")
  const status = collectionStatus(group)
  const { tests, queue, skipped } = await readiness(status, options)
  return {
    format: "qa.collection.preview/v1",
    collection: id,
    revision: group.revision,
    tests,
    ...(options.remaining && {
      remaining: true,
      summary: status.summary,
      items: tests
        .filter((t) => queue.has(t.name))
        .map((t) => ({ test: t.name, ...(t.before && { before: t.before }) })),
      skipped,
    }),
  }
}

// Build the complete queue before opening a page. Only saved plans can run
// here. A stale environment, a new agent plan or a submission needs its own preview.
export async function beginBatch(selection: BatchSelection) {
  if (selection.remaining && selection.recheck)
    throw new InputError("Choose either remaining tests or a recheck.")
  const group = getCollection(selection.id)
  if (selection.revision && group.revision !== selection.revision)
    throw new InputError("The collection changed. Reopen it and choose the tests again.")
  if (active()) throw new InputError("A run is already in progress.")
  const status = collectionStatus(group)
  const rows = new Map(status.tests.map((row) => [row.name, row]))
  const remaining = selection.remaining ? await readiness(status, selection) : undefined
  const before = (name: string) => (selection.recheck || remaining ? prior(rows.get(name)) : undefined)
  const choices =
    selection.tests ??
    group.tests
      .filter((name) => (remaining ? remaining.queue.has(name) : !selection.recheck || before(name)))
      .map((name) => ({ name, updated: rows.get(name)?.updated, previous: before(name)?.run }))
  if (!choices.length)
    throw new InputError(
      remaining
        ? "No eligible tests remain."
        : selection.recheck
          ? "No completed tests need rechecking."
          : "Choose at least one saved test.",
    )
  const cfg = config()
  const queue: Queue = new Map()
  const skipped: Batch["skipped"] = remaining?.skipped ?? []
  for (const choice of choices) {
    const { name } = choice
    if (!group.tests.includes(name) || queue.has(name))
      throw new InputError("Choose each test once from this collection.")
    if (remaining) {
      const entry = remaining.queue.get(name)
      if (!entry)
        throw new InputError(name + " · " + (skipped.find((t) => t.name === name)?.reason ?? "Already passed."))
      if (choice.updated !== entry.test.updated || choice.previous !== before(name)?.run)
        throw new InputError("A selected test or previous result changed. Reopen the collection.")
      queue.set(name, entry)
      continue
    }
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
    const reason = blocked(mode, selection.allowModels)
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
    remaining: selection.remaining ? true : undefined,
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
        const row = collectionStatus(latest, [test]).tests.find((t) => t.name === test.name)
        if (row?.withdrawn) throw new InputError(test.name + " · " + withdrawnReason)
        if ((entry.before || remaining) && row?.latest?.id !== entry.before?.run)
          throw new InputError("The previous result changed during this batch. Reopen the collection.")
        // A shared test can have separate results for different releases.
        current = start(p, {
          previous: entry.before?.run ?? (remaining ? null : undefined),
          saved: test.name,
          collections: [group.id],
        })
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
