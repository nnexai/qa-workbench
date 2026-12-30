import { temp } from "./support.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { request, type ClientRequest } from "node:http"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { apkLimit } from "../src/android/apk-input.ts"
import { doctor } from "../src/android/driver.ts"
import { androidList, configFile, configured, registerAndroid } from "../src/android/registry.ts"
import { openingCheck } from "../src/android/opening.ts"
import { launch } from "../src/browser.ts"
import { configDir, dataDir, init } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { latestRecords } from "../src/verify/records.ts"
import { hash } from "../src/work/projects.ts"

// Scripts stand in for the SDK. The server, sandbox and registry are real and
// no phone starts. An APK that says so is unsigned or slow to read.
init()
simulatedPhone()
// The sandbox copies go here too, apart from any other test on this machine.
const shared = process.env.TMPDIR
process.env.TMPDIR = temp
const tools = join(process.env.ANDROID_HOME!, "build-tools/35.0.0")
writeFileSync(join(tools, "apksigner"), '#!/bin/sh\n! head -c 4000 "$2" | grep -q unsigned\n', { mode: 0o755 })
writeFileSync(join(tools, "aapt2"), "#!/bin/sh\ncase $(head -c 4000 /app.apk) in *slowly*) sleep 14;; *briefly*) sleep 1;; esac\nhead -c 4000 /app.apk\n", { mode: 0o755 })
const ready = { timeout: 60_000, skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }

const registry = join(configDir, "android")
const builds = join(dataDir, "android", "builds")
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : [])
const stored = () => [files(registry), files(builds)]
const scratch = () => readdirSync(temp).filter((name) => name.startsWith("qa-apk-"))
const text = (file: string) => readFileSync(file, "utf8")
const input = { name: "timer", by: "label", value: "Start timer", trusted: true }

beforeEach(() => {
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  for (const dir of [registry, builds]) rmSync(dir, { recursive: true, force: true })
})

type Sent = { headers?: Record<string, string | undefined>; step?: string; hold?: (req: ClientRequest) => void }
async function start(t: TestContext) {
  const ui = await serve(0)
  let open = true
  const close = async () => { if (open) { open = false; await ui.close() } }
  t.after(close)
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!
  function post(meta: unknown, bytes: string, { headers, step = "review", hold }: Sent = {}) {
    return new Promise<{ status: number; body: any; text: string }>((resolve, reject) => {
      const all = {
        Origin: ui.url, "X-QA-Key": key, "Content-Type": "application/octet-stream",
        "Content-Length": String(Buffer.byteLength(bytes)),
        "X-QA-APK": typeof meta === "string" ? meta : encodeURIComponent(JSON.stringify(meta)), ...headers,
      }
      const req = request(ui.url + "/api/android/import/" + step, {
        method: "POST", headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)), agent: false,
      }, (res) => {
        let text = ""
        res.setEncoding("utf8").on("data", (s) => (text += s)).on("end", () => {
          req.destroy()
          resolve({ status: res.statusCode!, body: JSON.parse(text), text })
        })
      })
      req.on("error", reject)
      if (hold) hold(req)
      else req.end(bytes)
    })
  }
  return { url: ui.url, key, post, close }
}
async function until(what: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (await what()) return
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.fail("Timed out waiting for " + what)
}

test("nothing accepts an APK unless the server was started with the import enabled", ready, async (t) => {
  for (const value of [undefined, "", "0", "true"]) {
    if (value === undefined) delete process.env.QA_WORKBENCH_APK_IMPORT
    else process.env.QA_WORKBENCH_APK_IMPORT = value
    const { url, key, post, close } = await start(t)
    // Changing it later does not switch a running server.
    process.env.QA_WORKBENCH_APK_IMPORT = "1"
    const list = await (await fetch(url + "/api/android/apps", { headers: { "X-QA-Key": key } })).json()
    assert.deepEqual(Object.keys(list).filter((k) => /import/i.test(k)), [])
    for (const step of ["review", "save"]) {
      assert.equal((await post(input, text(apk("1.0")), { step })).status, 403)
      assert.equal((await post(input, "{}", { step, headers: { "Content-Type": "application/json" } })).status, 404)
    }
    await close()
  }
  assert.deepEqual(stored(), [[], []])
})

test("a review stores nothing and a save registers exactly the reviewed app", ready, async (t) => {
  const { post } = await start(t)
  const file = apk("1.0")
  const review = await post({ ...input, value: "  Start timer " }, text(file))
  assert.equal(review.status, 200, review.text)
  assert.deepEqual(
    [review.body.name, review.body.version, review.body.sha256, review.body.size, review.body.journey],
    ["timer", "1.0", hash(text(file)), text(file).length,
      { title: "Opening screen shows “Start timer”", package: "org.qa.notes", steps: [{ action: "visible", label: "Start timer" }] }])
  assert.deepEqual(stored(), [[], []])
  const { expect } = review.body
  const saved = await post({ ...input, expect }, text(file), { step: "save" })
  assert.equal(saved.status, 200, saved.text)
  assert.deepEqual(stored(), [["timer.json"], ["timer-" + hash(text(file)) + ".apk"]])
  assert.equal(statSync(join(builds, files(builds)[0]!)).mode & 0o777, 0o600)
  assert.doesNotMatch(review.text + saved.text, new RegExp(temp + "|upload-"))
  assert.deepEqual(latestRecords(), [])
  // The CLI would have made the same registration.
  await registerAndroid("same", file, undefined, false, undefined, openingCheck({ label: "Start timer" }))
  assert.deepEqual({ ...configured("same"), name: "timer" }, configured("timer"))

  // An approval cannot be used to replace what it created.
  const again = await post({ ...input, expect }, text(file), { step: "save" })
  assert.match(again.body.error, /name is taken/)
  const byId = await post({ ...input, name: "start", by: "id", value: "start_button" }, text(file))
  assert.deepEqual(byId.body.journey.steps, [{ action: "visible", id: "start_button" }])
})

test("a save needs the reviewed bytes, name and check", ready, async (t) => {
  const { post } = await start(t)
  const bytes = text(apk("1.0"))
  const { expect } = (await post(input, bytes)).body
  const save = async (meta: object, body = bytes) => (await post({ ...input, expect, ...meta }, body, { step: "save" })).body.error
  for (const [meta, body] of [
    [{}, bytes + "x"], [{}, text(apk("2.0"))], [{ value: "Start Timer" }], [{ name: "other" }], [{ by: "id", value: "start" }],
    [{ expect: "0".repeat(64) }],
  ] as const) assert.match(await save(meta, body), /changed after the review/)
  assert.match(await save({ expect: undefined }), /expect/)
  assert.match(await save({ trusted: false }), /trusted/)
  assert.deepEqual(stored(), [[], []])

  // Even a damaged registration keeps its name.
  mkdirSync(registry, { recursive: true })
  writeFileSync(configFile("timer"), "{")
  assert.match(await save({}), /name is taken/)
  assert.match((await post(input, bytes)).body.error, /name is taken/)
  assert.equal(text(configFile("timer")), "{")
  assert.deepEqual(files(builds), [])
})

test("a name taken by the CLI during a save is never overwritten", ready, async (t) => {
  const { post } = await start(t)
  const bytes = text(apk("1.0")) + "briefly\n"
  const { expect } = (await post(input, bytes)).body
  const save = post({ ...input, expect }, bytes, { step: "save" })
  await until(() => scratch().length)
  const other = await registerAndroid("timer", apk("2.0"), undefined, false, undefined, openingCheck({ label: "Open" }))
  assert.match((await save).body.error, /name is taken/)
  assert.equal(configured("timer").info.sha256, other.sha256)
  assert.deepEqual(files(builds), ["timer-" + other.sha256 + ".apk"])
})

test("an APK of exactly the largest size is accepted", ready, async (t) => {
  const { post } = await start(t)
  const bytes = text(apk("1.0"))
  const { status, body } = await post(input, bytes + "x".repeat(apkLimit - bytes.length))
  assert.deepEqual([status, body.size], [200, apkLimit], body.error)
  assert.deepEqual([stored(), scratch()], [[[], []], []])
})

test("a failed registration leaves no private build", { ...ready, skip: ready.skip || (process.getuid?.() === 0 && "Permissions do not apply to root.") }, async (t) => {
  const { post } = await start(t)
  const bytes = text(apk("1.0"))
  const { expect } = (await post(input, bytes)).body
  mkdirSync(registry, { recursive: true })
  t.after(() => chmodSync(registry, 0o700))
  chmodSync(registry, 0o500)
  const failed = await post({ ...input, expect }, bytes, { step: "save" })
  assert.equal(failed.status, 400)
  assert.doesNotMatch(failed.text, new RegExp(temp))
  assert.deepEqual(stored(), [[], []])
  chmodSync(registry, 0o700)
  chmodSync(builds, 0o500)
  t.after(() => existsSync(builds) && chmodSync(builds, 0o700))
  const full = await post(input, bytes)
  assert.equal(full.status, 400)
  assert.doesNotMatch(full.text, new RegExp(temp))
  chmodSync(builds, 0o700)
  assert.equal((await post(input, bytes)).status, 200)
})

test("foreign, malformed and oversized requests are refused before anything is stored", ready, async (t) => {
  const { post } = await start(t)
  const bytes = text(apk("1.0"))
  for (const headers of [
    { "X-QA-Key": undefined }, { "X-QA-Key": "wrong" }, { Origin: undefined }, { Origin: "http://evil.example" },
    { Host: "evil.example" }, { "Content-Type": "application/json" }, { "Content-Type": undefined }, { "Content-Type": "multipart/form-data" },
  ]) assert.equal((await post(input, bytes, { headers })).status, 403, JSON.stringify(headers))
  for (const [meta, reason] of [
    ["", /details could not be read/], ["%E0%A4%A", /details could not be read/], ["{", /details could not be read/],
    [encodeURIComponent(JSON.stringify({ ...input, value: "x".repeat(5000) })), /details could not be read/],
    [encodeURIComponent('{"name":"a","name":"b"}'), /details could not be read/],
    [[], /object/], [{ ...input, trusted: undefined }, /trusted/], [{ ...input, trusted: "yes" }, /trusted/],
    [{ ...input, path: "/etc/passwd" }, /path/], [{ ...input, url: "http://127.0.0.1" }, /url/], [{ ...input, guest: {} }, /guest/],
    [{ ...input, replace: true }, /replace/], [{ ...input, name: "../timer" }, /short lowercase name/], [{ ...input, name: "constructor" }, /Reserved/],
    [{ ...input, value: " " }, /one full line/], [{ ...input, value: "a\nb" }, /one full line/], [{ ...input, value: "x".repeat(161) }, /one full line/],
    [{ ...input, by: "id", value: "org.qa.notes:id/start" }, /resource name alone/], [{ ...input, by: "text" }, /by/],
  ] as const) {
    const { status, body } = await post(meta, bytes)
    assert.equal(status, 400)
    assert.match(body.error, reason, JSON.stringify(meta))
  }
  // The declared size decides, so no such file is ever received.
  const big = await post(input, "", { headers: { "Content-Length": String(apkLimit + 1) }, hold: (req) => req.flushHeaders() })
  assert.match(big.body.error, /at most 160 MiB/)
  const unsized = await post(input, bytes, { headers: { "Content-Length": undefined, "Transfer-Encoding": "chunked" } })
  assert.match(unsized.body.error, /at most 160 MiB/)
  assert.match((await post(input, "")).body.error, /at most 160 MiB/)
  assert.match((await post(input, bytes, { step: "remove" })).body.error, /Unknown/)
  assert.deepEqual(stored(), [[], []])
})

test("an unusable APK is refused without repeating its content", ready, async (t) => {
  const { post } = await start(t)
  const bytes = text(apk("1.0"))
  for (const [body, reason] of [
    ["ContentCanary", /valid application ID/], [bytes + "ContentCanary unsigned\n", /signature/],
    [bytes.replace("launchable-activity", "ContentCanary"), /launcher activity/],
    [bytes.replaceAll("org.qa.notes", "qa.workbench.inspect") + "ContentCanary", /valid application ID/],
  ] as const) {
    const refused = await post(input, body)
    assert.equal(refused.status, 400)
    assert.match(refused.body.error, reason)
    assert.doesNotMatch(refused.text, new RegExp("ContentCanary|" + temp))
  }
  assert.deepEqual([stored(), scratch()], [[[], []], []])
})

test("one upload runs at a time and an interrupted one leaves nothing", ready, async (t) => {
  // Leftovers of a killed server go at startup. A live owner keeps its file.
  mkdirSync(builds, { recursive: true })
  const { identity } = await import("../src/process-owner.ts")
  const uuid = "-00000000-0000-4000-8000-000000000000.apk"
  const mine = "upload-" + identity(process.pid).replaceAll("/", "_") + uuid
  for (const name of [mine, "upload-999999999_1_gone" + uuid]) writeFileSync(join(builds, name), "part")
  const { post, close } = await start(t)
  assert.deepEqual(files(builds), [mine])
  rmSync(join(builds, mine))

  const bytes = text(apk("1.0"))
  let held!: ClientRequest
  const partial = () => post(input, bytes, { hold: (req) => { held = req; req.write(bytes.slice(0, 20)) } }).then(() => "answered", () => "stopped")
  const first = partial()
  await until(() => files(builds).length === 1)
  assert.equal(statSync(join(builds, files(builds)[0]!)).mode & 0o777, 0o600)
  assert.match((await post(input, bytes)).body.error, /Another APK is being checked/)
  held.destroy()
  assert.equal(await first, "stopped")
  await until(() => !files(builds).length)
  assert.equal((await post(input, bytes)).status, 200)

  // Leaving during the inspection stops the sandbox and frees the next turn.
  const slow = post(input, bytes + "slowly\n", { hold: (req) => { held = req; req.end(bytes + "slowly\n") } }).then(() => "answered", () => "stopped")
  await until(() => scratch().length === 1)
  held.destroy()
  assert.equal(await slow, "stopped")
  await until(() => !files(builds).length && !scratch().length)
  assert.equal((await post(input, bytes)).status, 200)

  const last = partial()
  await until(() => files(builds).length === 1)
  await close()
  assert.equal(await last, "stopped")
  assert.deepEqual([stored(), scratch()], [[[], []], []])
})

test("a first app is chosen, reviewed and saved in the browser without running it", { ...ready, timeout: 90_000 }, async (t) => {
  const { url } = await start(t)
  // Chrome's socket path has a length limit that a nested folder can exceed.
  if (shared) process.env.TMPDIR = shared
  else delete process.env.TMPDIR
  const browser = await launch()
  process.env.TMPDIR = temp
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  const sent: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (r.method() === "POST") sent.push(r.url().slice(url.length)) })
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "import-" + name + "-" + width + ".png"), fullPage: true })
    }
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).innerText || document.activeElement!.id)
  await page.goto(url + "/#runs/android")
  await page.getByRole("heading", { name: "Add your first Android app" }).waitFor()
  await page.getByText("Use the command line instead").click()
  await page.getByText("qa android doctor").waitFor()
  assert.equal(await page.getByText("qa android doctor").evaluate((el) => getComputedStyle(el).display), "block")
  await page.getByText("Use the command line instead").click()

  await button("Review app").click()
  await page.getByRole("alert").getByText("Check the highlighted fields.").waitFor()
  await page.getByText("Confirm that you trust this build before it is sent.").waitFor()
  assert.deepEqual(sent, [])
  assert.match(await page.evaluate(() => document.activeElement!.getAttribute("type") ?? ""), /file/)
  await look("errors")

  const file = page.getByLabel("APK file")
  const trust = page.getByRole("checkbox", { name: /I trust this build/ })
  const bytes = text(apk("1.0"))
  const choose = (name: string, body: string) => file.setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(body) })
  await choose("Timer Release.apk", bytes + "slowly\n")
  assert.equal(await page.getByLabel("Short name").inputValue(), "timer-release")
  await page.getByLabel("Exact label").fill("Start timer")
  await trust.check()
  await page.getByLabel("Exact label").press("Enter")
  await page.getByRole("status").getByText(/Sending the APK/).waitFor()
  assert.equal(await focused(), "Cancel")
  await until(() => scratch().length)
  await look("sending")
  await button("Cancel").click()
  await page.getByText("Cancelled. Nothing was saved.").waitFor()
  assert.equal(await focused(), "Review app")
  await until(() => !files(builds).length)

  // Trust covers one build only.
  await choose("timer.apk", bytes + "unsigned\n")
  assert(!(await trust.isChecked()))
  await trust.check()
  await button("Review app").click()
  await page.getByRole("alert").getByText(/could not verify this APK's signature/).waitFor()
  await choose("timer.apk", bytes)
  await trust.check()
  await button("Review app").click()
  await page.getByRole("heading", { name: "Review this app" }).waitFor()
  assert.equal(await focused(), "Review this app")
  const review = page.locator(".apk-review")
  for (const part of ["org.qa.notes", "1.0", hash(bytes), "Check that label “Start timer” is visible", "0.1 MB"])
    await review.getByText(part, { exact: true }).waitFor()
  assert.deepEqual(stored(), [[], []])
  await look("review")

  // A change needs a new review. The chosen file and values stay.
  await button("Change details").click()
  assert.equal(await page.getByLabel("Exact label").inputValue(), "Start timer")
  await page.getByLabel("Find by").selectOption("id")
  await page.getByLabel("Resource ID", { exact: true }).last().fill("start_button")
  await button("Review app").click()
  await review.getByText("Check that resource ID start_button is visible").waitFor()
  await registerAndroid("timer", apk("2.0"), undefined, false, undefined, openingCheck({ label: "Open" }))
  await button("Save app").click()
  await page.getByText("That Android journey name is taken. Choose another name.").waitFor()
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).value), "timer")
  // An early answer to a large file is shown, not lost as a broken connection.
  const large = join(temp, "large.apk")
  writeFileSync(large, bytes + "x".repeat(80 * 1024 ** 2))
  await file.setInputFiles(large)
  await page.getByLabel("Short name").fill("timer")
  await trust.check()
  await button("Review app").click()
  await page.getByText("That Android journey name is taken. Choose another name.").waitFor()
  await choose("timer.apk", bytes)
  await trust.check()
  await page.getByLabel("Short name").fill("first")
  await button("Review app").click()
  await button("Save app").click()
  await page.waitForURL(/#runs\/android\/first$/)
  await page.getByRole("heading", { name: "Journey · first" }).waitFor()
  await page.getByText("Not tested yet").waitFor()
  await page.getByRole("link", { name: "New journey for this app" }).waitFor()
  assert(await button("Run journey").isVisible())
  assert.deepEqual(androidList().journeys.map((j) => j.name), ["first", "timer"])
  assert.deepEqual(latestRecords(), [])
  assert.deepEqual([files(builds).length, scratch()], [2, []])
  assert(sent.every((path) => /^\/api\/(android\/import\/(review|save)|verify\/plan)$/.test(path)), sent.join())

  // Later apps use the same form in the folded area.
  await page.goto(url + "/#runs/deployment")
  await page.getByText("Add an Android app", { exact: true }).click()
  await button("Review app").waitFor()
  await look("another")
  assert.deepEqual(errors, [])
})
