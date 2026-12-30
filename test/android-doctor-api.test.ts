import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { PNG } from "pngjs"
import { doctorApi, type SampleResult } from "../src/android/doctor-http.ts"
import { doctor } from "../src/android/driver.ts"
import { smoke, smokeJourney } from "../src/android/smoke.ts"
import { stepTitle } from "../src/android/spec.ts"
import { serve } from "../src/server.ts"
import { simulatedPhone } from "./phone-suite-fixture.ts"

const never = new AbortController().signal
const setup = { ok: true, emulator: undefined, issues: [] }
const forbidden = [
  null, [], "smoke", { smoke: false }, { smoke: "true" }, { smoke: 1 }, { smoke: null }, { smoke: true, apk: "/tmp/mine.apk" },
  { backend: "macos-hvf" }, { sdk: "/opt/sdk" }, { smoke: true, journey: {} },
]

async function server(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!
  const post = async (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) => {
    const res = await fetch(ui.url + "/api/android/doctor", {
      method: "POST", signal, body: JSON.stringify(body),
      headers: { Origin: ui.url, "X-QA-Key": key, "Content-Type": "application/json", ...headers },
    })
    return { status: res.status, data: await res.json() as any }
  }
  return { ui, post }
}

test("the setup check and the sample share one strict request", async () => {
  const calls: string[] = []
  const api = doctorApi({
    doctor: async () => { calls.push("doctor"); return setup },
    smoke: async () => { calls.push("smoke"); return { ...setup, smoke: { status: "pass", seconds: 1 } } },
  })
  for (const body of forbidden) await assert.rejects(api.post(body, never), JSON.stringify(body))
  assert.deepEqual(calls, [])
  assert.deepEqual(await api.post({}, never), setup)
  assert.deepEqual(calls, ["doctor"], "a check never starts the sample")
  assert.equal((await api.post({ smoke: true }, never) as SampleResult).smoke.status, "pass")
  assert.deepEqual(calls, ["doctor", "smoke"])
})

test("the real smoke result keeps its six steps and no host path", async () => {
  const image = new PNG({ width: 540, height: 1140 })
  image.data[4000] = 1
  const png = PNG.sync.write(image)
  let folder = ""
  const api = doctorApi({ doctor: async () => setup, smoke: (signal) => smoke(signal, undefined, {
    doctor: async () => setup,
    async build(dir) { folder = dir; return join(dir, "list.apk") },
    run: async ({ output }) => ({ observations: smokeJourney.steps.map((step, index) => {
      const file = "0" + (index + 1) + ".png"
      writeFileSync(join(output, file), png)
      return { index, title: stepTitle(step), status: "pass", reason: "Seen.", image: file }
    }) }),
  }) })
  const result = await api.post({ smoke: true }, never) as SampleResult
  assert.equal(result.smoke.status, "pass", result.smoke.reason)
  assert.equal(result.smoke.steps!.length, 6)
  assert(folder && !JSON.stringify(result).includes(folder))
})

test("one sample runs at a time, a retry waits for cleanup, and close drains it", async () => {
  let [running, most, started] = [0, 0, 0]
  const api = doctorApi({ doctor: async () => setup, async smoke(signal) {
    most = Math.max(most, ++running)
    started++
    if (!signal.aborted) await new Promise((done) => signal.addEventListener("abort", done, { once: true }))
    await delay(60)
    running--
    return { ...setup, ok: false, smoke: { status: "cancelled", seconds: 0 } }
  } })
  const first = new AbortController()
  const one = api.post({ smoke: true }, first.signal)
  await assert.rejects(api.post({ smoke: true }, never), /already running on this server/)
  assert.deepEqual(await api.post({}, never), setup, "tools can be checked meanwhile")
  first.abort()
  // Only one of two waiting retries may start.
  const retry = api.post({ smoke: true }, never)
  const other = assert.rejects(api.post({ smoke: true }, never), /already running/)
  const gone = new AbortController()
  const left = assert.rejects(api.post({ smoke: true }, gone.signal))
  gone.abort()
  await Promise.all([one, other, left])
  assert.deepEqual([running, started], [1, 2])
  await api.close()
  assert.equal(running, 0, "close waits for the cleanup")
  await retry
  await assert.rejects(api.post({ smoke: true }, never))
  assert.deepEqual([most, started], [1, 2])
})

test("the route needs the page key and origin, and a host that is off builds nothing", async (t) => {
  process.env.QA_ANDROID_BACKEND = "disabled"
  t.after(() => { delete process.env.QA_ANDROID_BACKEND })
  const { ui, post } = await server(t)
  assert.equal((await post({}, { "X-QA-Key": "wrong" })).status, 403)
  assert.equal((await post({}, { Origin: "http://elsewhere.example" })).status, 403)
  assert.equal((await post({}, { "Content-Type": "text/plain" })).status, 403)
  assert.equal((await fetch(ui.url + "/api/android/doctor")).status, 403)
  for (const body of forbidden) assert.equal((await post(body)).status, 400, JSON.stringify(body))
  const checked = await post({})
  assert.equal(checked.status, 200)
  assert.equal(checked.data.ok, false)
  assert.equal(checked.data.issues.length, 1)
  assert.equal(checked.data.smoke, undefined)
  const sample = await post({ smoke: true })
  assert.equal(sample.data.smoke.status, "not-run")
  assert.deepEqual(sample.data.issues, checked.data.issues)
})

simulatedPhone()
const ready = (await doctor()).ok
test("a disconnect stops a real sample build and removes its files", {
  skip: !ready && "No private namespace or KVM device on this machine.", timeout: 60_000,
}, async (t) => {
  const scratch = join(temp, "scratch")
  mkdirSync(scratch)
  const before = process.env.TMPDIR
  process.env.TMPDIR = scratch
  t.after(() => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before })
  // The fake resource compiler never finishes. No SDK or emulator is involved.
  const wait = "sleep 53." + process.pid
  mkdirSync(join(temp, "sdk/build-tools/35.0.0/lib"))
  for (const jar of ["d8.jar", "apksigner.jar"]) writeFileSync(join(temp, "sdk/build-tools/35.0.0/lib", jar), "jar")
  writeFileSync(join(temp, "sdk/build-tools/35.0.0/aapt2"), "#!/bin/sh\n" + wait + "\n", { mode: 0o755 })
  const alive = () => spawnSync("pgrep", ["-f", "^" + wait + "$"]).status === 0
  // Bundling the page can leave a compile cache next to the private folders.
  const left = () => readdirSync(scratch).filter((name) => name.startsWith("qa-"))
  const { post } = await server(t)
  assert.equal((await post({})).data.ok, true)
  assert.deepEqual(left(), [])
  const page = new AbortController()
  const gone = assert.rejects(post({ smoke: true }, {}, page.signal))
  for (let i = 0; i < 300 && !alive(); i++) await delay(50)
  assert(alive(), "the build started")
  assert.equal(left().filter((name) => name.startsWith("qa-smoke-")).length, 1)
  assert.match((await post({ smoke: true })).data.error, /already running/)
  page.abort()
  await gone
  for (let i = 0; i < 200 && (alive() || left().length); i++) await delay(50)
  assert.equal(alive(), false)
  assert.deepEqual(left(), [])
})
