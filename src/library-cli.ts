import { z } from "zod"
import { beginBatch, previewBatch } from "./batch.ts"
import { caseHistory, type CollectionStatus } from "./case-history.ts"
import { cliArgs, csv, objectInput } from "./cli-input.ts"
import { collections, editCollection, forgetTest, getCollection, memberships } from "./collections.ts"
import { connect, live } from "./live.ts"
import { init, loadCase } from "./local.ts"
import { matchesCase } from "./history-view.ts"
import { InputError, type Batch, type Collection } from "./model.ts"
import { byRequirement } from "./requirements.ts"
import { cancel, history } from "./run.ts"

export function runId(id?: string) {
  const value = id === "latest" ? history()[0]?.id : id
  if (!value) throw new InputError("Choose a run ID or latest.")
  return value
}

export function collectionScope(group?: Collection, unassigned?: boolean) {
  if (group && unassigned) throw new InputError("Use either --collection ID or --unassigned.")
  const groups = unassigned ? collections() : group ? [group] : []
  const inScope = (key: "runs" | "tests") => {
    const ids = new Set(groups.flatMap((g) => g[key]))
    return (id: string) => (unassigned ? !ids.has(id) : !group || ids.has(id))
  }
  return { run: inScope("runs"), test: inScope("tests") }
}

export function caseCommand(args: string[]) {
  const { p, v, only } = cliArgs(args, ["collection", "query", "target", "confirm"], ["unassigned"])
  const [op, name] = p
  init()
  if ((!op || op === "list") && p.length <= 1) {
    only("collection", "query", "target", "unassigned")
    const group = v.collection === undefined ? undefined : getCollection(v.collection)
    const saved = caseHistory(history())
    const scope = collectionScope(group, v.unassigned)
    const matches = matchesCase(v.query)
    return {
      cases: saved.cases.filter(
        (c) => scope.test(c.name) && (v.target === undefined || c.request.target === v.target) && matches(c),
      ),
      unavailable: saved.unavailable.filter(scope.test),
    }
  }
  if (name && p.length === 2 && (op === "show" || op === "remove")) {
    if (op === "show") only()
    else only("confirm")
    const saved = loadCase(name)
    const ids = memberships({ test: name })
    if (op === "show") {
      const current = caseHistory(history(), [saved]).cases[0]!
      return { ...current, collections: ids }
    }
    if (v.confirm === undefined)
      return { name, removed: false, collections: ids, revision: saved.updated, keepsRuns: true }
    forgetTest(name, v.confirm)
    return { name, removed: true, keepsRuns: true }
  }
  throw new InputError("Use case list, case show NAME or case remove NAME [--confirm REVISION].")
}

function incomplete(status: CollectionStatus) {
  const { untested, unavailable, stale, withdrawn } = status.summary
  return !status.tests.length || !!(untested || unavailable || stale || withdrawn)
}

function batchCode(state: Batch, status?: CollectionStatus) {
  if (state.cancelled) return 130
  if (state.items.some((x) => x.verdict === "fail")) return 1
  if (
    state.error ||
    state.skipped.length ||
    (status && incomplete(status)) ||
    state.items.some((x) => !x.verdict || x.verdict === "inconclusive")
  )
    return 2
  if (state.items.some((x) => x.verdict === "review")) return 3
  return status?.summary.attention ? 2 : 0
}

export async function collectionCommand(args: string[]) {
  const { p, v, only } = cliArgs(
    args,
    [
      "case",
      "run",
      "collection",
      "create",
      "title",
      "description",
      "file",
      "revision",
      "confirm",
      "tests",
      "port",
      "id",
    ],
    ["agent", "recheck", "remaining", "background", "none"],
  )
  const [op, id] = p
  init()
  if ((!op || op === "list") && p.length <= 1) {
    only()
    return collections()
  }
  if ((op === "assign" && p.length === 1) || ((op === "add" || op === "remove") && p.length === 2)) {
    if (!!v.case === !!v.run) throw new InputError("Choose either --case NAME or --run ID.")
    const item = v.case ? { test: v.case } : { run: runId(v.run) }
    if (op !== "assign") {
      only("case", "run")
      return editCollection({ op, id, item })
    }
    only("case", "run", "collection", "create", "none")
    if (!!v.none === !!(v.collection || v.create))
      throw new InputError("Set the complete membership with --collection ID,..., --create TITLE, or --none.")
    return editCollection({
      op,
      item,
      ids: v.collection === undefined ? [] : csv(v.collection),
      from: memberships(item),
      create: v.create,
    })
  }
  if (p.length !== 2 || !id)
    throw new InputError("Choose a collection operation and ID. See qa collection --help.")
  if (op === "create") {
    only("description", "id")
    return editCollection({ op, title: id, id: v.id, description: v.description })
  }
  if (op === "stop") {
    only("port")
    const batch = collections().find((g) => g.batch?.id === id)?.batch
    if (!batch || batch.ended || batch.error) throw new InputError("Choose an active batch ID from qa state.")
    const server = await connect(v.port, true)
    if (server) return server.api("stop-batch", { id })
    const running = batch.items.find((i) => i.verdict === "running")?.run
    if (!running) throw new InputError("No active test in that batch. Check qa state.")
    cancel(running)
    return { cancelling: id }
  }
  const group = getCollection(id)
  const revision = v.revision ?? group.revision
  if (op === "edit") {
    only("title", "description", "revision")
    if (v.title === undefined && v.description === undefined)
      throw new InputError("Set --title or --description.")
    return editCollection({
      op,
      id,
      revision,
      title: v.title ?? group.title,
      description: v.description ?? group.description,
    })
  }
  if (op === "members" && v.file) {
    only("file", "revision")
    const members = z
      .strictObject({ tests: z.array(z.string()), runs: z.array(z.string()) })
      .parse(objectInput(v.file))
    return editCollection({ op, id, revision, ...members })
  }
  if (op === "delete") {
    only("confirm")
    if (v.confirm === undefined)
      return { id, title: group.title, revision, removed: false, keepsRuns: true, keepsCases: true }
    return editCollection({ op, id, revision: v.confirm })
  }
  if (op === "preview") {
    if (v.remaining) only("revision", "remaining", "agent")
    else only("revision")
    return previewBatch(id, revision, { remaining: v.remaining, allowModels: v.agent })
  }
  if (op !== "show" && op !== "status" && op !== "run") throw new InputError("See qa collection --help.")
  const results = history().filter((r) => group.runs.includes(r.id))
  const status = caseHistory(results).status(group)
  if (op === "show" || op === "status") {
    only()
    return op === "show" ? { ...group, results, requirements: byRequirement(results), status } : status
  }
  only("agent", "recheck", "remaining", "tests", "revision", "background", "port")
  if (v.recheck && v.remaining) throw new InputError("Choose either --remaining or --recheck.")
  if (v.port !== undefined && !v.background) throw new InputError("Use --port with --background.")
  if (revision !== group.revision) throw new InputError("The collection changed. Preview it again.")
  let tests =
    v.tests === undefined
      ? undefined
      : csv(v.tests).map((name) => {
          const row = status.tests.find((t) => t.name === name)
          if (!row?.updated) throw new InputError("Choose available saved tests in this collection.")
          if (row.withdrawn) throw new InputError(name + " has a withdrawn expectation. Review the saved test.")
          if (v.recheck && !row.needsAttention) throw new InputError("Choose only tests that need a recheck.")
          return { name, updated: row.updated, previous: v.recheck || v.remaining ? row.latest?.id : undefined }
        })
  if (v.remaining && !tests) {
    const preview = await previewBatch(id, revision, { remaining: true, allowModels: v.agent })
    if (!preview.items?.length) {
      const complete = !!preview.summary?.passed && !preview.tests.length
      if (!complete) process.exitCode = 2
      return {
        remaining: true,
        items: [],
        skipped: preview.skipped,
        summary: preview.summary,
        message: complete ? "All saved tests passed." : "No eligible tests remain.",
      }
    }
    const selected = new Set(preview.items.map((item) => item.test))
    tests = preview.tests
      .filter((t) => selected.has(t.name))
      .map((t) => ({ name: t.name, updated: t.updated!, previous: t.before?.run }))
  }
  if (v.recheck && !status.summary.attention) {
    if (incomplete(status)) process.exitCode = 2
    return {
      recheck: true,
      items: [],
      skipped: [],
      summary: status.summary,
      message: "No completed tests need rechecking.",
    }
  }
  const input = { id, revision, tests, allowModels: !!v.agent, recheck: v.recheck, remaining: v.remaining }
  if (v.background) return (await live(v.port))("batch", tests ? input : { ...input, all: true })
  const batch = await beginBatch(input)
  const stop = () => batch.stop()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    const state = await batch.done
    // Targeted runs select open cases. Their successful subset cannot sign off
    // missing evidence, withdrawn expectations or work added while they ran.
    const current = v.recheck || v.remaining ? caseHistory(history()).status(getCollection(id)) : undefined
    process.exitCode = batchCode(state, current)
    return current ? { ...state, summary: current.summary } : state
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}
