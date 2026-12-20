import { randomUUID } from "node:crypto"
import { getCollection, saveBatch } from "./collections.ts"
import { config, loadCase } from "./local.ts"
import { explain, InputError, type Batch, type Plan, type SavedCase } from "./model.ts"
import { plan, resolve } from "./plan.ts"
import { active, history, start } from "./run.ts"
import { caseHistory } from "./case-history.ts"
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
function outstanding(group: ReturnType<typeof getCollection>, tests?: SavedCase[]) {
  const members = new Set(group.runs)
  const status = caseHistory(
    history().filter((r) => members.has(r.id)),
    tests ?? group.tests.map(loadCase),
  ).status(group)
  const open = new Map<string, Prior>()
  for (const { name, latest } of status.tests) {
    if (
      latest &&
      (latest.verdict === "fail" || latest.verdict === "review" || latest.verdict === "inconclusive")
    )
      open.set(name, { run: latest.id, verdict: latest.verdict })
  }
  return open
}

// Build the complete queue before opening a page. Only saved plans can run
// here. A stale environment, a new agent plan or a submission needs its own preview.
export async function beginBatch(selection: BatchSelection) {
  const group = getCollection(selection.id)
  if (selection.revision && group.revision !== selection.revision)
    throw new InputError("The collection changed. Reopen it and choose the tests again.")
  if (active()) throw new InputError("A run is already in progress.")
  const open = selection.recheck
    ? outstanding(
        group,
        selection.tests?.map(({ name }) => loadCase(name)),
      )
    : undefined
  const choices =
    selection.tests ??
    group.tests
      .filter((name) => !open || open.has(name))
      .map((name) => ({ name, updated: undefined, previous: open?.get(name)?.run }))
  if (!choices.length)
    throw new InputError(open ? "No completed tests need rechecking." : "Choose at least one saved test.")
  const cfg = config()
  const queue = new Map<string, { p: Plan; test: SavedCase }>()
  const skipped: { name: string; reason: string }[] = []
  for (const choice of choices) {
    const { name } = choice
    if (!group.tests.includes(name) || queue.has(name))
      throw new InputError("Choose each test once from this collection.")
    if (open && (!choice.previous || open.get(name)?.run !== choice.previous))
      throw new InputError("The previous result changed. Reopen the collection before rechecking.")
    if (!open && choice.previous) throw new InputError("Use previous results only for a recheck.")
    const test = loadCase(name)
    if (choice.updated !== undefined && test.updated !== choice.updated)
      throw new InputError("A selected test changed. Review the current selection.")
    const req = test.request
    const site = resolve(req.target, cfg)
    const model = !!(req.agentPlan || req.usePi || req.checks?.includes("agent"))
    const submission =
      test.requiresCommit || site.env.checks.some((c) => req.checks?.includes(c.id) && c.effect === "commit")
    const reason = submission
      ? "Submissions must be run separately."
      : model && !selection.allowModels
        ? "Enable agent tests to include model calls."
        : undefined
    if (reason) {
      if (selection.tests) throw new InputError(name + " · " + reason)
      skipped.push({ name, reason })
      continue
    }
    if (model && !req.agentPlan)
      throw new InputError(name + " needs a saved agent plan. Preview it separately.")
    const p = await plan({ ...req, usePi: model }, cfg, undefined, { prepared: test.prepared })
    if (p.effect === "commit" || p.coverageGaps.length || (p.caseRevision ?? p.revision) !== test.revision)
      throw new InputError(
        name + " needs a fresh review. Preview it separately before running the collection.",
      )
    queue.set(name, { p, test })
  }
  if (!queue.size)
    throw new InputError(
      "No eligible saved tests. Use --agent for model calls. Submissions always run separately.",
    )
  const state: Batch = {
    id: randomUUID(),
    started: new Date().toISOString(),
    recheck: open ? true : undefined,
    items: [...queue.keys()].map((test) => ({ test, before: open?.get(test) })),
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
        if (entry.before && outstanding(latest, [test]).get(test.name)?.run !== entry.before.run)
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
