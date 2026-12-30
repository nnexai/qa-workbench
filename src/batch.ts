import { randomUUID } from "node:crypto"
import { getCollection, saveBatch } from "./collections.ts"
import { caseInventory, config, loadCase } from "./local.ts"
import { explain, InputError, type Batch, type Config, type Plan, type SavedCase } from "./model.ts"
import { plan, resolve } from "./plan.ts"
import { active, recordedHistory, start } from "./run.ts"
import { caseHistory, signature, type CollectionStatus } from "./case-history.ts"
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
  const site = resolve(req.target, cfg, req.path)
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
  status: Pick<CollectionStatus, "tests">,
  options: Pick<BatchSelection, "remaining" | "allowModels"> & { environment?: string },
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
      if (options.environment && test.request.target !== options.environment)
        throw new ReviewNeeded(name, "The test belongs to a different environment.")
      if (updated !== row.updated) throw new ReviewNeeded(name, "The saved test changed. Preview it again.")
      if (withdrawn) {
        tests.push({ name, updated, status: "withdrawn", withdrawn: withdrawn.id, reason: withdrawnReason })
        continue
      }
      if (row.stale) throw new ReviewNeeded(name, staleReason)
      const mode = batchOptions(test, cfg)
      if (options.environment && mode.simulated)
        throw new ReviewNeeded(name, "A simulated setup cannot verify a deployment.")
      if (mode.status !== "separate") {
        const p = await batchPlan(test, mode.status === "agent", cfg)
        if (options.environment && !p.widths.length) {
          const sources = p.checks.flatMap((c) => c.sources ?? [])
          if (!sources.length || sources.some((s) => s.kind !== "http"))
            throw new ReviewNeeded(name, "Only web journeys and HTTP tests run in a deployment check.")
        }
        if ((options.remaining || options.environment) && !blocked(mode.status, options.allowModels))
          queue.set(name, { p, test })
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

// A deployment is a selection of saved definitions, independent of collection
// membership. A test can belong to several releases, or to none at all.
function deploymentStatus(environment: string, cases: SavedCase[]) {
  const runs = recordedHistory().filter((r) => r.target === environment)
  return caseHistory(runs, cases).selection({ tests: cases.map((t) => t.name), runs: runs.map((r) => r.id) })
}

async function deployment(environment: string, selected?: string[]) {
  const { env } = resolve(environment)
  if (env.localOnly || env.builtin) throw new InputError("Choose a configured website environment.")
  const inventory = caseInventory()
  const matching = inventory.available.filter((t) => t.request.target === environment)
  const byName = new Map(matching.map((t) => [t.name, t]))
  const cases = (selected ?? [...byName.keys()].sort()).map((name) => {
    const saved = byName.get(name)
    if (!saved) throw new InputError(name + " is not a saved test for " + environment + ".")
    return saved
  })
  const { tests, queue } = await readiness(deploymentStatus(environment, cases), { environment })
  const preview = {
    format: "qa.environment.preview/v1" as const,
    environment,
    host: env.host,
    selected,
    available: matching.length,
    unreadable: inventory.unavailable.length,
    tests: tests.map((row, i) => {
      const saved = cases[i]!
      const prepared = queue.get(row.name)
      if (prepared && signature(prepared.test) !== signature(saved))
        throw new InputError("The saved test changed. Review the selection again.")
      return {
        ...row,
        identity: signature(saved),
        widths: prepared?.p.widths ?? saved.request.widths ?? env.widths,
        account: prepared?.p.account ?? saved.request.account,
        effect: prepared?.p.effect,
        screenshots: prepared?.p.screenshots,
        endpoints: prepared?.p.checks.flatMap((c) => (c.sources ?? []).filter((s) => s.kind === "http").map((s) => s.name)),
      }
    }),
  }
  return { preview, queue }
}

export async function previewDeployment(environment: string, selected?: string[]) {
  return (await deployment(environment, selected)).preview
}
export type Deployment = Awaited<ReturnType<typeof previewDeployment>>

export async function beginDeployment(plan: Deployment, progress: (state: Batch) => void) {
  const { preview, queue } = await deployment(plan.environment, plan.selected)
  if (JSON.stringify(preview) !== JSON.stringify(plan))
    throw new InputError("The deployment selection changed. Review it again.")
  const state: Batch = {
    id: randomUUID(),
    started: new Date().toISOString(),
    items: [...queue.keys()].map((test) => ({ test })),
    skipped: [],
  }
  return runQueue(queue, state, (_, { p, test }) => {
    const current = loadCase(test.name)
    if (p.target !== plan.environment || current.updated !== test.updated || signature(current) !== signature(test))
      throw new InputError("A saved journey changed during this deployment check.")
    if (deploymentStatus(plan.environment, [current]).tests[0]?.withdrawn)
      throw new InputError(test.name + " · " + withdrawnReason)
    // Keep comparisons attached to the saved test. Do not write a run into
    // every release collection that happens to contain its definition.
    return start(p, { saved: test.name, collections: [] })
  }, () => progress(state))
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
  return runQueue(queue, state, (entry, { p, test }) => {
    const latest = getCollection(group.id)
    if (!latest.tests.includes(test.name) || loadCase(test.name).updated !== test.updated)
      throw new InputError("A test was changed or removed during this batch.")
    // A correction changes the run's marker, not the collection revision.
    const row = collectionStatus(latest, [test]).tests.find((t) => t.name === test.name)
    if (row?.withdrawn) throw new InputError(test.name + " · " + withdrawnReason)
    if ((entry.before || remaining) && row?.latest?.id !== entry.before?.run)
      throw new InputError("The previous result changed during this batch. Reopen the collection.")
    return start(p, {
      previous: entry.before?.run ?? (remaining ? null : undefined),
      saved: test.name,
      collections: [group.id],
    })
  }, () => saveBatch(group.id, state))
}

function runQueue(
  queue: Queue,
  state: Batch,
  launch: (entry: Batch["items"][number], prepared: { p: Plan; test: SavedCase }) => ReturnType<typeof start>,
  publish: () => void,
) {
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
      const prepared = queue.get(entry.test)!
      try {
        current = launch(entry, prepared)
        entry.run = current.id
        entry.verdict = "running"
        try {
          publish()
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
        if (interruption(result)?.usageMayBeIncomplete || (prepared.p.agent && result.verdict === "cancelled"))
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
    publish()
    return state
  }
  return { id: state.id, done: run(), stop }
}
