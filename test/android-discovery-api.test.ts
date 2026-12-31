import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { ChildProcess } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { bindGuest } from "../src/android/backend.ts"
import { androidList, build, configFile, configured, describe, type Definition } from "../src/android/registry.ts"
import { pendingCleanups } from "../src/android/staging-cleanup.ts"
import { bindStaging } from "../src/android/staging.ts"
import { dataDir, init, saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { latestRecords, requestStop } from "../src/verify/records.ts"
import { hash } from "../src/work/projects.ts"
import { addJourney, apk, simulatedPhone } from "./phone-suite-fixture.ts"

const worker = join(import.meta.dirname, "../src/verify/worker.ts")

async function setup(t: TestContext, uploads = false, starting: (args: string[]) => void = () => {}) {
  if (uploads) process.env.QA_WORKBENCH_APK_IMPORT = "1"
  else delete process.env.QA_WORKBENCH_APK_IMPORT
  init()
  simulatedPhone("POST /reserve", t)
  // Simulate another editor acting just before a tool or worker starts.
  const child = ChildProcess.prototype as unknown as { spawn(options: { args: string[] }): unknown }
  const { spawn } = child
  t.mock.method(child, "spawn", function (this: typeof child, options: { args: string[] }) {
    starting(options.args)
    return spawn.call(this, options)
  })
  const file = join(temp, "sdk/emulator/phone.py")
  writeFileSync(file, readFileSync(file, "utf8").replace("for index, step in enumerate", String.raw`
if "explore" in plan:
    assert len(plan["steps"]) == 1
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
  assert(!("replay" in review) && !("replay" in data))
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
  // A search approval never extends to a replay.
  for (const extra of [{}, { mayTap: undefined }]) {
    const refused = await post("plan", { ...input, replay: true, ...extra })
    assert.equal(refused.status, 400)
    assert.match(refused.data.error, /Only an offline search can replay/)
  }
  for (const body of [{ ...grant, input: { ...input, replay: true } }, { ...grant, replay: true }])
    assert.equal((await post("start", body)).status, 400)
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
    { source: from("desk") }, { trusted: false }, { name: "desk" }, { replay: true }])
    assert.equal((await send("plan", { ...direct, ...extra })).status, 400)
  const { data: before } = await send("plan", direct)
  assert.equal(before.source, undefined)
  assert.equal(before.size, bytes.length)
  assert.equal(before.staging.requiresCommit, true)
  const go = { input: direct, expect: before.stamp, allowCommit: true }
  const changed = { ...staging, policy: JSON.stringify({ ...policy, verify: undefined }) }
  for (const extra of [{ allowCommit: undefined }, { input: { ...direct, staging: changed } }, { expect: preview.data.stamp },
    { input: { ...direct, replay: true } }])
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

const site = configSchema.parse({ environments: { demo: {
  url: "https://demo.example", agentCommitPaths: ["/orders"],
  sources: { api: { kind: "http", title: "Message", path: "/message", format: "json" } },
} } })
const guest = () => bindGuest({ environment: "demo", source: "api" })
const staging = () => bindStaging({ environment: "demo", staging: {
  format: "qa.android.staging/v1", routes: [{ method: "GET", path: "/catalog" }],
} })

test("a replaced, guest or staging journey never starts as the replay of a saved route", { timeout: 90_000 }, async (t) => {
  // Replace the registration in the gap after its save, either while the
  // replay is planned or just before the detached worker reads it.
  let race: { name: string; worker: boolean; change: (app: Definition) => Definition } | undefined
  const post = await setup(t, false, (args) => {
    if (!race || !existsSync(configFile(race.name)) || !(race.worker ? args[1] === worker : args.includes("-accel-check"))) return
    const next = race.change(configured(race.name))
    race = undefined
    writeFileSync(build(next), "x".repeat(next.info.size))
    write(configFile(next.name), next)
  })
  saveConfig(site)
  await addJourney("pinned", apk("7"), ["Notes"])
  const source = from("pinned")
  const other = "another build"
  const changes: Record<string, (app: Definition) => Definition> = {
    build: (app) => ({ ...app, info: { ...app.info, sha256: hash(other), size: other.length } }),
    route: (app) => ({ ...app, journey: { ...app.journey, steps: app.journey.steps.slice(1) } }),
    guest: (app) => ({ ...app, guest: guest() }),
    staging: (app) => ({ ...app, staging: staging() }),
  }
  for (const [kind, change] of Object.entries(changes)) for (const late of [false, true]) {
    const name = kind + (late ? "-late" : "-early")
    const input = { source, name, label: "Books", replay: true }
    const { data: review } = await post("plan", input)
    race = { name, worker: late, change }
    const { data } = await post("start", { input, expect: review.stamp })
    assert.equal(race, undefined, name + " was not replaced.")
    assert.equal(data.saved, true, name)
    assert.deepEqual(Object.keys(data.replay), ["error"], name)
    assert.match(data.replay.error, late ? /reviewed verification changed/ : /saved journey changed before its replay/, name)
    // Whatever is registered now stays for a separate review.
    assert.ok(androidList().journeys.some((j) => j.name === name), name)
  }
  assert.deepEqual(latestRecords(20), [])

  // Neither network mode can be the source of an automatic replay.
  await addJourney("reader", apk("7"), ["Notes"], { environment: "demo", source: "api" })
  assert.equal((await post("plan", { source: from("reader"), name: "next", label: "Books", replay: true })).status, 400)
  assert.deepEqual(latestRecords(20), [])
})

test("find and verify starts one ordinary report that can pass, fail or be cancelled", { timeout: 120_000 }, async (t) => {
  const post = await setup(t, true)
  const reports = () => latestRecords(20).map((r) => r.id)
  await addJourney("shelf", apk("8"), ["Notes"])
  const input = { source: from("shelf"), name: "shelf-books", label: "Books", limit: 3 }
  const { data: plain } = await post("plan", input)
  const asked = { ...input, replay: true }
  const { data: review } = await post("plan", asked)
  assert.equal(review.replay, true)
  assert.notEqual(review.stamp, plain.stamp)
  // The review covers the replay in both directions. It has no other form.
  for (const body of [
    { input, expect: review.stamp }, { input: asked, expect: plain.stamp },
    { input, expect: plain.stamp, replay: true }, { input: { ...input, replay: false }, expect: plain.stamp },
    { input: asked, expect: review.stamp, allowCommit: true },
    { input: { ...asked, mayTap: ["Browse"] }, expect: review.stamp },
    { input: { ...asked, limit: 4 }, expect: review.stamp },
  ]) assert.equal((await post("start", body)).status, 400)
  assert.ok(!androidList().journeys.some((j) => j.name === input.name))
  assert.deepEqual(reports(), [])

  const { data } = await post("start", { input: asked, expect: review.stamp })
  assert.equal(data.status, "saved")
  assert.equal(data.verdict, undefined)
  const plan = describe(configured("shelf-books"))
  const passed = (await open(data.replay.id, true)).verified!.result
  assert.equal(passed.verdict, "pass")
  assert.deepEqual(passed.items.map((i) => [i.id, i.android?.sha256, i.android?.identity]), [["shelf-books", plan.sha256, plan.identity]])
  assert.equal(passed.items[0]!.android?.staging, undefined)

  // The search reaches the goal of this upload, but its replay does not.
  const upload = async (name: string, label: string, bytes: Buffer) => {
    const input = { trusted: true, name, label, replay: true }
    const { data: review } = await post("plan", input, undefined, {}, bytes)
    return (await post("start", { input, expect: review.stamp }, undefined, {}, bytes)).data
  }
  const broken = await upload("upload-books", "Books", readFileSync(apk("9", "Books")))
  assert.equal(broken.status, "saved")
  assert.equal((await open(broken.replay.id, true)).verified!.result.verdict, "fail")
  assert.ok(configured("upload-books"))

  const held = await upload("upload-hold", "Hold", readFileSync(apk("10")))
  requestStop(held.replay.id)
  assert.equal((await open(held.replay.id, true)).verified!.result.verdict, "cancelled")
  assert.ok(configured("upload-hold"))
  assert.deepEqual(reports(), [held.replay.id, broken.replay.id, data.replay.id])
})

test("only the configured, reviewed and approved model can choose, for one offline search", { timeout: 120_000 }, async (t) => {
  // A stand-in Pi records what it would have sent. No provider is called.
  const bin = join(temp, "model-bin"), wire = join(temp, "model-wire"), off = join(temp, "model-off")
  const account = process.env.PI_CODING_AGENT_DIR!
  for (const dir of [bin, account]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(account, "settings.json"), JSON.stringify({ defaultProvider: "account", defaultModel: "default" }))
  writeFileSync(join(bin, "pi"), `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv
if (args.includes("--version")) process.exit(fs.existsSync(${JSON.stringify(off)}) ? 1 : 0)
const model = args[args.indexOf("--model") + 1]
fs.appendFileSync(${JSON.stringify(wire)}, JSON.stringify({ model, noTools: args.includes("--no-tools"), data: JSON.parse(fs.readFileSync(0, "utf8")) }) + "\\n")
console.log(model === "fixture/broken" ? "Unavailable" : '{"index":0}')
`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = bin + ":" + path
  t.after(() => {
    process.env.PATH = path
    rmSync(join(account, "settings.json"))
    saveConfig(configSchema.parse({}))
  })
  const sent = () => existsSync(wire) ? readFileSync(wire, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []
  const models = (executor?: string, runnerModel?: string) =>
    saveConfig(configSchema.parse({ ...site, models: executor ? { executor: { model: executor } } : {}, runnerModel }))

  const post = await setup(t, true)
  models()
  await addJourney("drawer", apk("11"), ["Notes"])
  const local = { source: from("drawer"), name: "model-books", label: "Books", hint: "Browse" }
  const input = { ...local, agent: true }
  const refused = async (step: string, body: unknown, reason: RegExp, file?: Buffer) => {
    const { status, data } = await post(step, body, undefined, {}, file)
    assert.equal(status, 400, JSON.stringify(data))
    assert.match(data.error, reason)
  }
  // Pi's account default is never a substitute for a Workbench setting.
  await refused("plan", input, /No model is set.*search locally/)
  models(undefined, "bare-name")
  await refused("plan", input, /PROVIDER\/NAME/)
  models(undefined, "fixture/default")
  writeFileSync(off, "")
  await refused("plan", input, /Pi is not available.*search locally/)
  const { data: plain } = await post("plan", local)
  assert(!("model" in plain))
  rmSync(off)

  const review = async (value: object = input) => (await post("plan", value)).data
  const before = await review()
  assert.equal(before.model, "fixture/default")
  models("fixture/explorer", "fixture/default")
  await refused("start", { input, expect: before.stamp, allowModel: true }, /plan changed/)
  for (const change of [
    { allowModel: undefined }, { allowModel: "fixture/explorer" }, { allowCommit: true }, { model: "fixture/other" },
    { input: local }, { input: { ...input, limit: 3 } }, { input: { ...input, model: "fixture/other" } },
    { input: { ...input, agent: "fixture/other" } }, { expect: plain.stamp },
  ]) {
    const { model, stamp } = await review()
    assert.equal(model, "fixture/explorer")
    await refused("start", { input, expect: stamp, allowModel: true, ...change }, /./)
  }
  // A swap uses up the approval, even when the first model comes back.
  const { stamp } = await review()
  models("fixture/other", "fixture/default")
  await refused("start", { input, expect: stamp, allowModel: true }, /plan changed/)
  models("fixture/explorer", "fixture/default")
  assert.notEqual((await review()).stamp, stamp, "a repeated review gets a separate approval")
  await refused("start", { input, expect: stamp, allowModel: true }, /Review this search again/)

  const bytes = readFileSync(apk("12"))
  const upload = { trusted: true, name: "model-upload", label: "Books", agent: true }
  const policy = JSON.stringify({ format: "qa.android.staging/v1", routes: [{ method: "GET", path: "/catalog" }] })
  await refused("plan", { ...upload, mayTap: ["Browse"], staging: { environment: "demo", policy } }, /only in an offline search/, bytes)
  await addJourney("model-guest", apk("11"), ["Notes"], { environment: "demo", source: "api" })
  await refused("plan", { ...input, source: from("model-guest") }, /offline or staging build/)
  assert.ok(!androidList().journeys.some((j) => j.name === input.name))

  // A local search stays local while a model is configured.
  const own = { ...local, name: "local-books" }
  assert.equal((await post("start", { input: own, expect: (await review(own)).stamp })).data.status, "saved")
  assert.deepEqual(sent(), [])

  const asked = { ...input, replay: true }
  const { data } = await post("start", { input: asked, expect: (await review(asked)).stamp, allowModel: true })
  assert.equal(data.status, "saved", JSON.stringify(data))
  const once = [{ model: "fixture/explorer", noTools: true,
    data: { goal: "Browse Books", choices: [{ action: "tap", label: "Browse" }], history: [] } }]
  assert.deepEqual(sent(), once)
  assert.equal((await open(data.replay.id, true)).verified!.result.verdict, "pass")
  assert.deepEqual(sent(), once)

  const { data: raw } = await post("plan", upload, undefined, {}, bytes)
  assert.equal(raw.model, "fixture/explorer")
  const added = await post("start", { input: upload, expect: raw.stamp, allowModel: true }, undefined, {}, bytes)
  assert.equal(added.data.status, "saved")
  assert.equal(sent().length, 2)

  // A failed model is reported. It never becomes a local search or a retry.
  models("fixture/broken")
  const failing = { ...input, name: "model-broken" }
  const grant = { input: failing, expect: (await review(failing)).stamp, allowModel: true }
  const failed = await post("start", grant)
  assert.equal(failed.data.status, "inconclusive")
  assert.match(failed.data.reason, /Check the executor model/)
  await refused("start", grant, /Review this search again/)
  assert.deepEqual(sent().map((s) => s.model), ["fixture/explorer", "fixture/explorer", "fixture/broken"])
  assert.ok(!androidList().journeys.some((j) => j.name === failing.name))
})
