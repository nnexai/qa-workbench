import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs, { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { basename, join } from "node:path"
import { mock, test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { PNG } from "pngjs"
import { doctorApi, type SampleResult } from "../src/android/doctor-http.ts"
import { doctor } from "../src/android/driver.ts"
import { smoke, smokeJourney } from "../src/android/smoke.ts"
import { stepTitle } from "../src/android/spec.ts"
import { serve } from "../src/server.ts"
import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"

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
  const open = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(ui.url + "/api/android/doctor", {
      method: "POST", signal, body: JSON.stringify(body),
      headers: { Origin: ui.url, "X-QA-Key": key, "Content-Type": "application/json", ...headers },
    })
  const post = async (...args: Parameters<typeof open>) => {
    const res = await open(...args)
    return { status: res.status, type: res.headers.get("Content-Type"), data: await res.json() as any }
  }
  return { ui, open, post }
}
const live = { Accept: "text/event-stream" }
const events = (text: string) => text.split("\n\n").slice(0, -1).map((event) => JSON.parse(event.replace(/^data: /, "")))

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

test("phases reach only the request that started the sample", async () => {
  const api = doctorApi({ doctor: async () => setup, async smoke(_signal, progress) {
    progress?.("Building")
    await delay(20)
    progress?.("Starting")
    return { ...setup, smoke: { status: "pass", seconds: 1 } }
  } })
  const seen: string[][] = [[], [], []]
  const one = api.post({ smoke: true }, never, (text) => seen[0]!.push(text))
  await assert.rejects(api.post({ smoke: true }, never, (text) => seen[1]!.push(text)), /already running/)
  await api.post({}, never, (text) => seen[1]!.push(text))
  await one
  await api.post({ smoke: true }, never)
  await api.post({ smoke: true }, never, (text) => seen[2]!.push(text))
  assert.deepEqual(seen, [["Building", "Starting"], [], ["Building", "Starting"]])
})

test("the route needs the page key and origin, and a host that is off builds nothing", async (t) => {
  const before = process.env.QA_ANDROID_BACKEND
  process.env.QA_ANDROID_BACKEND = "disabled"
  t.after(() => { if (before === undefined) delete process.env.QA_ANDROID_BACKEND; else process.env.QA_ANDROID_BACKEND = before })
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
  // Asking for phases changes no check. Without a phase the reply is plain JSON.
  assert.equal((await post({ smoke: true }, { ...live, "X-QA-Key": "wrong" })).status, 403)
  for (const body of forbidden) assert.equal((await post(body, live)).status, 400, JSON.stringify(body))
  const same = await post({ smoke: true }, live)
  assert.deepEqual([same.status, same.type], [200, sample.type])
  assert.equal(same.data.smoke.status, "not-run")
})

simulatedPhoneSuite()
const skip = !(await doctor()).ok && "No private namespace or KVM device on this machine."
const phone = process.platform === "darwin" ? "arm64-v8a on Hypervisor.framework" : "x86_64 on KVM"
const tools = join(temp, "sdk/build-tools/35.0.0")
mkdirSync(join(tools, "lib"))
for (const jar of ["d8.jar", "apksigner.jar"]) writeFileSync(join(tools, "lib", jar), "jar")
// The bash 3.2 of a Mac cannot expand an empty list of compiled classes.
writeFileSync(join(temp, "jdk/bin/javac"), "#!/bin/sh\n: > build/Main.class\n", { mode: 0o755 })
// A Mac keeps the private folders in /private/tmp, whatever TMPDIR says. Follow
// the ones made by this process, apart from any other run on this machine.
const made = mock.method(fs, "mkdtempSync").mock
syncBuiltinESMExports()

test("a page can follow the sample, and other callers still get one JSON result", { skip, timeout: 60_000 }, async (t) => {
  // The fake signer writes the manifest that the fake inspector prints. The
  // simulated phone then stops at the reboot, which it does not support.
  writeFileSync(join(temp, "jdk/bin/java"), `#!/bin/sh
while test $# -gt 1; do
  test "$1" = --out && printf "package: name='org.qa.list' versionCode='1' versionName='1'\\nlaunchable-activity: name='org.qa.list.Main'\\n" > "$2"
  shift
done
:
`, { mode: 0o755 })
  const { open, post } = await server(t)
  const res = await open({ smoke: true }, live)
  assert.equal(res.headers.get("Content-Type"), "text/event-stream")
  const seen = events(await res.text())
  const { result } = seen.pop()
  assert.deepEqual(seen.map((e) => e.progress), [
    "Building the bundled sample",
    "Checking the Android package and journey",
    "Starting Android 36.1 " + phone + " offline",
    ...smokeJourney.steps.slice(0, 4).map((step, i) => "Step " + (i + 1) + " of 6 · " + stepTitle(step)),
  ])
  const plain = await post({ smoke: true })
  assert.match(plain.type!, /^application\/json/)
  for (const { smoke } of [result, plain.data]) {
    assert.equal(smoke.status, "inconclusive")
    assert.deepEqual(smoke.steps.map((s: { status: string }) => s.status), ["pass", "pass", "pass", "not-run", "not-run", "not-run"])
  }
})

for (const headers of [{}, live]) test("a disconnect stops a real sample build and removes its files" + (headers === live ? " while its phases are shown" : ""), {
  skip, timeout: 60_000,
}, async (t) => {
  const scratch = join(temp, "scratch")
  mkdirSync(scratch, { recursive: true })
  const before = process.env.TMPDIR
  process.env.TMPDIR = scratch
  t.after(() => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before })
  // The fake resource compiler never finishes. No SDK or emulator is involved.
  const wait = "sleep 53." + process.pid
  writeFileSync(join(tools, "aapt2"), "#!/bin/sh\n" + wait + "\n", { mode: 0o755 })
  const alive = () => spawnSync("pgrep", ["-f", "^" + wait + "$"]).status === 0
  // Bundling the page can leave a compile cache next to the private folders.
  const left = () => [...new Set([
    ...readdirSync(scratch), ...made.calls.map((call) => String(call.result)).filter((dir) => existsSync(dir)).map((dir) => basename(dir)),
  ])].filter((name) => name.startsWith("qa-"))
  const { open, post } = await server(t)
  assert.equal((await post({})).data.ok, true)
  assert.deepEqual(left(), [])
  const page = new AbortController()
  let first = ""
  const gone = assert.rejects(async () => {
    const res = await open({ smoke: true }, headers, page.signal)
    for await (const chunk of res.body!) first += Buffer.from(chunk)
  })
  for (let i = 0; i < 300 && !alive(); i++) await delay(50)
  assert(alive(), "the build started")
  assert.equal(left().filter((name) => name.startsWith("qa-smoke-")).length, 1)
  // The first phase arrives while the build is still going.
  assert.deepEqual(events(first), headers === live ? [{ progress: "Building the bundled sample" }] : [])
  const refused = await post({ smoke: true }, headers)
  assert.equal(refused.status, 400)
  assert.match(refused.data.error, /already running/)
  page.abort()
  await gone
  for (let i = 0; i < 200 && (alive() || left().length); i++) await delay(50)
  assert.equal(alive(), false)
  assert.deepEqual(left(), [])
})
