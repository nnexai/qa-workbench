import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { findFirstCheck, reviewFirstCheck, saveFirstCheck, startFirstCheck } from "../src/first-check.ts"
import { config, getRun, hasCase, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { requirementTitle } from "../src/overview.ts"
import { replay } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { hash } from "../src/work/projects.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const json = (url: string, extra = {}) => ({ kind: "json", url, status: 200, body: "json", ...extra })
const reset = (environments = {}) => saveConfig(configSchema.parse({ environments }))
async function reviewed(input: object) {
  const review = await reviewFirstCheck(input)
  return { review, payload: { input, expect: review.stamp, ...review.names } }
}
async function add(input: object) {
  const { payload } = await reviewed(input)
  assert((await saveFirstCheck(payload)).saved)
  return payload
}
const url = "https://api.invalid/status"
async function goal(extra: object, address = url) {
  return loadCase((await add(json(address, extra))).test).request.goal
}

test("the goal names the required field and stays the same without one", async () => {
  reset({ app: { url: "https://api.invalid/" } })
  const start = "The guest endpoint returns HTTP 200 and "
  for (const [extra, expected] of [
    [{}, start + "valid JSON."],
    [{ body: "object" }, start + "a JSON object."],
    [{ status: 404, body: "none" }, "The guest endpoint returns HTTP 404."],
    [{ field: "/items/0/name" }, start + 'valid JSON with field "/items/0/name".'],
    [{ field: "/release" }, start + 'valid JSON with field "/release".'],
    [{ body: "object", field: "/release" }, start + 'a JSON object with field "/release".'],
    [{ body: "array", field: "/0/id" }, start + 'a JSON list with field "/0/id".'],
    [{ site: "app", field: "/release" }, 'The guest endpoint /status returns HTTP 200 and valid JSON with field "/release".'],
  ] as const) {
    const text = await goal(extra)
    assert.equal(text, expected)
    assert.equal(requirementTitle(text), text)
  }
})

test("unusual field names stay exact, distinct and on one line", async () => {
  reset()
  const fields = ["/a", "/a.", "/a ", "/a~1b", "/a/b", '/a".', "/a\\", "/a\\u{202e}", "/a\u202e", "/a\u2028b", "/a\u007f", "/a\u{e0041}", "/größe", "/" + "x".repeat(349)]
  const goals = new Set<string>()
  for (const field of fields) {
    const text = await goal({ field })
    assert.doesNotMatch(text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
    assert(text.length < 800)
    goals.add(text)
  }
  assert.equal(goals.size, fields.length)
  assert([...goals].some((g) => g.includes('"/größe"')))
  await assert.rejects(reviewFirstCheck(json(url, { field: "/" + "x".repeat(350) })))
  await assert.rejects(reviewFirstCheck(json(url, { field: "/a\nb" })), /Start the required field/)
})

test("a field name that looks private is checked but never repeated in the goal", async () => {
  reset()
  for (const secret of ["sk_live_Canary7f3a9c1e5b", "canary@mail.invalid", "canary%40mail.invalid", "4111 1111 1111 1111", "eyJhbGciOiCanary7f3a9c"])
    for (const field of ["/users/" + secret, "/x~1" + secret + "/id"]) {
      const { test: name } = await add(json(url, { field }))
      const { request } = loadCase(name)
      assert.equal(request.goal, "The guest endpoint returns HTTP 200 and valid JSON with a field whose name looks private.")
      assert.equal(request.probes!.at(-1)!.read.path, field)
    }
  for (const field of ["/token", "/session/id", "/items/0/created_at_2024"]) assert((await goal({ field })).includes(JSON.stringify(field)))
})

test("an older review or saved test is never taken for the new one", async () => {
  reset({ legacy: { url } })
  const input = json(url, { site: "legacy", field: "/release" })
  const { review, payload } = await reviewed(input)
  assert((await saveFirstCheck(payload)).saved)
  const saved = loadCase(payload.test)
  const stamp = (request: object) => hash(JSON.stringify(["qa.first-check/v1", url, config().environments.legacy, request, saved.revision]))
  assert.equal(stamp(saved.request), review.stamp)
  const old = { ...saved.request, goal: "The guest endpoint returns HTTP 200 and valid JSON." }
  // A review from before the change has to be repeated.
  const stale = await saveFirstCheck({ ...payload, test: "stale", expect: stamp(old) })
  assert(!stale.saved && stale.reason === "changed")
  assert(!hasCase("stale"))
  // The earlier definition is offered as a duplicate and never rewritten.
  storeTest(["older", old, saved.revision], [], undefined, null)
  const before = loadCase("older")
  const again = await reviewed(input)
  assert.deepEqual(again.review.saved.map((s) => s.test).sort(), ["older", payload.test].sort())
  const clash = await saveFirstCheck({ ...again.payload, test: "older" })
  assert(!clash.saved && clash.reason === "name")
  assert.deepEqual(await findFirstCheck({ ...again.payload, test: "older" }), { saved: false })
  assert.deepEqual(loadCase("older"), before)
})

test("a failed run names its missing field, and older saved tests still run and replay", { timeout: 60000 }, async (t) => {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    res.setHeader("Content-Type", "application/json")
    res.end('{"items":[{"name":"BodyCanary"}]}')
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => site.close())
  const address = "http://127.0.0.1:" + (site.address() as { port: number }).port + "/status"
  reset({ app: { url: address } })
  const run = async (name: string) => {
    const started = await startFirstCheck("app", name)
    assert(started.report, started.problem)
    const { verified } = await open(started.report, true)
    return getRun(verified!.result.items[0]!.rows[0]!.run!)
  }
  const present = await add(json(address, { site: "app", field: "/items/0/name" }))
  const missing = await add(json(address, { site: "app", field: "/release" }))
  const long = await add(json(address, { site: "app", field: "/" + "long".repeat(80) }))
  assert.deepEqual(calls, [])
  const good = await run(present.test)
  const bad = await run(missing.test)
  assert.deepEqual([good.verdict, bad.verdict], ["pass", "fail"])
  assert.match(good.plan.goal, /"\/items\/0\/name"\.$/)
  assert.match(bad.plan.goal, /"\/release"\.$/)
  assert.doesNotMatch(JSON.stringify([good, bad]), /BodyCanary/)

  const { request, revision } = loadCase(present.test)
  const goal = "The guest endpoint returns HTTP 200 and valid JSON."
  storeTest(["older-run", { ...request, goal }, revision], [], undefined, null)
  const frozen = loadCase("older-run")
  const older = await run("older-run")
  assert.deepEqual([older.verdict, older.plan.goal, older.plan.revision], ["pass", goal, revision])
  const again = replay(older.id)
  assert.deepEqual([again.goal, again.revision, again.request.probes], [goal, revision, request.probes])
  assert.deepEqual(loadCase("older-run"), frozen)

  const wide = await run(long.test)
  assert.deepEqual(calls, Array(4).fill("GET /status"))
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 320, height: 640 } })
  p.setDefaultTimeout(9000)
  await p.goto(ui.url + "/#runs/" + bad.id)
  await p.evaluate(axe.source)
  await p.getByRole("heading", { name: bad.plan.goal }).waitFor()
  await accessible(p)
  await fits(p)
  await p.goto(ui.url + "/#runs/" + wide.id)
  await p.getByRole("heading", { name: /with field…/ }).waitFor()
  await p.getByText("Full requirement").first().click()
  await p.getByText(wide.plan.goal, { exact: true }).first().waitFor()
  await fits(p)
})
