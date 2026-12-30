import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { brief } from "../src/api-strength-cli.ts"
import { measureStrength, planStrength } from "../src/api-strength.ts"
import { recommended, strengthened, type Strength } from "../src/api-strength-types.ts"
import { config, loadCase, root, saveConfig } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { frozen, plan } from "../src/plan.ts"
import { storeTest } from "../src/collections.ts"
import { history, start } from "../src/run.ts"
import { catalog, site, status, stored } from "./api-strength-fixture.ts"

const signal = new AbortController().signal
const measure = async (name: string) =>
  measureStrength({ name, expect: (await planStrength({ name })).stamp }, signal)
const outcomes = (r: Strength) => Object.fromEntries(r.changes.map((c) => [c.id, c.outcome]))
const refused = (name: string, reason: RegExp) => assert.rejects(planStrength({ name }), reason)

test("a weak test gets proven suggestions that stop the changes it missed", { timeout: 60000 }, async (t) => {
  const { calls, reply, save } = await site(t, "weak")
  await save("weak", [status, { op: "exists", path: "/items/0/id" }])
  const files = stored()
  const view = await planStrength({ name: "weak" })
  assert.deepEqual(calls, [])
  assert.deepEqual(view.fields, ["/items/0/id"])
  const result = await measureStrength({ name: "weak", expect: view.stamp }, signal)
  assert.deepEqual(calls, ["GET /feed"])
  assert.equal(stored(), files)
  assert.equal(result.finding, "gaps")
  const got = outcomes(result)
  assert.equal(got["server-error"], "caught")
  assert.equal(got["empty /items"], "caught")
  assert.equal(got["last /items[]/id"], "missed")
  assert.equal(got["type /items[]/id"], "missed")
  assert.deepEqual(result.unresolved, [])
  assert.equal(result.suggestions[0]!.kind, "gap")
  assert.deepEqual(result.suggestions[0]!.expected, [
    "Every item in items must include id.",
    "Every item in items must have id of type number.",
  ])
  assert.deepEqual(result.otherFields.fields.map((f) => f.id).slice(0, 2), ["/total", "/meta"])
  // The tally is stable and counts only the listed changes.
  assert.equal(result.summary.changes, result.changes.length)
  assert.equal(result.summary.caught + result.summary.inconclusive + result.summary.missed, result.summary.changes)
  const again = await measure("weak")
  assert.deepEqual({ ...again, read: null }, { ...result, read: null })

  // Follow the advice. The new test passes now and fails on the real regression.
  const request = strengthened(loadCase("weak").request, result.suggestions.filter(recommended))
  const better = await plan(request)
  storeTest(["better", frozen(better), better.revision])
  assert.equal((await start(better).done).verdict, "pass")
  const fixed = await measure("better")
  assert.equal(fixed.finding, "noticed")
  assert.equal(outcomes(fixed)["last /items[]/id"], "caught")
  const broken = catalog() as { items: { id?: number }[] }
  delete broken.items[1]!.id
  reply.body = JSON.stringify(broken)
  assert.equal((await start(await plan(loadCase("weak").request)).done).verdict, "pass")
  assert.equal((await start(better).done).verdict, "fail")
})

test("empty lists need a decision and inconclusive results get only optional advice", async (t) => {
  const { save } = await site(t, "lists")
  await save("bare", [status])
  const bare = await measure("bare")
  assert.equal(outcomes(bare)["empty /items"], "missed")
  assert.deepEqual(bare.suggestions[0]!.expected, ["/items has type array."])
  const empty = bare.suggestions.find((s) => s.stops.some((c) => c.change === "empty /items"))!
  assert.match(empty.note!, /only if an empty list is wrong/)
  assert(!recommended(empty))

  await save("every", [status, { op: "type", path: "/items", items: { mode: "all", path: "/price" }, value: "number" }])
  const every = await measure("every")
  assert.equal(every.finding, "noticed")
  assert.equal(outcomes(every)["missing /items[]/price"], "inconclusive")
  assert(every.suggestions.length && every.suggestions.every((s) => s.kind === "sharper" && s.stops.every((c) => c.outcome === "caught")))

  // Budgets keep their measured values and never count as noticing a change.
  await save("budget", [{ op: "max-ms", value: 8000 }, { op: "max-bytes", value: JSON.stringify(catalog()).length }])
  assert.equal((await measure("budget")).summary.caught, 0)
})

test("a required JSON path fails if a deployment drops its parent or returns an empty list", async (t) => {
  const { reply, save } = await site(t, "inventory")
  const path = "/items/0/name"
  const required = await save("first-name", [status, { op: "exists", path }])
  const absent = await save("no-name", [status, { op: "missing", path }])
  assert.equal((await start(required).done).verdict, "pass")
  for (const body of [{ items: [] }, {}, { items: [{}] }]) {
    reply.body = JSON.stringify(body)
    const r = await start(required).done
    assert.equal(r.verdict, "fail")
    assert.match(r.rows.find((row) => row.id === "check-2")!.actual, /field was absent/)
    assert.equal((await measure("first-name")).finding, "failing")
    // To prove the negative we must actually reach the first object.
    assert.equal((await start(absent).done).verdict, body.items?.length ? "pass" : "inconclusive")
  }
  reply.body = JSON.stringify({ items: [{ name: null }] })
  assert.equal((await start(required).done).verdict, "pass")
  assert.equal((await start(absent).done).verdict, "fail")
  // A scalar cannot be traversed. A malformed response proves nothing.
  for (const text of ['{"items":false}', '{"items":[']) {
    reply.body = text
    assert.equal((await start(required).done).verdict, "inconclusive")
    assert.equal((await start(absent).done).verdict, "inconclusive")
  }
})

test("no changes are tried unless the current response passes the test", async (t) => {
  const { calls, reply, save } = await site(t, "base")
  await save("wrong", [status, { op: "equals", path: "/total", value: 3 }])
  const wrong = await measure("wrong")
  assert.equal(wrong.finding, "failing")
  assert.deepEqual(wrong.baseline.map((c) => c.status), ["pass", "fail"])
  // The key exists but its number cannot be traversed as an object.
  await save("unsure", [status, { op: "exists", path: "/total/deep" }])
  const unsure = await measure("unsure")
  assert.equal(unsure.finding, "unconfirmed")
  await save("ok", [status])
  reply.status = 503
  const down = await measure("ok")
  assert.equal(down.finding, "failing")
  assert.equal(down.read.status, 503)
  for (const r of [wrong, unsure, down]) {
    assert.equal(r.summary.changes, 0)
    assert.deepEqual([r.changes, r.suggestions, r.otherFields.fields], [[], [], []])
    assert.match(brief(r), /No changes were tried/)
  }
  reply.status = 200
  reply.body = "<p>Hello</p>"
  reply.type = "text/html"
  await assert.rejects(measure("ok"), /did not return JSON/)
  reply.type = "application/json"
  await assert.rejects(measure("ok"), /did not return valid UTF-8 JSON/)
  reply.body = '{"id":1,"id":2}'
  await assert.rejects(measure("ok"), /repeated a field name/)
  await save("no-status", [{ op: "max-ms", value: 8000 }])
  reply.status = 302
  const moved = await measure("no-status")
  assert.equal(moved.finding, "unconfirmed")
  assert.equal(calls.length, 7)
})

test("a changed scope reads nothing, and a change during the read discards the response", async (t) => {
  const { calls, reply, save } = await site(t, "moving")
  await save("moving", [status])
  const { stamp } = await planStrength({ name: "moving" })
  const go = (expect = stamp) => measureStrength({ name: "moving", expect }, signal)
  await assert.rejects(go("0".repeat(64)), /Nothing was read/)
  await assert.rejects(go("short"))
  await save("moving", [status, { op: "exists", path: "/total" }])
  await assert.rejects(go(), /Nothing was read/)
  const fresh = (await planStrength({ name: "moving" })).stamp
  const move = (path: string) => {
    const cfg = config()
    const source = cfg.environments.moving!.sources!.feed!
    assert(source.kind === "http")
    source.path = path
    saveConfig(cfg)
  }
  move("/other")
  await assert.rejects(go(fresh), /setup has changed/)
  assert.deepEqual(calls, [])
  move("/feed")
  reply.before = async () => move("/other")
  await assert.rejects(go(fresh), /response was discarded/)
  assert.deepEqual(calls, ["GET /feed"])
  // Stopping during the read leaves no partial answer.
  move("/feed")
  const ctrl = new AbortController()
  reply.before = async () => ctrl.abort()
  await assert.rejects(measureStrength({ name: "moving", expect: fresh }, ctrl.signal), { name: "AbortError" })
})

test("ineligible tests are refused without contacting the site", async (t) => {
  const { calls, save } = await site(t, "strict")
  await refused("missing-test", /No saved test/)
  await save("two", [status, { ...status, source: "build" }])
  await refused("two", /reads 2 endpoints/)
  await save("saved-data", [{ op: "contains", path: "/items/0/name", from: "label" }], { fixture: "words" })
  await refused("saved-data", /saved test data/)
  await save("not-found", [{ op: "status", value: 404 }])
  await refused("not-found", /outside 200–299/)
  const page = await plan({ target: "strict", goal: "Page", checks: ["render"], widths: [390] })
  storeTest(["page", frozen(page), page.revision])
  await refused("page", /opens a browser/)
  const url = config().environments.strict!.url!
  const adHoc = await plan({ target: url, goal: "URL", responseOnly: true, probes: [{ id: "a", title: "A", read: { source: "entry", ...status } }] })
  storeTest(["ad-hoc", frozen(adHoc), adHoc.revision])
  await refused("ad-hoc", /configured website/)
  storeTest(["agent", { target: "strict", goal: "Read it", usePi: true }, "unused"])
  await refused("agent", /./)
  assert.deepEqual(calls, [])

  const cfg = config()
  cfg.environments.strict!.url = url + "?view=SecretCanary"
  saveConfig(cfg)
  await save("query", [{ ...status, source: "entry" }])
  await assert.rejects(planStrength({ name: "query" }), (e: Error) => !/Canary/.test(e.message) && /query string/.test(e.message))
  assert.deepEqual(calls, [])
})

test("a withdrawn expectation cannot be measured", async (t) => {
  const { save, calls } = await site(t, "withdrawn")
  const p = await save("withdrawn", [status])
  const run = await start(p, { saved: "withdrawn" }).done
  editMarker({ id: run.id, correction: { reason: "wrong-expectation" } })
  const count = calls.length
  await refused("withdrawn", /withdrawn/)
  assert.equal(calls.length, count)
})

test("values, private names and lookup keys never reach the result", async (t) => {
  const { save } = await site(t, "private")
  await save("private", [status])
  const files = stored()
  const result = await measure("private")
  const text = JSON.stringify(result) + brief(result)
  assert.doesNotMatch(text, /canary|127\.0\.0\.1:\d+\/|6\.5/i)
  assert.match(text, /look(s)? private/)
  assert.equal(stored(), files)
})

test("the CLI previews without contact, needs the stamp and never replaces a file", { timeout: 60000 }, async (t) => {
  const { calls, reply, save } = await site(t, "shell")
  await save("shell", [status])
  const files = stored(join(temp, "config"))
  const runs = history().length
  async function cli(code: number, ...args: string[]) {
    const child = spawn(process.execPath, [join(root, "src/cli.ts"), "api-strength", ...args])
    let out = ""
    let err = ""
    child.stdout.on("data", (b) => (out += b))
    child.stderr.on("data", (b) => (err += b))
    const [exit] = await once(child, "close")
    assert.equal(exit, code, out + err)
    return out + err
  }
  await cli(2, "shell")
  await cli(2, "shell", "--plan", "--expect", "x")
  await cli(2, "shell", "--expect", "x")
  assert.match(await cli(0, "--help"), /in memory only/)
  const { stamp } = JSON.parse(await cli(0, "shell", "--plan"))
  assert.deepEqual(calls, [])
  const out = join(temp, "stronger.json")
  const result = JSON.parse(await cli(3, "shell", "--expect", stamp, "--out", out))
  assert.equal(calls.length, 1)
  assert.equal(result.finding, "gaps")
  const request = JSON.parse(readFileSync(out, "utf8"))
  assert.equal(request.probes.length, 1 + result.file.added.length)
  assert(!request.probes.some((q: any) => q.read.items?.mode === "any"))
  assert.equal((await start(await plan(request)).done).verdict, "pass")
  // The approved read is not lost when the destination is refused.
  writeFileSync(out, "mine")
  const text = await cli(3, "shell", "--expect", stamp, "--out", out, "--brief")
  assert.match(text, /The file was not written/)
  assert.match(text, /Add these checks/)
  assert.equal(readFileSync(out, "utf8"), "mine")
  reply.status = 500
  assert.match(await cli(1, "shell", "--expect", stamp, "--brief", "--out", join(temp, "none.json")), /No file was written/)
  assert(!existsSync(join(temp, "none.json")))
  assert.equal(stored(join(temp, "config")), files)
  assert.equal(history().length, runs + 1)
})
