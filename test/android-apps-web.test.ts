import { check, clear, damage, register, timekeeper } from "./android-apps-fixture.ts"
import { temp } from "./support.ts"
import { addJourney, apk, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import axe from "axe-core"
import { doctor } from "../src/android/driver.ts"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { forget, latestRecords } from "../src/verify/records.ts"

simulatedPhoneSuite()
delete process.env.QA_WORKBENCH_APK_IMPORT
beforeEach(() => {
  clear()
  for (const { id } of latestRecords(500)) forget(id)
})
async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function look(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await accessible(page)
      const small = await page.locator(".phone-page :is(a, button, summary, .phone-check), .phone-choices :is(a, button, summary)")
        .evaluateAll((all) => all.filter((el) => el.checkVisibility() && !el.closest("p") && el.getBoundingClientRect().height < 24).map((el) => el.outerHTML))
      assert.deepEqual(small, [])
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png"), fullPage: true })
    }
  }
  const open = async (path: string) => { await page.goto("about:blank"); await page.goto(ui.url + "/" + path) }
  const link = (name: string | RegExp) => page.getByRole("link", { name, exact: true })
  return { page, look, errors, link, open }
}

test("a clean account sees how to add its first app and finds it afterward", { timeout: 60000 }, async (t) => {
  const { page, look, errors, open } = await start(t)
  // The page that also lists websites keeps the instructions folded.
  await open("#runs/deployment")
  await page.getByRole("heading", { name: "Add your first Android app" }).waitFor()
  const command = page.getByText("qa android doctor")
  assert(!(await command.isVisible()))
  const refresh = page.getByRole("button", { name: "Look for the app" })
  assert(!(await refresh.isVisible()))
  await page.getByText("How to add an app").click()
  // The way to add an APK in the browser comes first. The CLI steps stay folded.
  assert(await page.getByText("npm run android", { exact: true }).isVisible())
  assert(!(await command.isVisible()))
  await page.getByText("Use the command line instead").click()
  assert(await command.isVisible())
  assert(await refresh.isVisible())
  await page.getByText('qa android add my-app --apk app.apk --visible "Welcome"').waitFor()
  await open("#runs/android")
  await page.getByRole("heading", { name: "Add your first Android app" }).waitFor()
  await page.getByText("Use the command line instead").click()
  await page.getByText("qa android add my-app --apk app.apk --journey journey.json").waitFor()
  assert.equal(await page.getByRole("link", { name: "All apps", exact: true }).getAttribute("href"), "#apps")
  assert.equal(await page.getByRole("link", { name: "New Android journey" }).count(), 0)
  await look("clean")
  register("broken")
  damage("broken")
  await page.getByRole("button", { name: "Look for the app" }).click()
  await page.getByText(/broken cannot be read, so its app and build are unknown/).waitFor()
  assert.equal(await page.getByRole("heading", { name: "Add your first Android app" }).count(), 0)
  register("timer")
  // Returning from the terminal is enough.
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  const row = page.getByRole("link", { name: new RegExp("^" + timekeeper) })
  await row.waitFor()
  assert.match(await row.innerText(), /1 journey\s+No result yet/)
  // An app with one journey opens it directly.
  assert.equal(await row.getAttribute("href"), "#runs/android/timer")
  await row.click()
  await page.getByRole("heading", { name: "Journey · timer" }).waitFor()
  await page.getByText("Not tested yet").waitFor()
  assert.equal(await page.getByText("Other journeys on this build").count(), 0)
  await look("single")
  assert.deepEqual(errors, [])
})

test("journeys of one app appear together with their own results", { timeout: 60000 }, async (t) => {
  register("timer", { steps: 11, title: "Track a project after a restart" })
  register("export", { title: "Export a report" })
  check({ timer: true })
  const { page, look, errors, link, open } = await start(t)
  await open("#runs/deployment")
  await page.getByRole("heading", { name: "Android apps" }).waitFor()
  const row = page.getByRole("link", { name: new RegExp("^" + timekeeper) })
  await row.waitFor()
  assert.equal(await row.count(), 1)
  assert.match(await row.innerText(), /Version 0\.1\.0 · 2 journeys\s+1 of 2 passed/)
  await look("home")
  await row.focus()
  await page.keyboard.press("Enter")
  await page.getByRole("heading", { name: timekeeper }).waitFor()
  const journeys = page.locator(".phone-journeys > li")
  assert.match(await journeys.nth(0).innerText(), /Export a report[\s\S]*5 steps[\s\S]*Not tested yet/)
  assert.match(await journeys.nth(1).innerText(), /Track a project[\s\S]*Passed[\s\S]*11 of 11 steps passed/)
  await look("app")
  // One journey stays a single check. Two become one suite.
  await page.getByRole("checkbox", { name: "Include Track a project after a restart, timer" }).focus()
  await page.keyboard.press("Space")
  assert.equal(await link("Review 1 journey").getAttribute("href"), "#runs/android/export")
  await page.getByRole("checkbox", { name: /export/ }).uncheck()
  assert(await page.getByRole("button", { name: "Review journeys" }).isDisabled())
  await page.getByText("Select a journey to begin.").waitFor()
  for (const name of [/timer$/, /export$/]) await page.getByRole("checkbox", { name }).check()
  assert.equal(await link("Review 2 journeys").getAttribute("href"), "#runs/suite/android=export,timer")

  await link("Export a report").click()
  await page.getByRole("heading", { name: "Journey · export" }).waitFor()
  await page.getByRole("heading", { name: "Other journeys on this build" }).waitFor()
  assert.equal(await link("Review all 2 journeys").getAttribute("href"), "#runs/suite/android=export,timer")
  assert.match(await page.locator("aside .phone-result").innerText(), /Not tested yet/)
  await look("journey")
  await link("All 2 journeys").click()
  await page.getByRole("checkbox", { name: /timer$/ }).waitFor()
  assert.deepEqual(errors, [])
})

test("other builds, partial runs and lost registrations cannot look like a pass", { timeout: 60000 }, async (t) => {
  const long = "a-long-registered-name-for-a-small-screen"
  register("timer", { steps: 11 })
  register(long, { title: "Restore every saved project from an automatic backup after a restart" })
  register("export")
  check({ timer: true, export: 2, [long]: true })
  register("timer", { steps: 11, bytes: "build two" })
  check({ export: false })
  damage("broken")
  const { page, look, errors, link, open } = await start(t)
  await open("#runs/android")
  const row = page.getByRole("link", { name: new RegExp("^" + timekeeper) })
  await row.waitFor()
  const text = await row.innerText()
  assert.match(text, /2 journeys\s+1 of 2 failed/)
  assert.match(text, /1 journey\s+Not tested on this build/)
  assert.equal((text.match(/Version 0\.1\.0 · APK [0-9a-f]{10}/g) ?? []).length, 2)
  await look("mixed-home")
  await row.click()
  await page.getByText(/2 registered builds\. Each one is tested on its own/).waitFor()
  await page.getByText(/broken cannot be read/).waitFor()
  const journey = (name: string) => page.locator(".phone-journeys > li").filter({ has: page.locator("small", { hasText: new RegExp("^" + name) }) })
  assert.match(await journey("timer").innerText(), /Not tested on this build[\s\S]*Passed on 0\.1\.0 · APK/)
  assert.equal(await journey("timer").locator(".badge").count(), 0)
  assert.match(await journey("export").innerText(), /Failed[\s\S]*2 of 5 steps passed[\s\S]*A newer check gave no usable result/)
  assert.match(await journey(long).innerText(), /Passed[\s\S]*The suite it ran in did not pass/)
  // A selection never spans two builds.
  assert.equal(await link("Review 2 journeys").count(), 1)
  assert.equal(await link("Review journey").getAttribute("href"), "#runs/android/timer")
  await look("mixed")
  await open("#runs/android/org.qa.gone")
  await page.getByText(/No readable journey is registered for this app/).waitFor()
  await open("#runs/android/removed")
  await page.getByText(/Register an Android journey/).waitFor()
  assert(await page.getByRole("button", { name: "Run journey" }).isDisabled())
  assert.deepEqual(errors, [])
})

test("a larger group offers four journeys at a time, starting with those without a pass", { timeout: 60000 }, async (t) => {
  for (const name of ["a", "b", "c", "d", "e", "f"]) register(name)
  check({ a: true, b: true })
  const { page, errors, link, open } = await start(t)
  await open("#runs/android/" + timekeeper)
  await link("Review 4 journeys").waitFor()
  assert.equal(await link("Review 4 journeys").getAttribute("href"), "#runs/suite/android=c,d,e,f")
  const box = (name: string) => page.getByRole("checkbox", { name: "Include Check " + name + ", " + name })
  assert(await box("a").isDisabled())
  await box("f").uncheck()
  await box("a").check()
  assert(await box("b").isDisabled())
  assert.equal(await link("Review 4 journeys").getAttribute("href"), "#runs/suite/android=a,c,d,e")
  await open("#runs/android/a")
  assert.equal(await link("Choose journeys to run").getAttribute("href"), "#runs/android/" + timekeeper)
  // A link with too many journeys starts nothing.
  await open("#runs/suite/android=a,b,c,d,e")
  await page.getByRole("alert").getByText(/up to 4 Android journeys/).waitFor()
  // A website can be named android. Its links keep their meaning.
  await open("#runs/suite/android:checkout")
  await page.getByText("1 · Website or API · android").waitFor()
  assert.equal(latestRecords().length, 1)
  assert.deepEqual(errors, [])
})

test("all journeys on a build run once through the suite review and update their results",
  { timeout: 90000, skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }, async (t) => {
    const build = apk("0.1.0", "Saved", timekeeper)
    await addJourney("timer", build, ["Open", "Started"])
    await addJourney("export", build)
    const { page, look, errors, link, open } = await start(t)
    await open("#runs/android/" + timekeeper)
    await link("Review 2 journeys").click()
    await page.getByRole("heading", { name: "Review release suite" }).waitFor()
    assert.equal(await page.locator(".suite-plan > li").count(), 2)
    assert.equal(latestRecords().length, 0)
    await look("review")
    await page.getByRole("button", { name: "Run in background" }).click()
    await page.waitForURL(/#runs\/report\//)
    await open("#runs/android/" + timekeeper)
    // The page follows the check without a reload.
    await page.getByText(/2 of 2 steps passed/).waitFor({ timeout: 45000 })
    const rows = page.locator(".phone-journeys > li")
    assert.match(await rows.nth(0).innerText(), /Failed[\s\S]*1 of 2 steps passed/)
    assert.match(await rows.nth(1).innerText(), /Passed[\s\S]*The suite it ran in did not pass/)
    await look("after")
    await rows.nth(1).getByRole("link", { name: /2 of 2 steps/ }).click()
    await page.waitForURL(/#runs\/report\/.+\/android-timer$/)

    // Every earlier result leaves with its build.
    await addJourney("timer", apk("0.2.0", "", timekeeper), ["Open", "Started"])
    await open("#runs/android/timer")
    await page.getByText("Not tested on this build").waitFor()
    await page.getByRole("button", { name: "Run journey" }).click()
    await page.waitForURL(/#runs\/report\//)
    await open("#runs/android/timer")
    await page.locator("aside").getByText(/2 of 2 steps passed/).waitFor({ timeout: 45000 })
    assert.deepEqual(errors, [])
  })
