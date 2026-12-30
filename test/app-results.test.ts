import { check, clear, register, timekeeper } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { phonesRun } from "./phone-suite-fixture.ts"
import { report } from "./reports-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import axe from "axe-core"
import { androidList, removeAndroid } from "../src/android/registry.ts"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { finishRecord, forget, latestRecords, record, seal, startRecord } from "../src/verify/records.ts"
import type { Target } from "../src/verify/result.ts"
import { activity } from "../src/work/activity.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"

// Without an SDK every real check is blocked before it can start a phone.
process.env.ANDROID_HOME = join(temp, "no-sdk")
delete process.env.ANDROID_SDK_ROOT
const notes = "org.qa.notes"
const cancel = "timekeeper-cancel"
const docs: Target = { kind: "environment", id: "docs", title: "docs", verdict: "inconclusive", rows: [], issues: ["Blocked."] }

beforeEach(() => {
  clear()
  for (const { id } of latestRecords(500)) forget(id)
})
const installed = (name: string) => androidList().journeys.find((j) => j.name === name)!
const passing = (name: string) => ({ name, app: installed(name), marks: installed(name).steps.map(() => "pass" as const) })
const failing = (name: string) => ({ name, app: installed(name), marks: ["fail" as const] })
const remove = (name: string) => removeAndroid(name, (removeAndroid(name) as { revision: string }).revision)
const targets = (id: string) => {
  const found = activity().find((r) => r.id === id)
  assert(found && "targets" in found)
  return found.targets.map((t) => [t.id, t.package, t.status])
}
function begin(name: string, options: { app?: string; identity?: string; title?: string } = {}) {
  const { app, identity, title = "Check " + name } = options
  const p = { id: randomUUID(), title, stamp: hash(randomUUID()), started: new Date().toISOString(),
    targets: [{ kind: "android" as const, id: name, title: name, ...(app && { package: app }), phase: "running" as const }] }
  const selection = identity && seal(p.id, p.stamp, JSON.stringify({ input: { format: "qa.verify/v1", android: name }, bindings: [{ identity }] }))
  startRecord(p, selection)
  return p.id
}
function sql(text: string, ...values: string[]) {
  const store = new DatabaseSync(join(workDir, "verifications.sqlite"))
  store.prepare(text).run(...values)
  store.close()
}

test("each result keeps the package it tested when its journey moves, is removed or its name is reused", () => {
  register("timekeeper")
  register(cancel, { steps: 3 })
  const first = check({ timekeeper: true, [cancel]: 1 }).id
  const both = [["timekeeper", timekeeper, "pass"], [cancel, timekeeper, "fail"]]
  assert.deepEqual(targets(first), both)
  register("timekeeper", { bytes: "build two", version: "0.2.0" })
  const second = check({ timekeeper: true }).id
  assert.deepEqual(targets(second), [["timekeeper", timekeeper, "pass"]])
  remove("timekeeper")
  remove(cancel)
  register("timekeeper", { id: notes })
  const reused = check({ timekeeper: true }).id
  assert.deepEqual(targets(first), both)
  assert.deepEqual(targets(second), [["timekeeper", timekeeper, "pass"]])
  assert.deepEqual(targets(reused), [["timekeeper", notes, "pass"]])
})

test("a check without a result still names its app, and an unknown one is never guessed from its name", () => {
  register("timekeeper")
  const { identity } = installed("timekeeper")
  // Recorded at the start, so it holds while the check runs and after it stops.
  const live = begin("timekeeper", { app: timekeeper })
  assert.deepEqual(targets(live), [["timekeeper", timekeeper, undefined]])
  finishRecord(live, undefined, "Interrupted.")
  assert.deepEqual(targets(live), [["timekeeper", timekeeper, undefined]])

  // Older reports have only the digest of their steps, or not even that.
  const old = begin("timekeeper", { identity })
  finishRecord(old, undefined, "Interrupted.")
  const bare = begin("timekeeper")
  finishRecord(bare, undefined, "Interrupted.")
  assert.deepEqual([targets(old)[0]![1], targets(bare)[0]![1]], [undefined, undefined])
  check({ timekeeper: true })
  assert.deepEqual([targets(old)[0]![1], targets(bare)[0]![1]], [timekeeper, undefined])
  sql("UPDATE verification SET selection=replace(selection,'timekeeper','other') WHERE id=?", old)
  assert.equal(targets(old)[0]![1], undefined)
})

test("a blocked check belongs to the registered app unless its repeat was about other steps", async () => {
  register("timekeeper")
  const input = { format: "qa.verify/v1", android: "timekeeper" }
  const { result } = await execute({ input })
  assert.deepEqual([result.verdict, result.items[0]!.android], ["inconclusive", undefined])
  assert.deepEqual(targets(result.id), [["timekeeper", timekeeper, "inconclusive"]])
  const { identity } = installed("timekeeper")
  const previous = { id: result.id, verdict: result.verdict, targets: [] }
  const repeat = async (link: { identity: string }) => {
    const { subjects } = await previewVerification(input, undefined, { previous, links: [link] })
    return "package" in subjects[0]! ? subjects[0].package : undefined
  }
  assert.equal(await repeat({ identity }), timekeeper)
  register("timekeeper", { id: notes })
  assert.equal(await repeat({ identity }), undefined)
  // A removed journey has no app to name.
  remove("timekeeper")
  const gone = await execute({ input })
  assert.deepEqual(targets(gone.result.id), [["timekeeper", undefined, "inconclusive"]])
})

test("a stored package that disagrees with the result makes the report unreadable", () => {
  register("timekeeper")
  const { id } = check({ timekeeper: true })
  sql("UPDATE verification SET progress=json_set(progress,'$.targets[0].package',?) WHERE id=?", timekeeper, id)
  assert.equal(record(id).result!.verdict, "pass")
  sql("UPDATE verification SET progress=json_set(progress,'$.targets[0].package',?) WHERE id=?", notes, id)
  assert.throws(() => record(id), /could not be matched/)
  const found = activity().find((r) => r.id === id)!
  assert.deepEqual([found.unreadable, found.attention, targets(id)[0]![2]], [true, true, undefined])
})

test("Results for one Android app hold every report on its package and keep that scope", { timeout: 60000 }, async (t) => {
  register("timekeeper")
  register(cancel, { steps: 3 })
  register("notes", { id: notes })
  register("old-timer")
  const old = check({ "old-timer": true }).id
  remove("old-timer")
  const suite = phonesRun([passing("timekeeper"), passing(cancel), failing("notes")], undefined, [docs]).result.id
  const pair = check({ timekeeper: true, [cancel]: 1 }).id
  register("timekeeper", { bytes: "build two", version: "0.2.0" })
  const moved = check({ timekeeper: true }).id
  const live = begin("timekeeper", { app: timekeeper, title: "Timer now" })
  // These only share a name or mention the app.
  const near = begin("timekeeper", { app: timekeeper + ".beta", title: "Beta of " + timekeeper })
  const other = check({ notes: true }).id
  const site = report({ title: timekeeper, ago: 60_000, sites: [{ id: "timekeeper", checks: { health: "pass" } }] })
  const mine = [old, suite, pair, moved, live].sort()
  const every = [...mine, near, other, site].sort()

  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const results = page.getByRole("region", { name: "Results" })
  const rows = results.locator(".result-link")
  const row = (id: string) => results.locator('.result-link[href$="' + id + '"]')
  const listed = () => rows.evaluateAll((all) => all.map((a) => a.getAttribute("href")!.split("/").at(-1)!).sort())
  const link = (name: string) => page.locator("main").getByRole("link", { name, exact: true })
  const heading = (name: string) => page.getByRole("heading", { name, exact: true, level: 1 }).waitFor()
  const picker = results.getByLabel("App, result type or collection")
  const at = (hash: string) => page.waitForURL(ui.url + "/" + hash)
  const scoped = "#runs/app/" + timekeeper
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png"), fullPage: true })
    }
  }

  // From Apps to the app and its results by keyboard alone.
  await page.goto(ui.url + "/#runs/android")
  await page.getByRole("link", { name: new RegExp("^" + timekeeper) }).focus()
  await page.keyboard.press("Enter")
  await heading(timekeeper)
  await page.locator(".phone-journeys").first().waitFor()
  await look("app")
  await link("Results").focus()
  await page.keyboard.press("Enter")
  await at(scoped)
  await heading("Results for " + timekeeper)
  await rows.first().waitFor()
  assert.deepEqual(await listed(), mine)
  assert.equal(await picker.inputValue(), "app:" + timekeeper)
  await results.getByText("5 results.").waitFor()
  // The global history starts at the last site or journey. A package can
  // have several journeys, so that link would silently leave this app.
  assert.equal(await results.locator('a[href="#runs/history"]').count(), 0)
  await page.setViewportSize({ width: 390, height: 800 })
  assert.equal(await picker.getAttribute("title"), timekeeper)
  assert(await picker.evaluate((select) => select.clientWidth >= 240))

  // The suite keeps its own status. Each journey of this app has its own answer.
  assert.match(await row(suite).innerText(),
    /^Failed\s+when recorded[\s\S]*Suite report · timekeeper passed, timekeeper-cancel passed · also covers notes, docs/)
  assert(await row(suite).locator(".result-scope").evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1))
  assert.match(await row(pair).innerText(), /^Failed\s+when recorded[\s\S]*Suite report · timekeeper passed, timekeeper-cancel failed/)
  assert.doesNotMatch(await row(pair).innerText(), /also covers/)
  assert.equal(await row(pair).locator(".result-note").count(), 0)
  assert.match(await row(suite).locator(".result-note").innerText(), /notes failed/)
  assert.match(await row(moved).innerText(), /^Passed\s+when recorded/)
  assert.match(await row(moved).innerText(), /APK 0\.2\.0 \([0-9a-f]{10}\)/)
  assert.doesNotMatch(await row(pair).innerText(), /APK 0\.2\.0/)
  const searchBuild = results.getByLabel("Search results")
  await searchBuild.fill("0.2.0")
  assert.deepEqual(await listed(), [moved])
  await searchBuild.fill("")
  assert.match(await row(live).innerText(), /^Running/)
  await look("scoped")

  // The filters work inside the app and never widen it.
  await results.getByRole("button", { name: "Active 1" }).click()
  assert.deepEqual(await listed(), [live])
  await results.getByRole("button", { name: "Passed" }).click()
  assert.deepEqual(await listed(), [old, moved].sort())

  // Every way back keeps the app and its filters.
  await row(old).click()
  await at("#runs/report/" + old)
  await link("All results").click()
  await at(scoped)
  await row(old).waitFor()
  assert.deepEqual(await listed(), [old, moved].sort())
  await page.keyboard.press("Enter")
  await at("#runs/report/" + old)
  await page.goBack()
  await heading("Results for " + timekeeper)
  await results.getByRole("button", { name: "Clear filters" }).click()
  assert.deepEqual(await listed(), mine)
  await page.reload()
  await rows.first().waitFor()
  assert.deepEqual(await listed(), mine)
  await link("Open app").click()
  await heading(timekeeper)
  await page.goBack()
  await heading("Results for " + timekeeper)

  // The same picker holds sites and apps, and choosing one adds no Back step.
  const steps = await page.evaluate(() => history.length)
  assert.deepEqual(await picker.locator('optgroup[label="Android apps"] option').allInnerTexts(), [timekeeper, timekeeper + ".beta", notes])
  assert.deepEqual(await picker.locator('optgroup[label="Websites and APIs"] option').allInnerTexts(), ["docs", "timekeeper"])
  await picker.focus()
  await picker.selectOption("app:" + notes)
  await at("#runs/app/" + notes)
  assert(await picker.evaluate((e) => e === document.activeElement))
  assert.deepEqual(await listed(), [suite, other].sort())
  assert.match(await row(suite).innerText(), /notes failed · also covers timekeeper, timekeeper-cancel, docs/)
  await picker.selectOption("site:timekeeper")
  await at("#runs/site/timekeeper")
  assert.deepEqual(await listed(), [site])
  await picker.selectOption("app:" + timekeeper)
  await results.getByRole("button", { name: "Show all results" }).click()
  await at("#runs")
  assert.deepEqual(await listed(), every)
  await results.getByLabel("Search results").fill(notes)
  assert.deepEqual(await listed(), [suite, other].sort())
  await results.getByRole("button", { name: "Clear filters" }).click()
  assert.equal(await page.evaluate(() => history.length), steps)

  // Without its journeys the app keeps its results and loses the link to a page.
  remove("timekeeper")
  remove(cancel)
  await page.goto(ui.url + "/#runs/android/" + timekeeper)
  await page.getByText(/No readable journey is registered for this app/).waitFor()
  const registry = page.waitForResponse((r) => r.url().endsWith("/api/android"))
  await link("Results").click()
  await heading("Results for " + timekeeper)
  await registry
  await rows.first().waitFor()
  assert.deepEqual(await listed(), mine)
  assert.equal(await link("Open app").count(), 0)

  // An app with one journey opens that journey, which has the same link.
  await page.goto(ui.url + "/#runs/android/notes")
  await heading(notes)
  await look("journey")
  await link("Results").click()
  await at("#runs/app/" + notes)
  await link("Open app").waitFor()
  await page.goto(ui.url + "/#runs/app/org.qa.unused")
  await results.getByText("No results for org.qa.unused yet.").waitFor()
  assert.deepEqual(errors, [])
})
