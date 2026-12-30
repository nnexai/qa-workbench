import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { fork, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { chromium } from "playwright-core"

const runId = "11111111-1111-4111-8111-111111111111"

// The workspace is fixed when the modules load, so each test runs Workbench in
// processes of its own. This also gives every record a real owner: one that
// failed to clean up, one that crashed, or one that is still working.
type Job = "report" | "crash" | "hang"
async function host(mode: string, origin: string) {
  const say = (value: unknown) => new Promise<void>((resolve) => process.send!(value, () => resolve()))
  const { init, saveConfig, write } = await import("../src/local.ts")
  const { configSchema } = await import("../src/model.ts")
  init()
  if (mode === "serve") {
    const { serve } = await import("../src/server.ts")
    return say((await serve(0)).url)
  }
  saveConfig(configSchema.parse({ environments: { demo: { url: origin, agentCommitPaths: ["/orders", "/release"] } } }))
  const { bindStaging } = await import("../src/android/staging.ts")
  const { stagedJourney } = await import("../src/android/staging-run.ts")
  const { androidList, build, configFile } = await import("../src/android/registry.ts")
  const { stepTitle } = await import("../src/android/spec.ts")
  const { hash } = await import("../src/work/projects.ts")
  const state = { path: "/state", pointer: "/orders" }
  const staging = bindStaging({ environment: "demo", staging: {
    format: "qa.android.staging/v1",
    routes: [{ method: "POST", path: "/orders", body: "json", fields: ["label"] }],
    cleanup: { path: "/release", verify: { ...state, equals: 0 } },
  } })
  const bytes = "build one", id = "com.example.orders"
  const app = {
    name: "orders", staging,
    info: { package: id, version: "1.0", activity: id + ".Main", sha256: hash(bytes), size: bytes.length },
    journey: { title: "Place an order", package: id, steps: [{ action: "visible" as const, label: "Done" }] },
  }
  mkdirSync(join(build(app), ".."), { recursive: true })
  writeFileSync(build(app), bytes)
  write(configFile("orders"), app)
  const result = await stagedJourney(staging, true, async ({ directory }) => {
    // What the phone would send through its private gateway.
    await new Promise<void>((resolve, reject) => {
      const call = request({
        socketPath: join(directory, "0"), method: "POST", path: "/orders", agent: false,
        headers: { Host: "127.0.0.1:18766", "Content-Type": "application/json", "Content-Length": 13 },
      }, (res) => res.resume().on("end", resolve))
      call.on("error", reject)
      call.end('{"label":"x"}')
    })
    if (mode !== "report") {
      await say("started")
      if (mode === "crash") process.kill(process.pid, "SIGKILL")
      await new Promise(() => setInterval(() => {}, 1000))
    }
    return { observations: [{ index: 0, title: stepTitle(app.journey.steps[0]!), status: "pass", reason: "Observed control." }] }
  }, () => {})
  const { phoneDir, phoneResult } = await import("../src/android/evidence.ts")
  const { previewVerification } = await import("../src/verify/plan.ts")
  const { capture } = await import("../src/verify/repeat.ts")
  const { finishRecord, startRecord } = await import("../src/verify/records.ts")
  const { proofFolder, totals } = await import("../src/verify/result.ts")
  const input = { format: "qa.verify/v1", android: "orders" }
  const { stamp } = await previewVerification(input)
  const report = randomUUID(), started = new Date().toISOString()
  mkdirSync(phoneDir(report), { recursive: true })
  const { target } = phoneResult(report, androidList().journeys[0]!, result, proofFolder(0))
  const base = { id: report, started, title: target.title, stamp }
  startRecord({ ...base, targets: [{ kind: "android", id: "orders", title: target.title, phase: "measured" }] },
    capture(report, input, await previewVerification(input)))
  finishRecord(report, { format: "qa.verification/v1", ...base, ended: new Date().toISOString(), ...totals([target]), items: [target] })
  await say({ report, run: result.staging!.run, cleanup: result.staging!.cleanup })
  process.exit(0)
}

type Call = { method: string; path: string; run: unknown; bytes: number }
async function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "qa-cleanup-"))
  const children: ChildProcess[] = []
  // Orders belong to a run. A release only affects the run it names.
  const backend = { broken: false, calls: [] as Call[], orders: new Map<unknown, number>(), hold: undefined as Promise<void> | undefined }
  const server = createServer(async (req, res) => {
    let bytes = 0
    for await (const chunk of req) bytes += chunk.length
    const run = req.headers["x-qa-run-id"]
    backend.calls.push({ method: req.method!, path: req.url!, run, bytes })
    if (req.url === "/orders") backend.orders.set(run, 1)
    if (req.url === "/release") {
      await backend.hold
      if (!backend.broken) backend.orders.delete(run)
    }
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ orders: backend.orders.get(run) ?? 0, private: "synthetic-backend-value" }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await once(child, "exit")
    }
    server.close()
    server.closeAllConnections()
    rmSync(home, { recursive: true, force: true })
  })
  function spawn(mode: string) {
    const { NODE_TEST_CONTEXT, ...env } = process.env
    const child = fork(import.meta.filename, [mode, origin], {
      env: { ...env, QA_CLEANUP_HOST: "1", QA_WORKBENCH_HOME: home, PI_CODING_AGENT_DIR: join(home, "pi") },
    })
    children.push(child)
    const answer = Promise.race([
      once(child, "message").then(([value]) => value),
      once(child, "exit").then(() => { throw new Error(mode + " ended without an answer.") }),
    ])
    return { child, answer }
  }
  const folder = join(home, "data", "android", "cleanup")
  const records = () => existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)) : []
  /** Leaves test data behind in one of the ways a real run can. */
  async function leave(mode: Job) {
    const before = records()
    backend.broken = true
    const { child, answer } = spawn(mode)
    const value = await answer
    if (mode === "crash" && child.signalCode === null) await once(child, "exit")
    backend.broken = false
    backend.calls.length = 0
    const run = records().find((id) => !before.includes(id))!
    assert.equal(backend.orders.get(run), 1)
    return { child, run, report: value.report as string, cleanup: value.cleanup }
  }
  const base: string = await spawn("serve").answer
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(base)).text())![1]!
  const get = async (path = "", headers: Record<string, string> = { "X-QA-Key": key }) => {
    const res = await fetch(base + "/api/android/cleanup" + path, { headers })
    return { status: res.status, data: await res.json() as any }
  }
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + "/api/android/cleanup", {
      method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "X-QA-Key": key, Origin: base, "Content-Type": "application/json", ...headers },
    })
    return { status: res.status, data: await res.json() as any }
  }
  const settings = join(home, "config", "workspace.json")
  return { home, folder, records, settings, backend, origin, base, get, post, leave }
}
type World = Awaited<ReturnType<typeof setup>>
const released = (run: string): Call[] =>
  [{ method: "POST", path: "/release", run, bytes: 0 }, { method: "GET", path: "/state", run, bytes: 0 }]

async function browse(t: TestContext, { base }: World) {
  const { chrome } = await import("../src/browser.ts")
  const browser = await chromium.launch({ executablePath: chrome(), headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      if (process.env.QA_TEST_SHOTS) await page.screenshot({ path: join(process.env.QA_TEST_SHOTS, name + "-" + width + ".png") })
    }
    await page.setViewportSize({ width: 1280, height: 850 })
  }
  const dialog = page.getByRole("dialog", { name: "Review cleanup" })
  return {
    page, look, errors, dialog,
    open: async (path: string) => { await page.goto("about:blank"); await page.goto(base + "/" + path) },
    review: page.getByRole("button", { name: /^Review cleanup for run/ }),
    notice: page.getByRole("region", { name: "Android cleanup" }),
    allow: dialog.getByRole("checkbox", { name: /^Send this cleanup to/ }),
    send: dialog.getByRole("button", { name: /^(Send|Retry) cleanup$/ }),
    focus: () => page.evaluate(() => {
      dispatchEvent(new Event("focus"))
    }),
  }
}

if (process.env.QA_CLEANUP_HOST) await host(process.argv[2]!, process.argv[3]!)
else {
  test("the local API reviews without sending and submits only one recorded cleanup", { timeout: 60000 }, async (t) => {
    const w = await setup(t)
    assert.deepEqual(await w.get(), { status: 200, data: { outstanding: [] } })
    assert.deepEqual((await w.get("/" + runId)).data, { state: "missing" })
    const { run } = await w.leave("crash")
    const other = await w.leave("crash")
    assert.deepEqual((await w.get()).data.outstanding,
      [run, other.run].sort().map((id) => ({ run: id, environment: "demo", busy: false })))
    const { state, plan } = (await w.get("/" + run)).data
    assert.equal(state, "ready")
    const { stamp, ...shown } = plan
    assert.deepEqual(shown, {
      run, environment: "demo", origin: w.origin,
      cleanup: { path: "/release", verify: { path: "/state", pointer: "/orders", equals: 0 } },
    })
    const good = { run, expect: stamp, allowCommit: true }
    // The same guards as other local writes, and other tabs cannot read it.
    assert.equal((await w.get("", {})).status, 403)
    assert.equal((await w.post(good, { "X-QA-Key": "wrong" })).status, 403)
    assert.equal((await w.post(good, { Origin: "https://other.example" })).status, 403)
    assert.equal((await w.post(good, { "Content-Type": "text/plain" })).status, 403)
    // Nothing in the request can choose what is sent, or where.
    for (const extra of [{ path: "/orders" }, { origin: "https://other.example" }, { environment: "demo" }, { policy: {} }, { body: "x" }])
      assert.equal((await w.post({ ...good, ...extra })).status, 400)
    for (const wrong of [
      { run, expect: stamp }, { ...good, allowCommit: false }, { ...good, allowCommit: "true" }, { ...good, run: [run, other.run] },
      { ...good, run: "../" + run }, { ...good, expect: "0".repeat(64) }, { ...good, expect: "" }, { ...good, run: other.run }, { ...good, run: runId }, [good], null,
      "{", JSON.stringify(good).replace("{", `{"run":"${other.run}",`),
    ]) assert.equal((await w.post(wrong)).status, 400, JSON.stringify(wrong))
    for (const path of ["/", "/x", "/..%2f" + run, "/" + run + "/x"]) assert.equal((await w.get(path)).status, 400, path)
    assert.deepEqual(w.backend.calls, [])
    // Two submissions of one review reach the backend once.
    let release = () => {}
    w.backend.hold = new Promise<void>((resolve) => { release = resolve })
    const first = w.post(good)
    while (!w.backend.calls.length) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.match((await w.post(good)).data.error, /still running/)
    assert.deepEqual((await w.get("/" + run)).data, { state: "active" })
    release()
    assert.deepEqual(await first, { status: 200, data: { run, cleanup: "verified", originalReport: "unchanged" } })
    assert.deepEqual(w.backend.calls, released(run))
    assert.deepEqual((await w.get("/" + run)).data, { state: "missing" })
    assert.equal((await w.post(good)).status, 400)
    assert.deepEqual(w.records(), [other.run])
    assert.equal(w.backend.orders.get(other.run), 1)
    assert.equal(w.backend.calls.length, 2)
  })

  test("an unconfirmed report leads to a deliberate cleanup that can fail and be retried", { timeout: 90000 }, async (t) => {
    const w = await setup(t)
    const { run, report, cleanup } = await w.leave("report")
    assert.equal(cleanup, "unconfirmed")
    const original = await (await fetch(w.base + "/api/verify/" + report, { headers: { "Sec-Fetch-Site": "same-origin" } })).text()
    assert.match(original, new RegExp(run))
    const { page, look, open, review, dialog, allow, send, errors } = await browse(t, w)
    await open("#runs/report/" + report)
    const outcome = page.getByRole("region", { name: "Staging result on demo" })
    await outcome.getByText("qa android cleanup " + run + " --plan", { exact: true }).waitFor()
    await look("cleanup-report")
    await review.focus()
    await page.keyboard.press("Enter")
    await allow.waitFor()
    const text = (await dialog.innerText()).replace(/\s+/g, " ")
    for (const part of ["Staging · demo", "Sends POST " + w.origin + "/release", "Then reads GET " + w.origin + "/state",
      "Expects /orders to be 0", "For run " + run, "Send this cleanup to " + w.origin]) assert(text.includes(part), part + " in " + text)
    assert.match(text, /journey is not repeated/)
    const { stamp } = (await w.get("/" + run)).data.plan
    await dialog.getByText("Use a terminal instead").click()
    await dialog.getByText("qa android cleanup " + run + " --expect " + stamp + " --allow-commit", { exact: true }).waitFor()
    await look("cleanup-review")
    // Neither opening, approving nor closing the review sends anything.
    assert(await send.isDisabled())
    await allow.check()
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "detached" })
    assert(await review.evaluate((el) => el === document.activeElement))
    await review.click()
    await allow.waitFor()
    assert(!(await allow.isChecked()) && await send.isDisabled())
    assert.deepEqual(w.backend.calls, [])

    // On a small phone, the failure has to scroll into view by itself.
    await page.setViewportSize({ width: 320, height: 640 })
    const sent: unknown[] = []
    page.on("request", (r) => { if (r.method() === "POST") sent.push(r.postDataJSON()) })
    w.backend.broken = true
    let release = () => {}
    w.backend.hold = new Promise<void>((resolve) => { release = resolve })
    await allow.check()
    await send.click()
    await dialog.getByText(/Sending the cleanup and checking the backend/).waitFor()
    // The answer would be lost, so a review in progress stays open.
    await page.keyboard.press("Escape")
    assert(await dialog.isVisible() && await send.isDisabled() && await allow.isDisabled())
    release()
    const alert = dialog.getByRole("alert")
    await alert.getByText(/could not be confirmed\. The recovery record was kept/).waitFor()
    await dialog.getByRole("button", { name: "Retry cleanup" }).waitFor()
    await allow.and(page.locator(":enabled")).waitFor()
    assert(!(await allow.isChecked()) && await send.isDisabled())
    assert(await alert.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect()
      const footer = el.closest("dialog")!.querySelector(".footer")!.getBoundingClientRect()
      return top >= 0 && bottom <= footer.top + 1
    }), "The failure is not in view.")
    await look("cleanup-failed")
    assert.deepEqual(w.records(), [run])
    assert.deepEqual(w.backend.calls, released(run))
    // A failure is not retried by closing the review or opening it again.
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await review.click()
    await allow.waitFor()
    assert.deepEqual(w.backend.calls, released(run))
    w.backend.broken = false
    await allow.check()
    await send.click()
    const done = outcome.getByText("Cleanup is now confirmed on the backend. The original report stays unchanged.")
    await done.waitFor()
    assert(await done.evaluate((el) => el === document.activeElement))
    assert.equal(await review.count(), 0)
    await outcome.getByText("Unconfirmed", { exact: true }).waitFor()
    await look("cleanup-done")
    assert.deepEqual(sent, Array(2).fill({ run, expect: stamp, allowCommit: true }))
    assert.deepEqual(w.backend.calls, [...released(run), ...released(run)])
    assert.deepEqual(w.records(), [])
    assert.equal(w.backend.orders.size, 0)
    assert.equal(await (await fetch(w.base + "/api/verify/" + report, { headers: { "Sec-Fetch-Site": "same-origin" } })).text(), original)
    // A later visit has no record to go by, and does not call that a success.
    await open("#runs/report/" + report)
    await review.click()
    await dialog.getByText(/does not prove the test data was removed/).waitFor()
    assert.equal(await allow.count() + await send.count(), 0)
    await look("cleanup-missing")
    assert.equal(w.backend.calls.length, 4)
    assert.deepEqual(errors, [])
  })

  test("Apps stays quiet for a live job and offers recovery only once it has ended", { timeout: 90000 }, async (t) => {
    const w = await setup(t)
    const live = await w.leave("hang")
    const { page, look, open, review, notice, dialog, allow, send, focus, errors } = await browse(t, w)
    let listed = page.waitForResponse("**/api/android/cleanup")
    await open("#runs/android")
    await listed
    await page.getByRole("link", { name: /^com\.example\.orders/ }).waitFor()
    assert.equal(await notice.count(), 0)
    assert.deepEqual((await w.get("/" + live.run)).data, { state: "active" })
    assert.match((await w.post({ run: live.run, expect: "0".repeat(64), allowCommit: true })).data.error, /still running/)
    // A crashed job is listed. The live one is only counted.
    const lost = await w.leave("crash")
    await focus()
    await notice.waitFor()
    assert.match(await notice.innerText(), /Test data may remain after an Android run\.[\s\S]*Staging · demo · run/)
    await notice.getByText("1 other job or cleanup is still active and not listed here.").waitFor()
    assert.equal(await review.count(), 1)
    await notice.getByText(lost.run.slice(0, 8), { exact: true }).waitFor()
    await look("cleanup-apps")
    // The recovered row keeps its outcome when the list is read again.
    await review.click()
    await allow.check()
    await send.click()
    const done = notice.getByText(/^Cleanup is now confirmed/)
    await done.waitFor()
    assert(await done.evaluate((el) => el === document.activeElement))
    listed = page.waitForResponse("**/api/android/cleanup")
    await focus()
    await listed
    assert(await done.isVisible())
    assert.deepEqual(w.backend.calls, released(lost.run))
    assert.deepEqual(w.records(), [live.run])
    // The live job is killed, which makes its record recoverable here.
    live.child.kill("SIGKILL")
    await once(live.child, "exit")
    await open("#apps")
    await notice.getByText(live.run.slice(0, 8), { exact: true }).waitFor()
    await page.waitForLoadState("networkidle")
    // Its owner may also return between the list and the review.
    const file = join(w.folder, live.run + ".json")
    const record = readFileSync(file, "utf8")
    writeFileSync(file, JSON.stringify({ ...JSON.parse(record), pid: process.pid }))
    await review.click()
    await dialog.getByText(/still active/).waitFor()
    assert.equal(await allow.count() + await send.count(), 0)
    await look("cleanup-active")
    writeFileSync(file, record)
    await dialog.getByRole("button", { name: "Check again" }).click()
    await allow.waitFor()
    assert.equal(w.backend.calls.length, 2)
    assert.deepEqual(errors, [])
  })

  test("changed settings, damaged records and lost answers never look like a cleanup", { timeout: 90000 }, async (t) => {
    const w = await setup(t)
    const { run } = await w.leave("crash")
    const { page, look, open, review, notice, dialog, allow, send, errors } = await browse(t, w)
    await open("#runs/android")
    await review.click()
    await allow.check()
    // Permissions change after the review. The submission is refused.
    const settings = readFileSync(w.settings, "utf8")
    writeFileSync(w.settings, settings.replace(w.origin, "https://other.example"))
    await send.click()
    await dialog.getByRole("alert").getByText(/permissions changed/).waitFor()
    await dialog.getByText(/cannot be sent with the current settings/).waitFor()
    assert.equal(await allow.count() + await send.count(), 0)
    await look("cleanup-blocked")
    writeFileSync(w.settings, settings)
    await dialog.getByRole("button", { name: "Check again" }).click()
    await allow.waitFor()
    assert.deepEqual(w.backend.calls, [])
    // The backend was reached but the page got no answer.
    await page.route("**/api/android/cleanup", async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      await route.fetch()
      return route.abort()
    })
    await allow.check()
    await send.click()
    await dialog.getByText(/may have been sent, but its result is unknown/).waitFor()
    await dialog.getByText(/no recovery record/).waitFor()
    assert.deepEqual(w.backend.calls, released(run))
    // A damaged record stays visible, untouched and without a way to send it.
    writeFileSync(join(w.folder, runId + ".json"), '{"run":"private-value"')
    await open("#runs/android")
    await notice.getByText("Unreadable record").waitFor()
    await review.click()
    await dialog.getByText(/The recovery record cannot be read/).waitFor()
    assert.equal(await allow.count() + await send.count(), 0)
    await look("cleanup-unreadable")
    assert.doesNotMatch(JSON.stringify([await w.get(), await w.get("/" + runId)]), /private-value/)
    const refused = await w.post({ run: runId, expect: "0".repeat(64), allowCommit: true })
    assert.equal(refused.status, 400)
    assert.doesNotMatch(refused.data.error, /private-value/)
    assert.equal(readFileSync(join(w.folder, runId + ".json"), "utf8"), '{"run":"private-value"')
    assert.equal(w.backend.calls.length, 2)
    assert.deepEqual(errors, [])
  })
}
