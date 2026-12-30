import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { androidList, configured, describe } from "../src/android/registry.ts"
import { pendingCleanups } from "../src/android/staging-cleanup.ts"
import { dataDir, init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { latestRecords } from "../src/verify/records.ts"
import { addJourney, apk, simulatedPhone } from "./phone-suite-fixture.ts"

async function setup(t: TestContext, uploads = false) {
  if (uploads) process.env.QA_WORKBENCH_APK_IMPORT = "1"
  else delete process.env.QA_WORKBENCH_APK_IMPORT
  init()
  simulatedPhone("POST /reserve", t)
  const file = join(temp, "sdk/emulator/phone.py")
  writeFileSync(file, readFileSync(file, "utf8").replace("for index, step in enumerate", String.raw`
assert "explore" in plan and len(plan["steps"]) == 1
out(choices=[dict(action="tap",label="Browse")])
assert input()=="0"
out(acted=0)
if plan.get("staging"):
    assert plan["explore"]["mayTap"] == ["Browse"]
    read()
if plan["steps"][0].get("label") == "Wait for stop": time.sleep(60)
out(found=True)
out(done=True)
raise SystemExit(0)
for index, step in enumerate`))
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!
  return async (op: string, value: unknown, signal?: AbortSignal, headers?: Record<string, string>, file?: Buffer) => {
    const meta = Buffer.from(JSON.stringify(value))
    const response = await fetch(ui.url + "/api/android/" + (file ? "import/" : "") + "discovery/" + op, {
      method: "POST", signal, body: file ? Buffer.concat([meta, file]) : meta,
      headers: { Origin: ui.url, "X-QA-Key": key, ...(file
        ? { "Content-Type": "application/octet-stream", "X-QA-APK": String(meta.length) }
        : { "Content-Type": "application/json" }), ...headers },
    })
    return { status: response.status, data: await response.json() as any }
  }
}

function from(app: string) {
  const { name, identity, sha256 } = describe(configured(app))
  return { name, identity, sha256 }
}

test("Apps pins offline discovery to an existing build and saves a route without certifying it", { timeout: 45_000 }, async (t) => {
  const post = await setup(t)
  assert.equal((await post("plan", { name: "books", label: "Books", trusted: true }, undefined, {}, readFileSync(apk("1")))).status, 403)
  await addJourney("notes", apk("1"), ["Notes"])
  const input = { source: from("notes"), name: "books", label: "Books", hint: "Browse" }
  assert.equal((await post("plan", input, undefined, { "X-QA-Key": "" })).status, 403)
  assert.equal((await post("plan", input, undefined, { Origin: "https://other.invalid" })).status, 403)
  for (const extra of [
    { model: "remote" }, { apk: "/tmp/example.apk" }, { label: "Books", id: "shelf" },
    { limit: 0 }, { name: "notes" }, { staging: {} }, { mayTap: ["Browse"] }, { allowCommit: true },
  ]) assert.equal((await post("plan", { ...input, ...extra })).status, 400)
  const { data: review } = await post("plan", input)
  assert.equal(review.goal.label, "Books")
  assert.equal(review.saveAs, "books")
  assert.equal(review.staging, undefined)
  const expected = { input, expect: review.stamp }
  assert.equal((await post("start", { ...expected, allowCommit: true })).status, 400)
  assert.equal((await post("start", { ...expected, input: { ...input, label: "Other" } })).status, 400)
  assert.equal((await post("start", { input })).status, 400)
  const { data } = await post("start", expected)
  assert.equal(data.status, "saved")
  assert.equal(data.verdict, undefined)
  assert.deepEqual(configured("books").journey.steps, [{ action: "tap", label: "Browse" }, { action: "visible", label: "Books" }])
  assert.equal((await post("start", expected)).status, 400)
  await addJourney("notes", apk("2"), ["Notes"])
  assert.equal((await post("plan", { ...input, name: "next" })).status, 400)
  assert.deepEqual(latestRecords(20), [])
})

test("staging discovery stops on disconnect, waits for cleanup and cannot inherit an approval", { timeout: 60_000 }, async (t) => {
  let reserved = false
  const calls: string[] = []
  const backend = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.url === "/reserve") reserved = true
    if (req.url === "/release") reserved = false
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ reserved }))
  }).listen(0, "127.0.0.1")
  await once(backend, "listening")
  t.after(() => { backend.closeAllConnections(); backend.close() })
  const addr = backend.address()
  assert.ok(addr && typeof addr !== "string")
  const post = await setup(t, true)
  saveConfig(configSchema.parse({ environments: {
    desk: { url: "http://127.0.0.1:" + addr.port, agentCommitPaths: ["/reserve", "/release"] },
  } }))
  await addJourney("desk", apk("3"), ["Start"], { environment: "desk", staging: {
    format: "qa.android.staging/v1", routes: [{ method: "POST", path: "/reserve" }],
    verify: { path: "/state", pointer: "/reserved", equals: true },
    cleanup: { path: "/release", verify: { path: "/state", pointer: "/reserved", equals: false } },
  } })
  const input = { source: from("desk"), name: "new-desk", label: "Wait for stop", mayTap: ["Browse"] }
  const { data: review } = await post("plan", input)
  assert.deepEqual(review.mayTap, ["Browse"])
  assert.equal(review.staging.requiresCommit, true)
  const grant = { input, expect: review.stamp, allowCommit: true }
  assert.equal((await post("start", { input, expect: review.stamp })).status, 400)
  assert.equal((await post("start", { ...grant, input: { ...input, mayTap: ["Other"] } })).status, 400)
  assert.equal((await post("plan", { ...input, mayTap: undefined })).status, 400)
  assert.deepEqual(calls, [])
  const ctrl = new AbortController()
  const run = post("start", grant, ctrl.signal)
  const wait = async (condition: () => boolean) => {
    const until = Date.now() + 15_000
    while (!condition() && Date.now() < until) await delay(50)
    assert.ok(condition(), JSON.stringify(calls))
  }
  await wait(() => reserved)
  const other = await post("start", grant)
  assert.match(other.data.error, /already finding/)
  // An APK upload uses the same slot. It cannot start a second search.
  const bytes = readFileSync(apk("4"))
  const upload = { trusted: true, name: "uploaded", label: "Confirmed" }
  const preview = await post("plan", upload, undefined, {}, bytes)
  assert.equal(preview.status, 200)
  const second = await post("start", { input: upload, expect: preview.data.stamp }, undefined, {}, bytes)
  assert.match(second.data.error, /already finding/)
  ctrl.abort()
  await assert.rejects(run, /aborted/i)
  await wait(() => !reserved && pendingCleanups().outstanding.length === 0)
  assert.deepEqual(calls, ["POST /reserve", "POST /release", "GET /state"])
  assert.ok(!androidList().journeys.some((r) => r.name === input.name))
  const next = { ...input, label: "Reserved" }
  const { data } = await post("plan", next)
  assert.equal((await post("start", { input: next, expect: data.stamp })).status, 400)
  const done = await post("start", { input: next, expect: data.stamp, allowCommit: true })
  assert.equal(done.data.status, "saved")
  assert.equal(done.data.staging.cleanup, "verified")
  assert.equal(done.data.staging.verification, "matched")
  assert.equal(done.data.verdict, undefined)
  assert.deepEqual(calls.slice(3), ["POST /reserve", "GET /state", "POST /release", "GET /state"])
  assert.deepEqual(latestRecords(20), [])

  // No registration or scripted journey is required for a new staging APK.
  const policy = configured("desk").staging!.policy
  const staging = { environment: "desk", policy: JSON.stringify(policy) }
  const direct = { ...upload, staging, mayTap: ["Browse"] }
  const send = (step: string, body: unknown) => post(step, body, undefined, {}, bytes)
  const count = calls.length
  for (const extra of [{ mayTap: undefined }, { staging: { ...staging, policy: "{" } }, { model: "remote" },
    { source: from("desk") }, { trusted: false }, { name: "desk" }])
    assert.equal((await send("plan", { ...direct, ...extra })).status, 400)
  const { data: before } = await send("plan", direct)
  assert.equal(before.source, undefined)
  assert.equal(before.size, bytes.length)
  assert.equal(before.staging.requiresCommit, true)
  const go = { input: direct, expect: before.stamp, allowCommit: true }
  const changed = { ...staging, policy: JSON.stringify({ ...policy, verify: undefined }) }
  for (const extra of [{ allowCommit: undefined }, { input: { ...direct, staging: changed } }, { expect: preview.data.stamp }])
    assert.equal((await send("start", { ...go, ...extra })).status, 400)
  assert.equal(calls.length, count)
  assert.ok(!androidList().journeys.some((j) => j.name === direct.name))
  const result = await send("start", go)
  assert.equal(result.data.status, "saved")
  assert.equal(result.data.staging.cleanup, "verified")
  assert.deepEqual(configured(direct.name).staging?.policy, policy)
  assert.deepEqual(calls.slice(count), ["POST /reserve", "GET /state", "POST /release", "GET /state"])
  assert.deepEqual(latestRecords(20), [])
})

test("direct discovery pins the uploaded APK, goal and action limit and saves only the finished route", { timeout: 45_000 }, async (t) => {
  const post = await setup(t, true)
  const bytes = readFileSync(apk("5"))
  const send = (op: string, raw: unknown, file = bytes) => post(op, raw, undefined, {}, file)
  const input = { name: "raw-build", trusted: true, label: "Books", limit: 3 }
  const { data } = await send("plan", input)
  assert.equal(data.size, bytes.length)
  assert.equal(data.version, "5")
  assert.equal(data.source, undefined)
  const approved = { input, expect: data.stamp }
  assert.equal((await send("start", approved, readFileSync(apk("6")))).status, 400)
  for (const change of [{ label: "Other" }, { limit: 4 }, { name: "other" }, { trusted: false }, { mayTap: ["Browse"] }])
    assert.equal((await send("start", { ...approved, input: { ...input, ...change } })).status, 400)
  assert.equal((await send("start", { ...approved, allowCommit: true })).status, 400)
  assert.ok(!androidList().journeys.some((j) => j.name === input.name))
  const result = await send("start", approved)
  assert.equal(result.data.status, "saved")
  assert.equal(result.data.verdict, undefined)
  const saved = configured(input.name)
  assert.equal(saved.info.sha256, data.sha256)
  assert.deepEqual(saved.journey.steps, [{ action: "tap", label: "Browse" }, { action: "visible", label: "Books" }])
  assert.equal((await send("start", approved)).status, 400)
  assert.deepEqual(readdirSync(join(dataDir, "android", "builds")).filter((n) => n.startsWith("upload-")), [])
  assert.deepEqual(latestRecords(20), [])
})
