import { addJourney, apk, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { clear, register } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { ChildProcess } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import axe from "axe-core"
import type { Route } from "playwright-core"
import { bindGuest } from "../src/android/backend.ts"
import { androidList, build, configFile, configured, describe, type Definition } from "../src/android/registry.ts"
import { bindStaging } from "../src/android/staging.ts"
import { launch } from "../src/browser.ts"
import { saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { latestRecords } from "../src/verify/records.ts"
import { hash } from "../src/work/projects.ts"

// Only the SDK and the phone are simulated. The server, the registry and each
// detached verification worker are real.
simulatedPhoneSuite()
const worker = join(import.meta.dirname, "../src/verify/worker.ts")
const bytes = (version = "1.0", breaks = "") => readFileSync(apk(version, breaks))
const input = { name: "timer", by: "label", value: "Start timer", trusted: true }
const steps = {
  title: "Add a note", package: "org.qa.notes",
  steps: [{ action: "visible", label: "Open" }, { action: "visible", label: "Saved" }],
}
const files = { name: "notes", trusted: true, journey: JSON.stringify(steps) }
const policy = { format: "qa.android.staging/v1", routes: [{ method: "GET", path: "/catalog" }] }
const staging = { environment: "demo", policy: JSON.stringify(policy) }
const reports = () => latestRecords(20).map((r) => r.id)
const names = () => androidList().journeys.map((j) => j.name)

beforeEach(() => {
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  clear()
  saveConfig(configSchema.parse({ environments: { demo: {
    url: "https://demo.example",
    sources: { api: { kind: "http", title: "Message", path: "/message", format: "json" } },
  } } }))
})

async function start(t: TestContext, starting?: (args: string[]) => void) {
  if (starting) {
    // Act just before a tool or a worker starts, as another editor could.
    const child = ChildProcess.prototype as unknown as { spawn(options: { args: string[] }): unknown }
    const { spawn } = child
    t.mock.method(child, "spawn", function (this: typeof child, options: { args: string[] }) {
      starting(options.args)
      return spawn.call(this, options)
    })
  }
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!
  async function post(step: string, value: unknown, file = bytes(), signal?: AbortSignal) {
    const details = Buffer.from(JSON.stringify(value))
    const inBody = step.endsWith("-files")
    const res = await fetch(ui.url + "/api/android/import/" + step, {
      method: "POST", signal, body: Buffer.concat(inBody ? [details, file] : [file]),
      headers: {
        Origin: ui.url, "X-QA-Key": key, "Content-Type": "application/octet-stream",
        "X-QA-APK": inBody ? String(details.length) : encodeURIComponent(details.toString()),
      },
    })
    return { status: res.status, data: await res.json() as any }
  }
  return { url: ui.url, post }
}

test("only a save that asks for it starts one ordinary report, which can pass or fail", { timeout: 90_000 }, async (t) => {
  const { post } = await start(t)
  const before = reports()
  // Callers that do not name the action get the earlier answer and no run.
  const { data: plain } = await post("review", input)
  assert.deepEqual((await post("save", { ...input, expect: plain.expect })).data, plain)
  const { data: plainFiles } = await post("review-files", files)
  assert.deepEqual((await post("save-files", { ...files, expect: plainFiles.expect })).data, plainFiles)
  assert.deepEqual(names(), ["notes", "timer"])
  assert.deepEqual(reports(), before)

  const started: string[] = []
  for (const [step, meta, breaks, verdict] of [
    ["", { ...input, name: "opening" }, "", "pass"], ["-files", { ...files, name: "journey" }, "", "pass"],
    ["", { ...input, name: "broken" }, "Start timer", "fail"],
  ] as const) {
    const file = bytes("1.0", breaks)
    const { data: review } = await post("review" + step, meta, file)
    const { status, data } = await post("save" + step, { ...meta, expect: review.expect, run: true }, file)
    assert.equal(status, 200, data.error)
    const { replay, ...saved } = data
    assert.deepEqual(saved, review)
    assert.deepEqual(Object.keys(replay), ["id"], replay.error)
    started.unshift(replay.id)
    const { result } = (await open(replay.id, true)).verified!
    const plan = describe(configured(meta.name))
    assert.equal(result.verdict, verdict)
    assert.deepEqual(result.items.map((i) => [i.id, i.android?.sha256, i.android?.identity]), [[meta.name, plan.sha256, plan.identity]])
  }
  assert.deepEqual(reports(), [...started, ...before])
})

test("a changed, taken, staging or malformed request saves and starts nothing", { timeout: 60_000 }, async (t) => {
  const { post } = await start(t)
  const before = reports()
  const { data: opening } = await post("review", input)
  const { data: journey } = await post("review-files", files)
  const refused = async (step: string, value: object, reason: RegExp, file = bytes()) => {
    const { status, data } = await post(step, value, file)
    assert.equal(status, 400, JSON.stringify(value))
    assert.match(data.error, reason)
    assert.deepEqual([names(), reports()], [[], before])
  }
  const go = { ...input, expect: opening.expect, run: true }
  const goFiles = { ...files, expect: journey.expect, run: true }
  const stale = /changed after the review/
  await refused("save", go, stale, bytes("2.0"))
  await refused("save", { ...go, value: "Other" }, stale)
  await refused("save", { ...go, name: "other" }, stale)
  await refused("save", { ...go, expect: "0".repeat(64) }, stale)
  await refused("save-files", { ...goFiles, journey: JSON.stringify({ ...steps, title: "Other" }) }, stale)
  // A review never runs, and a run never carries another permission.
  await refused("review", { ...input, run: true }, /run/)
  await refused("review-files", { ...files, run: true }, /run/)
  for (const run of [false, "true", {}]) await refused("save", { ...go, run }, /run/)
  for (const extra of [{ allowCommit: true }, { model: "remote" }, { guest: {} }]) {
    await refused("save", { ...go, ...extra }, new RegExp(Object.keys(extra)[0]!))
    await refused("save-files", { ...goFiles, ...extra }, new RegExp(Object.keys(extra)[0]!))
  }
  // The uploaded steps cannot ask for a run of themselves.
  await refused("review-files", { ...files, journey: JSON.stringify({ ...steps, run: true }) }, /Remove any field/)
  await refused("save-files", { ...goFiles, run: undefined, journey: JSON.stringify({ ...steps, run: true }) }, /Remove any field/)

  const staged = { ...files, staging }
  const { data: review } = await post("review-files", staged)
  await refused("save-files", { ...staged, expect: review.expect, run: true }, /Only an offline journey can run/)
  assert.equal((await post("save-files", { ...staged, expect: review.expect })).status, 200)
  assert.equal(configured("notes").staging?.environment, "demo")

  // A name registered since the review keeps its own build and steps.
  await addJourney("timer", apk("3.0"))
  const kept = configured("timer")
  const taken = await post("save", go)
  assert.match(taken.data.error, /name is taken/)
  assert.deepEqual(configured("timer"), kept)
  assert.deepEqual(reports(), before)
})

test("an app that is replaced, connected or removed after its save never starts", { timeout: 120_000 }, async (t) => {
  let race: { name: string; worker: boolean; change: (app: Definition) => Definition | undefined } | undefined
  const { post } = await start(t, (args) => {
    if (!race || !existsSync(configFile(race.name)) || !(race.worker ? args[1] === worker : args.includes("-accel-check"))) return
    const next = race.change(configured(race.name))
    const { name } = race
    race = undefined
    if (!next) return rmSync(configFile(name))
    writeFileSync(build(next), "x".repeat(next.info.size))
    write(configFile(name), next)
  })
  const before = reports()
  const other = "another build"
  const changes: Record<string, (app: Definition) => Definition | undefined> = {
    build: (app) => ({ ...app, info: { ...app.info, sha256: hash(other), size: other.length } }),
    steps: (app) => ({ ...app, journey: { ...app.journey, steps: [{ action: "visible", label: "Other" }] } }),
    guest: (app) => ({ ...app, guest: bindGuest({ environment: "demo", source: "api" }) }),
    staging: (app) => ({ ...app, staging: bindStaging({ environment: "demo", staging: policy }) }),
    removed: () => undefined,
  }
  for (const [kind, change] of Object.entries(changes)) for (const late of [false, true]) {
    if (kind === "removed" && late) continue
    const name = kind + (late ? "-late" : "-early")
    const { data: review } = await post("review", { ...input, name })
    race = { name, worker: late, change }
    const { status, data } = await post("save", { ...input, name, expect: review.expect, run: true })
    assert.equal(race, undefined, name + " was not changed.")
    assert.equal(status, 200, name)
    assert.deepEqual(Object.keys(data.replay), ["error"], name)
    assert.match(data.replay.error, late ? /reviewed verification changed/
      : kind === "removed" ? /Register an Android journey/ : /saved journey changed before its replay/, name)
    // Whatever is registered now stays for a separate review.
    assert.equal(names().includes(name), kind !== "removed", name)
  }
  assert.deepEqual(reports(), before)
})

test("a client that leaves keeps its saved app but no running phone", { timeout: 90_000 }, async (t) => {
  let leave: { late: boolean; name: string; ctrl: AbortController } | undefined
  const { post } = await start(t, (args) => {
    if (!leave || !existsSync(configFile(leave.name)) || !(leave.late ? args[1] === worker : args.includes("-accel-check"))) return
    leave.ctrl.abort()
    leave = undefined
  })
  const before = reports()
  for (const late of [false, true]) {
    // This simulated phone waits on its step until it is stopped.
    const meta = { ...input, name: late ? "late" : "early", value: "Hold" }
    const { data: review } = await post("review", meta)
    const ctrl = new AbortController()
    leave = { late, name: meta.name, ctrl }
    await assert.rejects(post("save", { ...meta, expect: review.expect, run: true }, bytes(), ctrl.signal), /abort/i)
    // The next upload gets its turn once this one has finished.
    for (let tries = 0; ; tries++) {
      const { status, data } = await post("review", input)
      if (status === 200) break
      assert.match(data.error, /Another APK/)
      assert(tries < 400, "The abandoned save never finished.")
      await delay(50)
    }
    assert(names().includes(meta.name))
    const started = reports().slice(0, reports().length - before.length)
    assert.equal(started.length, late ? 1 : 0)
    if (late) assert.equal((await open(started[0]!, true)).verified!.result.verdict, "cancelled")
  }
})

test("the review offers to run an offline app and says so when no run is confirmed", { timeout: 120_000 }, async (t) => {
  const { url } = await start(t)
  const before = reports()
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  const posts: string[] = []
  const saves: any[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (r.method() === "POST") posts.push(new URL(r.url()).pathname) })
  // Playwright leaves files out of a request body, so the page reads it first.
  await page.exposeFunction("sent", (details: string) => { saves.push(JSON.parse(details)) })
  await page.addInitScript(() => {
    const real = window.fetch
    window.fetch = async (url, init) => {
      if (/android\/import\/save/.test(String(url))) {
        const count = new Headers(init!.headers).get("X-QA-APK")!
        await (window as any).sent(/^\d+$/.test(count) ? await (init!.body as Blob).slice(0, Number(count)).text() : decodeURIComponent(count))
      }
      return real(url, init)
    }
  })
  let answer: (route: Route) => unknown
  await page.route("**/api/android/import/save", (route) => answer(route))
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 850 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "import-run-" + name + "-" + width + ".png"), fullPage: true })
    }
    await page.setViewportSize({ width: 1280, height: 850 })
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const heading = (name: string) => page.getByRole("heading", { name, exact: true })
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim())
  const main = async () => (await page.locator(".apk-import .btn.primary:visible").allInnerTexts()).map((s) => s.trim())
  const form = page.getByRole("form", { name: "Add an app from an APK" })
  const field = (label: string | RegExp) => form.getByLabel(label, { exact: typeof label === "string" })
  const choose = (label: string | RegExp, name: string, buffer: Buffer) =>
    field(label).setInputFiles({ name, mimeType: "application/octet-stream", buffer })
  async function review(name: string, attach?: () => Promise<unknown>) {
    await page.goto("about:blank")
    await page.goto(url + "/#runs/android")
    // The form is open for a first app and folded below a list.
    const summary = page.getByText("Add an Android app", { exact: true })
    await form.or(summary).first().waitFor()
    if (!await form.isVisible()) await summary.click()
    await choose("APK file", "Notes.apk", bytes())
    if (attach) {
      await field("First test").selectOption("Use a journey file")
      await choose("Journey file", "journey.json", Buffer.from(files.journey))
      await attach()
    } else await field("Exact label").fill("Start timer")
    await field("Short name").fill(name)
    await field(/I trust this build/).check()
    await button("Review app").click()
    await heading("Review this app").waitFor()
  }

  await review("first")
  assert.deepEqual([names(), reports(), saves], [[], before, []])
  assert.deepEqual(await main(), ["Save and run"])
  assert(await button("Save app").isVisible())
  await look("review")

  // The first app is registered while its answer is pending. Coming back to
  // the tab must not replace this form and lose the reason.
  let release = () => {}
  answer = async (route) => {
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: { name: "first", replay: { error: "The emulator is not ready." } } })
  }
  await button("Save and run").click()
  await page.getByRole("status").getByText(/starting its check/).waitFor()
  while (!saves.length) await page.waitForTimeout(20)
  register("first")
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.waitForTimeout(250)
  release()
  await heading("App saved, not verified").waitFor()
  assert.equal(await focused(), "App saved, not verified")
  await page.getByText("No run was confirmed. The emulator is not ready.").waitFor()
  assert.equal(saves[0].run, true)
  await look("not-started")
  await page.getByRole("link", { name: "Review saved check" }).click()
  await heading("Journey · first").waitFor()

  // A server that ignores the action has not confirmed a run either.
  await review("ignored")
  answer = (route) => route.fulfill({ json: { name: "ignored" } })
  await button("Save and run").click()
  await heading("App saved, not verified").waitFor()

  await review("lost")
  answer = (route) => route.abort()
  await button("Save and run").click()
  await heading("Result unknown").waitFor()
  assert.deepEqual(await main(), ["Open Results"])
  await look("unknown")

  await review("stopped")
  answer = () => {}
  await button("Save and run").click()
  await button("Cancel").click()
  await page.getByRole("status").getByText(/any started run is in Results/).waitFor()
  assert.equal(await focused(), "Save and run")
  answer = (route) => route.fulfill({ status: 400, json: { error: "The APK or its details changed after the review." } })
  await button("Save and run").click()
  await page.getByRole("alert").getByText(/changed after the review/).waitFor()
  assert.equal(await focused(), "Review app")

  // Staging access keeps its separate approval, so only saving is offered.
  await page.unroute("**/api/android/import/save")
  await review("staged", async () => {
    await choose(/^Staging file/, "policy.json", Buffer.from(staging.policy))
    await field("Environment").selectOption("demo")
  })
  assert.deepEqual(await main(), ["Save app"])
  assert.equal(await button("Save and run").count(), 0)

  await review("kept", async () => {})
  assert.deepEqual(await main(), ["Save and run"])
  await button("Save app").click()
  await heading("Journey · kept").waitFor()
  assert(!("run" in saves.at(-1)))
  assert.deepEqual(reports(), before)

  await review("timer")
  await button("Save and run").click()
  await page.waitForURL(/#runs\/report\/[0-9a-f-]+$/, { timeout: 30_000 })
  const id = page.url().split("/").at(-1)!
  const { progress, verified } = await open(id, true)
  await page.getByRole("heading", { name: progress.title, level: 1 }).waitFor()
  assert.equal(verified!.result.verdict, "pass")
  assert.deepEqual(reports(), [id, ...before])
  assert.deepEqual(names(), ["first", "kept", "timer"])
  assert(!posts.includes("/api/verify/start"), posts.join())
  assert.deepEqual(errors, [])
})
