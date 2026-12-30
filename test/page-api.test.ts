import "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { recordingSchema, agentPlanSchema, configSchema, type Row } from "../src/model.ts"
import { cases, init, loadCase, saveCase, saveConfig, config } from "../src/local.ts"
import { compareLabels } from "../src/list-comparison.ts"
import { describe } from "../src/page-api.ts"
import { documentLists, pairLists, findLists } from "../src/page-api-finder.ts"
import { apiMatchSchema, provesMatch, sameMatch, type ApiMatch, type ApiProof } from "../src/page-api-spec.ts"
import { documentList } from "../src/document-checks.ts"
import { frozen, plan, resolve, revision } from "../src/plan.ts"
import { coverage } from "../src/results.ts"
import { removeSource } from "../src/source-setup.ts"
import { timeoutFor } from "../src/run.ts"

init()
const site = () =>
  saveConfig(
    configSchema.parse({
      environments: {
        shop: {
          url: "https://shop.invalid/",
          widths: [390, 1024],
          agentWritePaths: ["/track"],
          sources: {
            items: { kind: "http", title: "Items", path: "/api/items" },
            table: { kind: "http", title: "Table", path: "/table", format: "csv" },
          },
        },
      },
    }),
  )
const api: ApiMatch = { source: "items", path: "/items", itemPath: "/name", order: "same" }
const action = { op: "match_api", id: "list", selector: "li" }
const checkpoint = { id: "list", title: "List", expected: "Same list", api }
const request = (recording: object = {}, more: object = {}) => ({
  target: "shop",
  goal: "The page matches the API",
  recording: { actions: [action], checkpoints: [checkpoint], ...recording },
  ...more,
})

test("a comparison names a registered source and never accepts an address, a value or a model plan", () => {
  assert(apiMatchSchema.safeParse(api).success)
  for (const bad of [
    { source: "https://other.invalid" },
    { source: "/api/items" },
    { path: "items" },
    { itemPath: "/__proto__/name" },
    { first: 0 },
    { first: 501 },
    { order: undefined },
    { value: "Amber" },
    { url: "https://other.invalid" },
  ])
    assert(!apiMatchSchema.safeParse({ ...api, ...bad }).success, JSON.stringify(bad))
  assert(recordingSchema.safeParse(request().recording).success)
  const live = { ...checkpoint, live: { op: "read-count" } }
  assert(!recordingSchema.safeParse({ actions: [action], checkpoints: [live] }).success)
  const drafted = { strategy: "Compare", steps: ["Compare"], checkpoints: [checkpoint] }
  assert(!agentPlanSchema.safeParse(drafted).success)
})

test("the plan is guest, read-only and bound to its endpoint", async () => {
  site()
  const p = await plan(request())
  assert.equal(p.effect, "inspect")
  assert.deepEqual(p.models, {})
  assert.deepEqual(p.checks[0]?.sources?.map((s) => s.name), ["items"])
  assert.match(p.checks[0]!.instructions[0]!, /every entry in “Items” in the same order/)
  assert(timeoutFor(p) >= 60000 + 40000)
  assert.equal(frozen(p).recording?.checkpoints[0]?.api?.source, "items")
  const reject = (input: object, reason: RegExp) => assert.rejects(plan(input), reason)
  const using = (change: object) => ({ checkpoints: [{ ...checkpoint, api: { ...api, ...change } }] })
  await reject(request(using({ source: "table" })), /JSON endpoint/)
  await reject(request(using({ source: "entry" })), /JSON endpoint/)
  await reject(request(using({ source: "missing" })), /JSON endpoint/)
  await reject(request(using({ source: "constructor" })), /source/)
  await reject(request({}, { target: "https://shop.invalid/" }), /JSON endpoint/)
  await reject(request({}, { target: "control" }), /guest on a saved website/)
  await reject(request({}, { account: "someone" }), /guest/)
  await reject(request({ checkpoints: [{ ...checkpoint, api: undefined }] }), /match_api|recording/i)
  await reject(request({ actions: [{ op: "match_api", id: "list" }] }), /page list by a CSS selector/)
  await reject(request({ actions: [{ ...action, selector: 'li:has-text("Amber")' }] }), /independent of its text/)
  for (const edit of [
    { op: "fill", selector: "input", text: "x" },
    { op: "press", key: "Enter" },
    { op: "fresh_guest" },
    { op: "guest_tab", tab: "second" },
  ])
    await reject(request({ actions: [edit, action] }), /only open and read/)

  // Another source can change. The selected one needs a new review.
  const cfg = config()
  cfg.environments.shop!.sources!.table!.title = "Renamed"
  const current = () => revision(resolve("shop", cfg), p.checks, p)
  assert.equal(current(), p.revision)
  cfg.environments.shop!.sources!.items = { kind: "http", title: "Items", path: "/api/other" }
  assert.notEqual(current(), p.revision)

  saveCase("shop-list", frozen(p), p.revision)
  assert(loadCase("shop-list") && cases().length === 1)
  assert.equal(removeSource({ target: "shop", name: "items" }).uses, 1)
  assert.equal(removeSource({ target: "shop", name: "table" }).uses, 0)
})

test("a difference quotes only what the page displayed", () => {
  const list = ["Amber", "Birch", "Cedar"]
  const said = (page: string[], listed: string[], more: Partial<ApiMatch> = {}) => {
    const check = { ...api, ...more }
    const fold = (s: string[]) => (check.ignoreCase ? s.map((v) => v.toLowerCase()) : s)
    return describe(page, listed, compareLabels(fold(page), fold(listed), check.order).listProof, check)
  }
  assert.match(said(list, list), /All 3 page entries matched the API in the same order/)
  assert.match(said([...list].reverse(), list, { order: "any" }), /Order was ignored/)
  assert.match(said(["AMBER"], ["Amber"], { ignoreCase: true }), /The page entry matched/)
  const swapped = said(["Amber", "Stale", "Cedar"], ["Amber", "PrivateCanary", "Cedar"])
  assert.match(swapped, /Page entry 2, "Stale", is not in the API list/)
  assert.match(swapped, /API entry 2 is missing from the page. Its value is hidden/)
  assert(!swapped.includes("PrivateCanary"))
  const repeated = said(["Amber", "Amber", "Birch"], ["Amber", "Birch", "Birch"])
  assert.match(repeated, /"Amber" appeared twice on the page and once in the API/)
  assert.match(repeated, /"Birch" appeared once on the page and twice in the API/)
  assert.match(said(["Birch", "Amber"], ["Amber", "Birch"]), /different order. Page entry 1, "Birch"/)
  assert.match(said(list, []), /Matched 0 of 3 page entries. The API listed 0/)
})

test("only the leading page has to be readable and longer lists stay bounded", () => {
  const long = [...Array(600).keys()].map((i) => ({ name: "Entry " + i }))
  assert.throws(() => documentList(long, "", "/name"), /limit/)
  assert.deepEqual(documentList(long, "", "/name", 2), { labels: ["Entry 0", "Entry 1"], total: 600 })
  assert.throws(() => documentList([{ name: "A" }, { name: 4 }], "", "/name"), /Item 2/)
  assert.equal(documentList([{ name: "A" }, { name: 4 }], "", "/name", 1).total, 2)
})

test("coverage needs two reads and counts that agree with the verdict", () => {
  const read = {
    snapshot: "4d9ff0a0-4d43-4c43-9a0c-5a1a2f1e0b11",
    readAt: "2026-12-30T08:00:00.000Z",
    status: 200,
    ms: 1,
    bytes: 9,
  }
  const proof: ApiProof = { ...api, title: "Items", outcome: "compared", before: read, after: read, hidden: true }
  const row = {
    status: "pass" as const,
    source: "browser" as const,
    apiProof: proof,
    listProof: { order: "same" as const, initial: 2, observed: 2, matched: 2 },
  }
  assert(provesMatch(row, api))
  assert(provesMatch({ ...row, status: "fail", listProof: { ...row.listProof, observed: 3, firstUnexpected: 3 } }, api))
  for (const bad of [
    { status: "fail" },
    { source: "audit" },
    { listProof: undefined },
    { listProof: { ...row.listProof, observed: 3 } },
    { listProof: { ...row.listProof, order: "any" as const } },
    { apiProof: undefined },
    { apiProof: { ...proof, outcome: "changed" as const } },
    { apiProof: { ...proof, before: undefined } },
    { apiProof: { ...proof, after: { ...read, status: 304 } } },
    { apiProof: { ...proof, itemPath: "/title" } },
    { apiProof: { ...proof, first: 2 } },
  ])
    assert(!provesMatch({ ...row, ...bad }, api), JSON.stringify(bad))
  assert(!sameMatch(api, { ...api, ignoreCase: true }))
  const run = (rows: Partial<Row>[]) => ({
    plan: {
      widths: [390],
      request: request(),
      checks: [{ id: "recording", title: "", effect: "inspect", required: ["list"], instructions: [] }],
    } as never,
    rows: rows.map((r) => ({ id: "list", check: "recording", width: 390, title: "", expected: "", actual: "", time: 1, ...r })) as Row[],
  })
  assert.equal(coverage(run([row])).reached, 1)
  assert.equal(coverage(run([{ ...row, apiProof: undefined }])).reached, 0)
})

test("the finder pairs lists by shared labels without exposing data used as field names", async () => {
  const labels = ["Amber", "Birch", "Cedar", "Dune"]
  const lists = documentLists({
    data: { items: labels.map((name, id) => ({ id, name, meta: { title: name + " title" } })) },
    "person@mail.example": ["Amber", "Birch"],
    mixed: [{ name: "Amber" }, { name: null }],
  })
  assert.deepEqual(
    lists.map((l) => l.path + l.itemPath),
    ["/data/items/name", "/data/items/meta/title"],
  )
  const found = (page: string[], from = lists) => pairLists([{ selector: "li", labels: page }], from)[0]
  assert.equal(found(labels)?.state, "equal")
  assert.equal(found([...labels].reverse())?.state, "reordered")
  assert.equal(found(labels.slice(0, 3))?.state, "leading")
  const partial = found(["Amber", "Stale", "Cedar", "Dune"])
  assert.equal(partial?.state, "partial")
  assert.equal(partial?.matched, 3)
  assert.equal(found(labels.map((s) => s.toUpperCase()))?.ignoreCase, true)
  assert.equal(found(["Amber", "x", "y", "z"]), undefined)
  assert.equal(found(["One", "Two"]), undefined)
  const none = new AbortController().signal
  for (const bad of [
    { target: "shop", source: "entry", widths: [390] },
    { target: "shop", source: "table", widths: [390] },
    { target: "control", source: "items", widths: [390] },
  ])
    await assert.rejects(findLists(bad, none), /JSON endpoint|saved website/)
  await assert.rejects(findLists({ target: "https://shop.invalid", source: "items", widths: [390] }, none))
  await assert.rejects(findLists({ target: "shop", source: "items", widths: [390], url: "https://x.invalid" }, none))
})
