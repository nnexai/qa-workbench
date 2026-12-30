import "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { changesFor, claims, mainList, placeId, type Rule } from "../src/api-changes.ts"
import { catalog } from "./api-strength-fixture.ts"

const probes = (...rules: Rule[]) => rules.map((r, i) => ({ id: "c" + i, title: "C", read: { source: "feed", ...r } }))
const run = (document: unknown, ...rules: Rule[]) =>
  changesFor(probes(...rules), { status: 200, mediaType: "application/json", document })
const ids = (r: ReturnType<typeof run>) => r.changes.map((c) => c.id).filter((id) => id.includes(" "))
const after = (r: ReturnType<typeof run>, id: string) => {
  const found = r.changes.find((c) => c.id === id)
  assert(found, id + " in " + ids(r).join())
  return found.variant.document as any
}

test("a status-only test gets response and main list changes, never every field", () => {
  const r = run(catalog(), { op: "status", value: 200 })
  assert.deepEqual(r.changes.map((c) => c.id), [
    "error-body", "web-page", "null-body", "server-error", "success-status", "media-type",
    "empty /items", "missing /items", "null /items",
  ])
  assert.deepEqual(after(r, "empty /items").items, [])
  assert(!("items" in after(r, "missing /items")))
  assert.equal(after(r, "missing /items").total, 2)
})

test("changes follow the fields a test names and treat an item number as its list", () => {
  const document = catalog()
  const before = structuredClone(document)
  const r = run(document, { op: "equals", path: "/items/0/name", value: "x" }, { op: "type", path: "/total", value: "number" })
  assert.deepEqual(ids(r), [
    "empty /items", "missing /items", "null /items",
    "missing /items[]/name", "null /items[]/name", "type /items[]/name", "last /items[]/name",
    "missing /total", "null /total", "type /total",
  ])
  assert.deepEqual(after(r, "last /items[]/name").items.map((i: object) => "name" in i), [true, false])
  assert.deepEqual(after(r, "type /items[]/name").items.map((i: any) => i.name), [0, 0])
  assert.equal(after(r, "type /total").total, "2")
  assert.deepEqual(document, before)
  assert.deepEqual(run(before, { op: "type", path: "/total", value: "number" }), run(document, { op: "type", path: "/total", value: "number" }))
})

test("root lists, scalar items, escaped names and nested lists keep their exact place", () => {
  const root = run([{ id: 1 }, { id: 2 }], { op: "exists", items: { mode: "all", path: "/id" } })
  assert.deepEqual(ids(root), ["empty (response)", "missing []/id", "null []/id", "type []/id", "last []/id"])
  const words = run({ tags: ["a", "b"] }, { op: "type", path: "/tags", items: { mode: "all" }, value: "string" })
  assert.deepEqual(after(words, "last /tags[]").tags, ["a", null])
  assert.deepEqual(after(words, "null /tags[]").tags, [null, null])
  const escaped = run({ "a/b": { "c~d": true } }, { op: "exists", path: "/a~1b/c~0d" })
  assert.deepEqual(after(escaped, "missing /a~1b/c~0d"), { "a/b": {} })
  assert.deepEqual(after(escaped, "type /a~1b/c~0d"), { "a/b": { "c~d": "true" } })
  const nested = run({ rows: [{ tags: ["x", "y"] }, { tags: ["z"] }] }, { op: "exists", path: "/rows/0/tags/1" })
  assert.deepEqual(after(nested, "missing /rows[]/tags/1").rows, [{ tags: ["x"] }, { tags: ["z"] }])
})

test("changes a response already allows are left out and explained", () => {
  const note = run(catalog(), { op: "exists", path: "/items", items: { mode: "all", path: "/note" } })
  assert(!ids(note).includes("null /items[]/note"))
  assert(ids(note).includes("missing /items[]/note"))
  assert.deepEqual(after(note, "type /items[]/note").items.map((i: any) => i.note), [null, 0])
  const empty = run({ items: [] }, { op: "type", path: "/items", items: { mode: "none", path: "/id" }, value: "null" })
  assert.deepEqual(ids(empty), ["missing /items", "null /items"])
  assert.match(empty.notes.join(), /\/items is empty, so changes to \/id were not tried/)
  const absent = run({ total: 1 }, { op: "missing", path: "/error" })
  assert.deepEqual(ids(absent), [])
  assert.deepEqual(absent.notes, [])
  assert(!run(null).changes.some((c) => c.id === "null-body"))
})

test("the main list needs a recognizable name", () => {
  assert.deepEqual(mainList({ log: [], data: { items: [1, 2, 3] }, orders: [{ id: 1 }], events: [{ id: 1 }, { id: 2 }] }), { path: "/events" })
  assert.equal(mainList({ alice: [{ id: 1 }], bob: [{ id: 1 }] }), undefined)
  assert.deepEqual(claims(probes({ op: "exists", path: "/a/0/b" })).map(placeId), ["/a/0/b"])
  const hidden = run({ id: 1, name: "x", secretTokens: [1, 2] }, { op: "status", value: 200 })
  assert.doesNotMatch(JSON.stringify([hidden.changes.map((c) => c.title), hidden.notes]), /secret/i)
})
