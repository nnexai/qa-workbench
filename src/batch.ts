import { randomUUID } from "node:crypto"
import { getCollection, saveBatch } from "./collections.ts"
import { config, loadCase } from "./local.ts"
import { explain, InputError, type Batch, type Plan, type SavedCase } from "./model.ts"
import { plan, resolve } from "./plan.ts"
import { active, start } from "./run.ts"

export type BatchSelection = {
  id: string
  revision?: string
  tests?: { name: string; updated: string }[]
  allowModels?: boolean
}

// Build the complete queue before opening a page. Only saved plans can run
// here. A stale environment, a new agent plan or a submission needs its own preview.
export async function beginBatch(selection: BatchSelection) {
  const group = getCollection(selection.id)
  if (selection.revision && group.revision !== selection.revision)
    throw new InputError("The collection changed. Reopen it and choose the tests again.")
  if (active()) throw new InputError("A run is already in progress.")
  const choices = selection.tests ?? group.tests.map((name) => ({ name, updated: undefined }))
  if (!choices.length) throw new InputError("Choose at least one saved test.")
  const cfg = config()
  const queue = new Map<string, { p: Plan; test: SavedCase }>()
  const skipped: { name: string; reason: string }[] = []
  for (const choice of choices) {
    const { name } = choice
    if (!group.tests.includes(name) || queue.has(name))
      throw new InputError("Choose each test once from this collection.")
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
    if (p.effect === "commit" || p.coverageGaps.length || p.revision !== test.revision)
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
    items: [...queue.keys()].map((test) => ({ test })),
    skipped,
  }
  let current: ReturnType<typeof start> | undefined
  let halted = false
  const stop = () => {
    halted = true
    current?.stop()
  }
  async function run() {
    for (const entry of state.items) {
      if (halted) break
      const { p, test } = queue.get(entry.test)!
      try {
        const latest = getCollection(group.id)
        if (!latest.tests.includes(test.name) || loadCase(test.name).updated !== test.updated)
          throw new InputError("A test was changed or removed during this batch.")
        current = start(p, { saved: test.name })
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
        if (result.verdict === "cancelled") halted = true
      } catch (e) {
        state.error = explain(e)
        if (entry.run) entry.verdict = "inconclusive"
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
