import { check, clear, damage, register, timekeeper } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { editCollection, storeTest } from "../src/collections.ts"
import { cases, configDir, removeCase } from "../src/local.ts"
import { frozen, plan } from "../src/plan.ts"
import { team, workbench } from "./deployment-fixture.ts"

beforeEach(clear)
const none = "No saved tests match these filters."

async function library(t: TestContext, width = 1280) {
  const { page, go, errors } = await workbench(t, width)
  const reads: string[] = []
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/android")) reads.push(new URL(r.url()).pathname)
  })
  await go("saved")
  await page.getByRole("heading", { name: "Saved tests", exact: true }).waitFor()
  await page.evaluate(axe.source)
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function look(name: string) {
    await fits(page)
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Overflow at " + width)
      await accessible(page)
      const small = await page.locator(".library-journeys a, .library-app header a").evaluateAll((all, min) =>
        all.filter((e) => e.getBoundingClientRect().height < min).map((e) => e.outerHTML), width < 681 ? 44 : 24)
      assert.deepEqual(small, [])
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png"), fullPage: true })
    }
  }
  return {
    page, go, errors, reads, look,
    search: page.getByRole("searchbox", { name: "Search saved tests" }),
    show: page.getByLabel("Filter saved tests"),
    site: page.getByLabel("Filter by environment"),
    journeys: page.locator(".library-journeys a"),
    app: (name = timekeeper) => page.getByRole("region", { name, exact: true }),
    shown: (n: number) => page.getByLabel(n + " shown", { exact: true }).waitFor(),
    refocus: () => page.evaluate(() => dispatchEvent(new Event("focus"))),
  }
}

test("one search finds journeys beside saved tests and links to their app", { timeout: 60000 }, async (t) => {
  await team(t)
  const p = await plan({ usePi: false, environmentData: false, target: "storefront", goal: "Timekeeper page renders", checks: ["render"] })
  storeTest(["timekeeper-page", frozen(p), p.revision])
  editCollection({ op: "create", title: "Clock", tests: ["timekeeper-page"] })
  register("timer", { title: "Track a project after a restart" })
  register("export", { title: "Export a report", steps: 1 })
  register("notes", { id: "com.example.notes", title: "Write a note" })
  // One failed and one running check. Neither may read as a pass here.
  check({ timer: 2 })
  const { page, errors, reads, look, search, show, site, journeys, app, shown, refocus } = await library(t)

  // The plain library stays free of Android rows and requests.
  await shown(cases().length)
  await refocus()
  assert.deepEqual([await journeys.count(), reads], [0, []])
  await search.fill("   ")
  await shown(cases().length)
  assert.deepEqual(reads, [])

  await search.fill("")
  await search.pressSequentially("Timekeeper")
  await shown(3)
  assert.deepEqual(await page.locator("article h3").allInnerTexts(), ["timekeeper-page"])
  assert.match(await app().innerText(), /Android app · 2 journeys/)
  assert.equal(await app().getByRole("button").count(), 0)
  assert.doesNotMatch(await app().innerText(), /pass|fail|running|not run/i)
  assert.equal(await app("com.example.notes").count(), 0)
  assert.equal(await app().getByRole("link", { name: "Open app " + timekeeper }).getAttribute("href"), "#runs/android/" + timekeeper)
  assert.deepEqual(reads, ["/api/android"], "Typing reads the registry once")

  // Other filters describe saved tests, so no journey can match them.
  const only = async () => {
    await shown(1)
    assert.equal(await journeys.count(), 0)
  }
  await site.selectOption("storefront")
  await only()
  await site.selectOption("")
  for (const filter of ["collection/clock", "browser", "unrun"]) {
    await show.selectOption(filter)
    await only()
  }
  for (const filter of ["api", "attention", "collection/smoke", "collection/*"]) {
    await show.selectOption(filter)
    await page.getByText(none, { exact: true }).waitFor()
    assert.equal(await journeys.count(), 0)
  }
  await show.selectOption("")
  await shown(3)
  assert.equal(reads.length, 1)
  await look("mixed")

  // A title or a journey name works too, in any case and order.
  for (const [query, href] of [["RESTART project", "timer"], ["export", "export"], ["android note", "notes"]] as const) {
    await search.fill(query)
    await shown(1)
    assert.equal(await journeys.getAttribute("href"), "#runs/android/" + href)
  }
  await search.fill("no-such-thing")
  await page.getByText(none + " No Android journeys match either.").waitFor()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await shown(cases().length)
  assert.equal(await journeys.count(), 0)

  // The keyboard reaches the match, and Back returns to the same search.
  await search.fill("restart")
  await shown(1)
  await app().getByRole("link", { name: /^Open app/ }).focus()
  await page.keyboard.press("Tab")
  assert(await journeys.evaluate((e) => e === document.activeElement))
  await page.keyboard.press("Enter")
  await page.waitForURL(/#runs\/android\/timer$/)
  await page.getByRole("heading", { name: "Journey · timer" }).waitFor()
  await page.goBack()
  await shown(1)
  assert.equal(await search.inputValue(), "restart")
  assert.deepEqual(errors, [])
})

test("builds of one app stay apart, also when they share a version", { timeout: 60000 }, async (t) => {
  await team(t)
  register("timer", { bytes: "one", version: "1.0" })
  register("timer-next", { bytes: "two", version: "1.0" })
  register("timer-beta", { bytes: "three", version: "2.0" })
  const { search, journeys, app, shown, errors } = await library(t, 320)
  await search.fill(timekeeper)
  await shown(3)
  assert.equal(await app().count(), 1)
  const text = (await journeys.allInnerTexts()).join("\n")
  const apks = [...text.matchAll(/Version 1\.0 · APK ([0-9a-f]{10}) · 5 steps/g)].map((m) => m[1])
  assert.equal(new Set(apks).size, 2)
  assert.match(text, /timer-beta · Version 2\.0 · 5 steps/)
  // The other build counts even when the search hides it.
  await search.fill("timer-next")
  await shown(1)
  assert.match(await journeys.innerText(), /APK/)
  assert.deepEqual(errors, [])
})

test("a failed or incomplete read is never shown as an empty match", { timeout: 60000 }, async (t) => {
  await team(t)
  register("timer")
  register("broken")
  damage("broken")
  const { page, search, journeys, shown, refocus, errors, look } = await library(t, 390)
  await page.route("**/api/android", (r) => r.fulfill({ status: 500, json: { error: "The disk is busy." } }), { times: 1 })
  // A browser test can also match "timekeeper" before Android has replied.
  // Search for the package and wait for its actual journey after the retry.
  await search.fill(timekeeper)
  await page.getByRole("alert").getByText("Android journeys could not be read. The disk is busy.").waitFor()
  assert.equal(await page.getByText(none).count(), 0)
  await page.getByRole("button", { name: "Try again" }).click()
  assert.equal(await journeys.getAttribute("href"), "#runs/android/timer")
  await shown(1)
  assert.equal(await page.getByRole("alert").count(), 0)
  assert.equal(await page.getByText(/may be incomplete/).count(), 0)
  await search.fill("broken")
  await page.getByText(/registration broken cannot be read/).waitFor()
  const partial = page.getByText("No matches in the tests Workbench could read.", { exact: true })
  await partial.waitFor()
  assert.equal(await page.getByText(none).count(), 0)
  await look("unreadable")

  // Returning from the terminal is enough to find a new journey.
  await search.fill("stopwatch")
  await partial.waitFor()
  register("stopwatch")
  await refocus()
  await shown(1)
  assert.equal(await journeys.getAttribute("href"), "#runs/android/stopwatch")

  // A late answer cannot replace the filter chosen meanwhile.
  await page.reload()
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  await page.route("**/api/android", async (r) => { await held; await r.continue() }, { times: 1 })
  await search.fill("timer")
  await page.getByRole("status").getByText("Reading Android apps…").waitFor()
  assert.equal(await page.getByText(none).count(), 0)
  await page.getByLabel("Filter by environment").selectOption("storefront")
  release()
  await page.getByText(none, { exact: true }).waitFor()
  assert.equal(await journeys.count(), 0)
  assert.deepEqual(errors, [])
})

test("the library waits for the Android registry before reporting that it is empty", { timeout: 60000 }, async (t) => {
  await team(t)
  for (const c of cases()) removeCase(c.name)
  register("broken")
  damage("broken")
  const { page, go, errors } = await workbench(t, 390)
  const empty = page.getByRole("heading", { name: "No saved tests yet" })
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  t.after(() => release())
  await page.route("**/api/android", async (r) => {
    await held
    await r.fulfill({ status: 500, json: { error: "Try later." } })
  }, { times: 1 })
  await go("saved")
  await page.getByText("Reading Android apps…").waitFor()
  assert.equal(await empty.count(), 0)
  release()
  await page.getByRole("alert").getByText(/Try later/).waitFor()
  assert.equal(await empty.count(), 0)
  await page.getByRole("button", { name: "Try again" }).click()
  await page.getByText(/registration broken cannot be read/).waitFor()
  assert.equal(await empty.count(), 0)
  assert.deepEqual(errors, [])
})

test("a workspace with only Android apps shows saved journeys before the first search", { timeout: 60000 }, async (t) => {
  await team(t)
  for (const c of cases()) removeCase(c.name)
  const { page, go, search, show, shown, journeys, look, errors } = await library(t, 320)
  const empty = page.getByRole("heading", { name: "No saved tests yet" })
  await empty.waitFor()
  await page.waitForLoadState("networkidle")
  assert.equal(await search.count(), 0, "Nothing to search")
  register("timer", { title: "Track a project after a restart" })
  await go("apps")
  await go("saved")
  await search.waitFor()
  await shown(1)
  assert.deepEqual([await empty.count(), await show.count(), await journeys.count()], [0, 0, 1])
  assert.equal(await journeys.getAttribute("href"), "#runs/android/timer")
  await look("before-search")
  await search.fill("does not exist")
  await page.getByText(none).waitFor()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await shown(1)
  await search.fill("Timekeeper")
  await shown(1)
  assert.equal(await empty.count(), 0)
  await look("android-only")
  await journeys.click()
  await page.getByRole("heading", { name: "Journey · timer" }).waitFor()
  await page.goBack()
  await shown(1)
  // The last registration can disappear while its search is open.
  rmSync(join(configDir, "android", "timer.json"))
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await empty.waitFor()
  assert.equal(await search.count(), 0)
  assert.deepEqual(errors, [])
})
