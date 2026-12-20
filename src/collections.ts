import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import {
  dataDir,
  hasCase,
  loadCase,
  read,
  runPath,
  write,
  saveCase,
  removeCase,
  withLocalEdit,
} from "./local.ts"
import { batchSchema, type Batch, InputError, key, type Collection, type CollectionItem } from "./model.ts"

const file = join(dataDir, "collections.json")
const title = z
  .string()
  .trim()
  .min(1, "Name your collection.")
  .max(100)
  .regex(/^[^\p{Cc}]+$/u)
const description = z.string().trim().max(800)
const members = {
  runs: z.array(z.uuidv4()),
  tests: z.array(key),
}
const metadata = { title, description }
const collection = z.strictObject({
  batch: batchSchema.optional(),
  id: key,
  ...metadata,
  ...members,
  updated: z.iso.datetime(),
  revision: z.uuidv4(),
})
const index = z.array(collection)
const item = z.union([z.strictObject({ run: z.uuidv4() }), z.strictObject({ test: key })])
export const selection = z.array(key)
const version = { id: key, revision: z.uuidv4().optional() }
const operation = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("create"),
    id: key.optional(),
    title,
    description: description.default(""),
    runs: members.runs.default([]),
    tests: members.tests.default([]),
  }),
  z.strictObject({ op: z.literal("edit"), ...version, ...metadata }),
  z.strictObject({ op: z.literal("members"), ...version, ...members }),
  z.strictObject({ op: z.literal("add"), id: key, item }),
  z.strictObject({ op: z.literal("remove"), id: key, item }),
  z.strictObject({ op: z.literal("delete"), ...version }),
  z.strictObject({
    op: z.literal("assign"),
    item,
    ids: selection,
    from: selection.optional(),
    create: title.optional(),
  }),
])

export function collections(): Collection[] {
  if (!existsSync(file)) return []
  const all = index.parse(read(file))
  for (const g of all) {
    const b = g.batch
    if (!b || b.ended) continue
    // Interrupted queues never resume on their own. An in-progress snapshot
    // belongs to a single browser worker identified by the workspace lock.
    const current = b.items.find((entry) => entry.verdict === "running")
    try {
      const lock = read(join(dataDir, "active.json"))
      if (current?.run && lock.id === current.run && lock.pid > 0) {
        process.kill(lock.pid, 0)
        continue
      }
    } catch {
      /* The worker or lock disappeared. */
    }
    if (current) current.verdict = "inconclusive"
    b.error = "The batch was interrupted. Remaining tests were not started."
  }
  return all
}
export function saveBatch(id: string, batch: Batch) {
  change((all) => {
    const group = find(all, id)
    if (group.batch && !group.batch.ended && !group.batch.error && group.batch.id !== batch.id)
      throw new InputError("A different batch is already active.")
    group.batch = batch
  })
}
function find(all: Collection[], id: string) {
  const found = all.find((g) => g.id === id)
  if (!found) throw new InputError("Collection not found. Refresh the workspace.")
  return found
}
export function getCollection(id: string) {
  return find(collections(), id)
}
function includes(g: Collection, item: CollectionItem) {
  return "run" in item ? g.runs.includes(item.run) : g.tests.includes(item.test)
}
export function memberships(item: CollectionItem, all = collections()) {
  return all.filter((g) => includes(g, item)).map((g) => g.id)
}
function ensure({ runs, tests }: Pick<Collection, "runs" | "tests">) {
  for (const name of tests) loadCase(name)
  for (const id of runs)
    if (!existsSync(join(runPath(id), "summary.json")))
      throw new InputError("Run not found. Refresh the workspace.")
}
function checkItem(item: CollectionItem) {
  if ("test" in item) loadCase(item.test)
  else ensure({ runs: [item.run], tests: [] })
}
function identifier(name: string, all: Collection[]) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-|-$/g, "")
  const id = key.safeParse(base).success ? base : ("group-" + base).replace(/-$/, "")
  if (!all.some((g) => g.id === id)) return id
  return id + "-" + randomUUID().slice(0, 6)
}
function change<T>(fn: (all: Collection[]) => T): T {
  return withLocalEdit(file, "collections", () => {
    const all = collections()
    const result = fn(all)
    write(file, index.parse(all))
    return result
  })
}
const touch = () => ({ revision: randomUUID(), updated: new Date().toISOString() })
function toggle(g: Collection, item: CollectionItem, add: boolean) {
  if (includes(g, item) === add) return
  if ("run" in item) g.runs = add ? [...g.runs, item.run] : g.runs.filter((id) => id !== item.run)
  else g.tests = add ? [...g.tests, item.test] : g.tests.filter((name) => name !== item.test)
  Object.assign(g, touch())
}
function place(all: Collection[], entry: CollectionItem, ids: string[], from?: string[]) {
  const desired = new Set(ids)
  for (const id of desired) find(all, id)
  const prior = memberships(entry, all)
  if (from && (from.length !== prior.length || prior.some((id) => !from.includes(id))))
    throw new InputError("The selection changed in another window. Reopen it and try again.")
  for (const g of all) toggle(g, entry, desired.has(g.id))
}
export function editCollection(raw: unknown) {
  const op = operation.parse(raw)
  return change((all) => {
    if (op.op === "assign") {
      checkItem(op.item)
      if (op.create) {
        if (all.some((g) => g.title.toLowerCase() === op.create!.toLowerCase()))
          throw new InputError("That collection name is already in use.")
        const id = identifier(op.create, all)
        all.push({ id, title: op.create, description: "", runs: [], tests: [], ...touch() })
        op.ids.push(id)
      }
      place(all, op.item, op.ids, op.from)
      return { ids: op.ids }
    }
    if (op.op === "create" || op.op === "edit") {
      if (
        all.some(
          (g) => g.title.toLowerCase() === op.title.toLowerCase() && (op.op === "create" || op.id !== g.id),
        )
      )
        throw new InputError("That collection name is already in use.")
    }
    if (op.op === "create") {
      ensure(op)
      const id = op.id ?? identifier(op.title, all)
      if (all.some((g) => g.id === id)) throw new InputError("That collection ID is already in use.")
      const created = {
        id,
        title: op.title,
        description: op.description,
        runs: [...new Set(op.runs)],
        tests: [...new Set(op.tests)],
        ...touch(),
      }
      all.push(created)
      return created
    }
    const group = find(all, op.id)
    if ("revision" in op && op.revision && group.revision !== op.revision)
      throw new InputError("This collection changed. Reopen it before making more changes.")
    if (op.op === "delete") {
      if (group.batch && !group.batch.ended && !group.batch.error)
        throw new InputError("Stop the batch before removing the collection.")
      all.splice(all.indexOf(group), 1)
      return { deleted: op.id }
    }
    if (op.op === "add" || op.op === "remove") {
      if (op.op === "add") checkItem(op.item)
      toggle(group, op.item, op.op === "add")
    } else if (op.op === "edit") {
      Object.assign(group, { title: op.title, description: op.description }, touch())
    } else {
      // Keep unknown members intact when editing other parts of a collection.
      // A test that cannot be read can still be removed, never newly added.
      ensure({ runs: op.runs, tests: op.tests.filter((name) => !group.tests.includes(name)) })
      Object.assign(group, { runs: [...new Set(op.runs)], tests: [...new Set(op.tests)] }, touch())
    }
    return group
  })
}

// Called at creation or deletion by the runner. Membership lives separately
// from immutable reports. A run can belong to more than one feature or release.
function organized<T>(
  entry: CollectionItem,
  ids: string[] | undefined,
  source: CollectionItem | undefined,
  apply: () => T,
) {
  if ((ids === undefined && !source) || (!ids?.length && !existsSync(file))) return apply()
  return change((all) => {
    place(all, entry, ids ?? (source ? memberships(source, all) : []))
    return apply()
  })
}
export function organize(entry: CollectionItem, ids?: string[], source?: CollectionItem) {
  organized(entry, ids, source, () => {})
}
export function storeTest(
  args: Parameters<typeof saveCase>,
  ids?: string[],
  source?: CollectionItem,
  reviewed?: string | null,
) {
  // An explicit null means this was a new name when the author chose it.
  // Check again under the same lock that commits the memberships.
  if (reviewed === null) {
    return change((all) => {
      if (hasCase(args[0])) throw new InputError("That test name already exists. Choose another.")
      place(all, { test: args[0] }, ids ?? (source ? memberships(source, all) : []))
      return saveCase(...args)
    })
  }
  if (reviewed) {
    // Replace only the version that was previewed. Membership may have
    // changed while the plan was open, so leave it exactly as it is now.
    return change(() => {
      if (loadCase(args[0]).updated !== reviewed)
        throw new InputError("The saved test changed. Preview it again before updating.")
      return saveCase(...args)
    })
  }
  return organized({ test: args[0] }, ids, source, () => saveCase(...args))
}
export function forgetTest(name: string, reviewed?: string) {
  return change((all) => {
    if (reviewed !== undefined && loadCase(name).updated !== reviewed)
      throw new InputError("This test changed. Review it again before removing it.")
    place(all, { test: name }, [])
    removeCase(name)
  })
}
