import { clear } from "./android-apps-fixture.ts"
import { bytes, notes, privatePaths, ready, scratch, shared, stored, until } from "./apk-move-fixture.ts"
import { apk } from "./phone-suite-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { request, type ClientRequest } from "node:http"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { apkLimit, filesLimit, journeyLimit, readJourney, readPolicy } from "../src/android/apk-input.ts"
import { configured, registerAndroid } from "../src/android/registry.ts"
import { launch } from "../src/browser.ts"
import { config, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { latestRecords } from "../src/verify/records.ts"

const canary = "Canary71"
const offline = {
  title: "Add a note", package: notes,
  steps: [{ action: "tap", id: "add" }, { action: "type", text: canary }, { action: "visible", label: "  Saved " }],
}
const web = { ...offline, steps: [...offline.steps, { action: "webVisible", id: "total", path: "/catalog" }] }
const policy = {
  format: "qa.android.staging/v1",
  routes: [{ method: "GET", path: "/catalog" }, { method: "POST", path: "/orders", body: "json", fields: ["label"] }],
  cleanup: { path: "/release", verify: { path: "/state", pointer: "/orders", equals: 0 } },
}
const text = (value: unknown) => JSON.stringify(value, null, 2)
const staging = { environment: "demo", policy: text(policy) }
const input = { name: "notes", trusted: true, journey: text(offline) }
const old = bytes("1.0")
function sites(more: object = {}) {
  saveConfig(configSchema.parse({ environments: {
    demo: { url: "https://demo.example", agentCommitPaths: ["/orders", "/release"], ...more },
    local: { sources: { disk: { kind: "file", title: "Disk", file: "/nonexistent/data.json", format: "json" } } },
  } }))
}
beforeEach(() => {
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  clear()
  sites()
})

type Sent = { step?: string; count?: string; type?: string; size?: number; hold?: (req: ClientRequest, all: Buffer) => void }
async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!
  const post = (meta: unknown, body = old, { step = "review-files", count, type = "application/octet-stream", size, hold }: Sent = {}) =>
    new Promise<{ status: number; body: any; text: string }>((resolve, reject) => {
      const details = Buffer.from(typeof meta === "string" ? meta : JSON.stringify(meta))
      const all = Buffer.concat([details, Buffer.from(body)])
      const req = request(ui.url + "/api/android/import/" + step, {
        method: "POST", agent: false,
        headers: {
          Origin: ui.url, "X-QA-Key": key, "Content-Type": type,
          "Content-Length": String(details.length + (size ?? Buffer.byteLength(body))), "X-QA-APK": count ?? String(details.length),
        },
      }, (res) => {
        let text = ""
        res.setEncoding("utf8").on("data", (s) => (text += s)).on("end", () => {
          req.destroy()
          resolve({ status: res.statusCode!, body: JSON.parse(text), text })
        })
      })
      req.on("error", reject)
      if (hold) hold(req, all)
      else req.end(all)
    })
  return { url: ui.url, post }
}

test("a journey file and its staging file are reviewed, then saved as the CLI would", ready, async (t) => {
  const { post } = await start(t)
  const settings = JSON.stringify(config())
  for (const [name, meta, connect] of [
    ["plain", input, undefined], ["staged", { ...input, journey: text(web), staging }, { environment: "demo", staging: policy }],
  ] as const) {
    const before = stored()
    const review = await post({ ...meta, name })
    assert.equal(review.status, 200, review.text)
    assert.deepEqual([review.body.name, review.body.version, review.body.size], [name, "1.0", old.length])
    assert.equal(review.body.journey.steps[2].label, "Saved")
    assert.equal(review.body.staging?.requiresCommit, connect && true)
    assert.deepEqual(stored(), before)
    const saved = await post({ ...meta, name, expect: review.body.expect }, old, { step: "save-files" })
    assert.equal(saved.status, 200, saved.text)
    assert.doesNotMatch(review.text + saved.text, new RegExp(privatePaths + "|upload-"))
    await registerAndroid("cli-" + name, apk("1.0"), JSON.parse(meta.journey), false, connect)
    assert.deepEqual({ ...configured("cli-" + name), name }, configured(name))
    const again = await post({ ...meta, name, expect: review.body.expect }, old, { step: "save-files" })
    assert.match(again.body.error, /name is taken/)
  }
  assert.equal(JSON.stringify(config()), settings)
  assert.deepEqual([latestRecords(), scratch()], [[], []])
  assert.equal(stored().filter(([file]) => file!.startsWith("upload")).length, 0)
})

test("a save needs the reviewed name, APK, journey, policy and permissions", ready, async (t) => {
  const { post } = await start(t)
  const meta = { ...input, journey: text(web), staging }
  const { expect } = (await post(meta)).body
  const refused = async (reason: RegExp, change: object = {}, body = old) => {
    const { status, body: answer } = await post({ ...meta, expect, ...change }, body, { step: "save-files" })
    assert.equal(status, 400)
    assert.match(answer.error, reason)
    assert.deepEqual([stored(), scratch()], [[], []])
  }
  const stale = /changed after the review/
  await refused(stale, { name: "other" })
  await refused(stale, {}, old + "x")
  await refused(stale, {}, bytes("2.0"))
  await refused(stale, { journey: text({ ...web, title: "Other" }) })
  await refused(stale, { staging: { ...staging, policy: text({ ...policy, routes: [{ ...policy.routes[0], limit: 2 }, policy.routes[1]] }) } })
  await refused(stale, { journey: input.journey, staging: undefined })
  await refused(/expect/, { expect: undefined })
  sites({ readPaths: ["/search"] })
  await refused(stale)
  sites({ agentCommitPaths: ["/release"] })
  await refused(/outside the environment/)
  sites()

  // The permissions can also change while the APK is being inspected.
  const slow = old + "briefly\n"
  const review = await post(meta, slow)
  const save = post({ ...meta, expect: review.body.expect }, slow, { step: "save-files" })
  await until(() => scratch().length)
  sites({ readPaths: ["/search"] })
  assert.match((await save).body.error, /permissions changed/)
  assert.deepEqual([stored(), scratch()], [[], []])
  sites()
  // Only the layout of a file differs, so the reviewed journey is the same.
  assert.equal((await post({ ...meta, journey: JSON.stringify(web), expect }, old, { step: "save-files" })).status, 200)
})

test("malformed files and requests are refused without repeating them", ready, async (t) => {
  const { post } = await start(t)
  const steps = (...list: object[]) => ({ ...input, journey: text({ ...offline, steps: list }) })
  const staged = (value: unknown) => ({ ...input, staging: { environment: "demo", policy: typeof value === "string" ? value : text(value) } })
  const last = { action: "visible", label: "Saved" }
  for (const [meta, reason] of [
    ["{" + canary, /details could not be read/], ['{"name":"a","name":"' + canary + '"}', /details could not be read/],
    [{ ...input, journey: '{"title":' + canary }, /Journey file\. .*not valid JSON/],
    [{ ...input, journey: '{"title":"a","title":"' + canary + '"}' }, /Journey file\. A JSON field is repeated/],
    [{ ...input, journey: '"' + canary + '"' }, /Journey file\. Use a JSON object/],
    [{ ...input, journey: text({ ...offline, [canary]: 1 }) }, /Journey file\. Remove any field/],
    [{ ...input, journey: text({ ...offline, package: canary }) }, /application ID as the package/],
    [{ ...input, journey: " ".repeat(journeyLimit) + input.journey }, /at most 64 KiB/],
    [steps({ action: "type", text: canary + "!" }, last), /Step 1 · Enter 1 to 64/],
    [steps({ action: "tap", id: "add", [canary]: true }, last), /Step 1 · Remove any field/],
    [steps({ action: canary }, last), /Step 1 · Check “action”/],
    [steps(last, { action: "webVisible", id: "a", path: "/" + canary + "/../b" }), /Step 2 · Use one literal path/],
    [steps({ action: "tap", label: canary }), /Finish with a visible check/], [steps(), /Use 1 to 24 steps/],
    [{ ...input, journey: text({ ...offline, package: "org.qa." + canary }) }, /This APK is org\.qa\.notes\. The journey file is for a different package/],
    [{ ...input, journey: text(web) }, /Step 4 · A WebView step needs an Android staging policy/],
    [{ ...staged({ ...policy, routes: [policy.routes[1]] }), journey: text(web) }, /Step 4 · List this WebView origin/],
    [staged("{"), /Staging file\. .*not valid JSON/], [staged({ ...policy, format: canary }), /Staging file\. Check “format”/],
    [staged({ ...policy, routes: [{ method: "GET", path: "/a", [canary]: 1 }] }), /Staging file\. Route 1 · Remove any field/],
    [staged({ ...policy, cleanup: undefined }), /needs a cleanup request/],
    [{ ...input, staging: { ...staging, environment: "missing" } }, /Choose a configured website/],
    [{ ...input, staging: { ...staging, environment: "local" } }, /Choose a configured website/],
    [{ ...input, trusted: false }, /trusted/], [{ ...input, replace: true }, /replace/], [{ ...input, name: "../x" }, /short lowercase name/],
  ] as const) {
    const refused = await post(meta)
    assert.equal(refused.status, 400, refused.text)
    assert.match(refused.body.error, reason)
    assert.doesNotMatch(refused.text, new RegExp(canary + "|" + privatePaths))
    assert.deepEqual([stored(), scratch()], [[], []])
  }
  // The count, not the content, decides where the APK starts.
  const size = JSON.stringify(input).length
  for (const count of ["", "0", "-1", "1e2", "0" + size, size + ".0", String(size - 1), String(size + 1), String(filesLimit + 1), encodeURIComponent(JSON.stringify(input))])
    assert.match((await post(input, old, { count })).body.error, /details could not be read/, count)
  assert.match((await post(input, "")).body.error, /at most 160 MiB/)
  assert.match((await post(input, old, { count: String(size + old.length) })).body.error, /at most 160 MiB/)
  assert.equal((await post(input, old, { type: "application/json" })).status, 403)
  const { body } = await post(input, old + "x".repeat(apkLimit - old.length))
  assert.equal(body.size, apkLimit, body.error)
  // The server must reject the declared length before waiting for a large
  // upload. Sending it anyway can reset the connection before we read why.
  const tooLarge = await post(input, old, { size: apkLimit + 1, hold: (req) => req.flushHeaders() })
  assert.match(tooLarge.body.error, /at most 160 MiB/)
  assert.deepEqual([stored(), scratch()], [[], []])
})

test("an upload that stops in either part leaves nothing and frees the next turn", ready, async (t) => {
  const { post } = await start(t)
  const details = JSON.stringify(input).length
  for (const sent of [20, details, details + 20]) {
    let held!: ClientRequest
    const stopped = post(input, old, { hold: (req, all) => { held = req; req.write(all.subarray(0, sent)) } }).then(() => "answered", () => "stopped")
    // Another upload is refused once this one has its turn.
    await new Promise((r) => setTimeout(r, 100))
    await until(async () => /Another APK/.test((await post(input)).text))
    if (sent >= details) await until(() => stored().some(([file]) => file!.startsWith("upload-")))
    else assert.deepEqual(stored(), [])
    held.destroy()
    assert.equal(await stopped, "stopped")
    await until(async () => (await post(input)).status === 200)
    assert.deepEqual([stored(), scratch()], [[], []])
  }
  process.env.QA_WORKBENCH_APK_IMPORT = "0"
  const off = await start(t)
  for (const step of ["review-files", "save-files"]) assert.equal((await off.post(input, old, { step })).status, 403)
})

test("the example files are readable", async () => {
  const { readFileSync } = await import("node:fs")
  const example = (name: string) => readFileSync(new URL("../examples/android/hybrid/" + name, import.meta.url), "utf8")
  assert.equal(readJourney(example("journey.json")).problem, undefined)
  assert.equal(readPolicy(example("policy.json")).problem, undefined)
})

test("journey and staging files are chosen, reviewed and saved in the browser without running", { ...ready, timeout: 90_000 }, async (t) => {
  const { url } = await start(t)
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
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "files-" + name + "-" + width + ".png"), fullPage: true })
    }
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const review = page.locator(".apk-review")
  const field = (label: string | RegExp) => page.getByLabel(label, { exact: typeof label === "string" })
  const choose = (label: string | RegExp, name: string, body: string) =>
    field(label).setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(body) })
  await page.goto(url + "/#runs/android")
  const first = field("First test")
  assert.equal(await first.inputValue(), "opening")
  await field("Exact label").waitFor()
  await look("default")
  await first.selectOption("Use a journey file")
  assert.equal(await field("Exact label").count(), 0)

  await choose("APK file", "Notes.apk", old)
  await page.getByRole("checkbox", { name: /I trust this build/ }).check()
  await button("Review app").click()
  await page.getByText("Choose a journey file.").waitFor()
  await choose("Journey file", "journey.json", text({ ...web, steps: [{ action: "type", text: canary + "!" }] }))
  await choose(/^Staging file/, "policy.json", text(policy))
  await field("Environment").getByText("demo").waitFor({ state: "attached" })
  // A site without a web address cannot be a staging environment.
  assert.deepEqual(await field("Environment").locator("option").allTextContents(), ["Choose an environment", "demo"])
  await button("Review app").click()
  await page.getByText(/Step 1 · Enter 1 to 64/).waitFor()
  await page.getByText("Choose the environment this staging file is for.").waitFor()
  assert(!(await page.locator("body").innerText()).includes(canary))
  await look("errors")
  assert.deepEqual(sent, [])

  // Without the staging file, WebView steps have nothing to open.
  await choose("Journey file", "journey.json", text(web))
  await button("Remove staging file").click()
  assert.equal(await field("Environment").count(), 0)
  await button("Review app").click()
  await page.getByText(/This journey has WebView steps/).waitFor()
  await choose(/^Staging file/, "policy.json", "\ufeff" + text(policy))
  await field("Environment").selectOption("demo")
  await button("Review app").click()
  await page.getByRole("heading", { name: "Review this app" }).waitFor()
  await review.getByText("Type “" + canary + "”").waitFor()
  const access = review.getByRole("group", { name: "Staging access on demo" })
  await access.getByText("Needs approval for each run").waitFor()
  await access.getByText("https://demo.example").waitFor()
  assert.deepEqual(stored(), [])
  await look("review")

  // Permissions that changed since the review need another one.
  sites({ readPaths: ["/search"] })
  await button("Save app").click()
  await page.getByRole("alert").getByText(/changed after the review/).waitFor()
  assert.deepEqual(stored(), [])
  await button("Review app").click()
  await button("Save app").click()
  await page.waitForURL(/#runs\/android\/notes$/)
  await page.getByRole("heading", { name: "Journey · notes" }).waitFor()
  assert.equal(configured("notes").staging?.environment, "demo")

  // An early refusal of a large file still reaches the page. Offline works too.
  await page.goto(url + "/#runs/deployment")
  await page.getByText("Add an Android app", { exact: true }).click()
  await first.selectOption("Use a journey file")
  const large = join(temp, "notes.apk")
  writeFileSync(large, old + "x".repeat(80 * 1024 ** 2))
  await field("APK file").setInputFiles(large)
  await choose("Journey file", "journey.json", text(offline))
  await page.getByRole("checkbox", { name: /I trust this build/ }).check()
  await button("Review app").click()
  await page.getByText("That Android journey name is taken. Choose another name.").waitFor()
  await field("Short name").fill("plain")
  await button("Review app").click()
  await review.getByText("Offline", { exact: true }).waitFor()
  await look("offline")
  await button("Save app").click()
  await page.waitForURL(/#runs\/android\/plain$/)
  assert.equal(configured("plain").staging, undefined)
  assert.deepEqual([latestRecords(), scratch()], [[], []])
  assert(sent.every((path) => /^\/api\/(android\/import\/(review|save)-files|verify\/plan)$/.test(path)), sent.join())
  assert.deepEqual(errors, [])
})
