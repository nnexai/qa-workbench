import { check, clear, damage } from "./android-apps-fixture.ts"
import { bytes, journey, notes, ready, scratch, site, stored, until, versions } from "./apk-move-fixture.ts"
import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { request, type ClientRequest } from "node:http"
import { beforeEach, test, type TestContext } from "node:test"
import { apkLimit } from "../src/android/apk-input.ts"
import { planUpdate } from "../src/android/update.ts"
import { configFile, configured } from "../src/android/registry.ts"
import { serve } from "../src/server.ts"
import { latestRecords } from "../src/verify/records.ts"
import { hash } from "../src/work/projects.ts"
import { apk } from "./phone-suite-fixture.ts"

const old = bytes("1.0")
const next = bytes("2.0")
const input = { from: hash(old), trusted: true }
beforeEach(() => {
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  clear()
})

async function stampOf(name: string) {
  const plan = await planUpdate(name, apk("2.0"))
  assert("stamp" in plan)
  return plan.stamp!
}
type Sent = { headers?: Record<string, string>; hold?: (req: ClientRequest) => void }
async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!
  return (step: string, meta: unknown, body = next, { headers, hold }: Sent = {}) =>
    new Promise<{ status: number; body: any; text: string }>((resolve, reject) => {
      const req = request(ui.url + "/api/android/import/" + step, {
        method: "POST", agent: false,
        headers: {
          Origin: ui.url, "X-QA-Key": key, "Content-Type": "application/octet-stream",
          "Content-Length": String(Buffer.byteLength(body)), "X-QA-APK": encodeURIComponent(JSON.stringify(meta)), ...headers,
        },
      }, (res) => {
        let text = ""
        res.setEncoding("utf8").on("data", (s) => (text += s)).on("end", () => {
          req.destroy()
          resolve({ status: res.statusCode!, body: JSON.parse(text), text })
        })
      })
      req.on("error", reject)
      if (hold) hold(req)
      else req.end(body)
    })
}

test("a move is refused unless the server was started with the import enabled", ready, async (t) => {
  journey("add", "1.0")
  const before = stored()
  for (const value of ["", "0", "true"]) {
    process.env.QA_WORKBENCH_APK_IMPORT = value
    const post = await start(t)
    process.env.QA_WORKBENCH_APK_IMPORT = "1"
    for (const step of ["move/review", "move/apply"]) {
      assert.equal((await post(step, input)).status, 403)
      assert.equal((await post(step, input, "{}", { headers: { "Content-Type": "application/json" } })).status, 404)
    }
  }
  assert.deepEqual(stored(), before)
})

test("a reviewed move changes exactly the journeys on that build and keeps results", ready, async (t) => {
  for (const name of ["add", "edit"]) journey(name, "1.0")
  journey("beta", "1.0", "beta\n")
  journey("done", "2.0")
  journey("timer", "1.0", "", { id: "org.qa.timer" })
  damage("broken")
  const report = check({ add: true, edit: 1 })
  const before = stored()
  const steps = JSON.stringify([configured("add").journey, configured("edit").journey])
  const post = await start(t)

  const review = await post("move/review", input)
  assert.equal(review.status, 200, review.text)
  const plan = review.body
  assert.deepEqual(plan.journeys.map((j: { name: string }) => j.name), ["add", "edit"])
  assert.deepEqual([plan.package, plan.from.sha256, plan.to.sha256, plan.to.version], [notes, hash(old), hash(next), "2.0"])
  assert.deepEqual(plan.excluded.map((e: { name: string }) => e.name), ["beta", "done", "timer"])
  assert.deepEqual(plan.unavailable, ["broken"])
  assert.doesNotMatch(review.text, new RegExp(temp + "|upload-"))
  assert.deepEqual([stored(), scratch()], [before, []])
  // The browser and the CLI approve the same thing.
  assert.equal(plan.stamp, await stampOf("edit"))

  const applied = await post("move/apply", { ...input, expect: plan.stamp })
  assert.equal(applied.status, 200, applied.text)
  assert.equal(applied.body.updated, true)
  assert.deepEqual(versions(), { add: "2.0", beta: "1.0", done: "2.0", edit: "2.0", timer: "1.0" })
  assert.equal(JSON.stringify([configured("add").journey, configured("edit").journey]), steps)
  const same = (all: string[][]) => all.filter(([file]) => /^(beta|done|timer|broken)/.test(file!))
  assert.deepEqual(same(stored()), same(before))
  assert.equal(stored().filter(([file]) => /^(upload|qa-)/.test(file!)).length, 0)
  assert.deepEqual(latestRecords().map((r) => r.id), [report.id])

  const again = await post("move/apply", { ...input, expect: plan.stamp })
  assert.match(again.body.error, /No journey uses this build any more/)
})

test("an approval covers the exact file, build and journeys", ready, async (t) => {
  for (const name of ["add", "edit"]) journey(name, "1.0")
  const post = await start(t)
  const { stamp: expect } = (await post("move/review", input)).body
  const refused = async (reason: RegExp, meta: object = {}, body = next) => {
    const before = stored()
    const { status, body: answer } = await post("move/apply", { ...input, expect, ...meta }, body)
    assert.equal(status, 400)
    assert.match(answer.error, reason)
    assert.deepEqual([stored(), scratch()], [before, []])
  }
  const stale = /changed since the preview/
  await refused(stale, {}, next + "x")
  await refused(stale, { expect: "0".repeat(64) })
  await refused(/expect/, { expect: undefined })
  await refused(/Review the move again/, { expect: "abc" })
  await refused(/any more/, { from: hash("other") })
  journey("edit", "1.0", "", { steps: 3 })
  await refused(stale)
  journey("edit", "1.0")
  journey("late", "1.0")
  await refused(stale)
  rmSync(configFile("late"))
  // The one journey a name would have pointed to can go away.
  rmSync(configFile("add"))
  await refused(stale)
  journey("add", "1.0")
  assert.equal((await post("move/apply", { ...input, expect })).status, 200)
  assert.deepEqual(versions(), { add: "2.0", edit: "2.0" })
})

test("an edit during the last inspection stops the move", ready, async (t) => {
  journey("add", "1.0")
  journey("edit", "1.0")
  const slow = bytes("2.0", "briefly\n")
  const post = await start(t)
  const { stamp: expect } = (await post("move/review", input, slow)).body
  const move = post("move/apply", { ...input, expect }, slow)
  await until(() => scratch().length)
  journey("edit", "1.0", "", { steps: 4 })
  const before = stored().filter(([file]) => file!.endsWith(".json"))
  assert.match((await move).body.error, /changed since the preview/)
  assert.deepEqual(stored().filter(([file]) => file!.endsWith(".json")), before)
  assert.deepEqual(versions(), { add: "1.0", edit: "1.0" })
})

test("unusable files and malformed requests change nothing", ready, async (t) => {
  journey("add", "1.0")
  const post = await start(t)
  const before = stored()
  for (const [meta, body, reason] of [
    [input, bytes("2.0", "", "org.qa.timer"), /org\.qa\.timer.*org\.qa\.notes/], [input, old, /already uses this APK/],
    [input, next + "unsigned\n", /signature/], [input, "Canary", /valid application ID/], [input, "", /at most 160 MiB/],
    [{ ...input, trusted: false }, next, /trusted/], [{ from: input.from }, next, /trusted/], [{ trusted: true }, next, /from/],
    [{ ...input, from: "../add" }, next, /from/], [{ ...input, name: "add" }, next, /name/], [{ ...input, path: "/etc/passwd" }, next, /path/],
    [{ ...input, expect: "0".repeat(64) }, next, /expect/],
  ] as const) {
    const { status, body: answer, text } = await post("move/review", meta, body)
    assert.equal(status, 400)
    assert.match(answer.error, reason)
    assert.doesNotMatch(text, new RegExp("Canary|" + temp))
  }
  const big = await post("move/review", input, "", { headers: { "Content-Length": String(apkLimit + 1) }, hold: (req) => req.flushHeaders() })
  assert.match(big.body.error, /at most 160 MiB/)
  for (const step of ["move", "move/", "move/save", "constructor", "move/review/x"])
    assert.match((await post(step, input)).body.error, /Unknown/)
  for (const headers of [{ "X-QA-Key": "wrong" }, { Origin: "http://evil.example" }, { "Content-Type": "application/json" }] as Record<string, string>[])
    assert.equal((await post("move/apply", input, next, { headers })).status, 403)
  assert.deepEqual([stored(), scratch()], [before, []])
  assert.match((await post("move/review", input, old + "rebuilt\n")).body.note, /same version/)
})

test("a changed guest source blocks the whole move", ready, async (t) => {
  journey("add", "1.0")
  journey("live", "1.0", "", { guest: site() })
  const post = await start(t)
  const { stamp: expect } = (await post("move/review", input)).body
  site("/other")
  const before = stored()
  const { body } = await post("move/review", input)
  assert.deepEqual([body.stamp, body.blocked.map((b: { name: string }) => b.name)], [undefined, ["live"]])
  assert.match((await post("move/apply", { ...input, expect })).body.error, /No journey was changed\. live: /)
  assert.deepEqual(stored(), before)
})

test("leaving during a move stops it before the switch and frees the next upload", ready, async (t) => {
  journey("add", "1.0")
  const slow = next + "slowly\n"
  const post = await start(t)
  const expect = await stampOf("add")
  const before = stored()
  let held!: ClientRequest
  // During the upload, with an approval for other bytes, and in the sandbox.
  const partial = post("move/apply", { ...input, expect }, next, { hold: (req) => { held = req; req.write(next.slice(0, 20)) } }).then(() => "answered", () => "stopped")
  await until(() => stored().length > before.length)
  assert.match((await post("move/review", input)).body.error, /Another APK is being checked/)
  held.destroy()
  assert.equal(await partial, "stopped")
  await until(() => stored().length === before.length)
  const inspecting = post("move/review", input, slow, { hold: (req) => { held = req; req.end(slow) } }).then(() => "answered", () => "stopped")
  await until(() => scratch().length)
  held.destroy()
  assert.equal(await inspecting, "stopped")
  await until(() => !scratch().length && stored().length === before.length)
  assert.deepEqual(stored(), before)
  assert.equal((await post("move/apply", { ...input, expect })).status, 200)
})

test("a cancelled update never switches, even after its inspection finished", ready, async () => {
  const { updateAndroid } = await import("../src/android/update.ts")
  const { inspectApk } = await import("../src/android/driver.ts")
  journey("add", "1.0")
  const stamp = await stampOf("add")
  const before = stored()
  const ctrl = new AbortController()
  await assert.rejects(updateAndroid("add", apk("2.0"), stamp, async (file) => {
    const info = await inspectApk(file)
    ctrl.abort()
    return info
  }, ctrl.signal))
  assert.deepEqual(stored(), before)
})
