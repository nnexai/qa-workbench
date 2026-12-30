import { sites } from "./suite-fixture.ts"
import { temp } from "./support.ts"
import { addJourney, apk, phonesRun, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { next } from "./phone-diff-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import type { Page } from "playwright-core"
import axe from "axe-core"
import { doctor } from "../src/android/driver.ts"
import { launch } from "../src/browser.ts"
import { init } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { maxPhones } from "../src/verify/deployments.ts"
import { latestRecords } from "../src/verify/records.ts"

simulatedPhoneSuite()
async function start(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 }, acceptDownloads: true })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function check(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1200, 320]) {
      await page.setViewportSize({ width, height: 760 })
      await accessible(page)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png"), fullPage: true })
    }
  }
  return { page, base: ui.url, errors, check, button: (name: string | RegExp) => page.getByRole("button", { name, exact: true }) }
}
const loaded = (page: Page) =>
  page.waitForFunction(() => {
    const all = [...document.querySelectorAll<HTMLImageElement>(".phone-diff-screen img")]
    return all.length > 0 && all.every((i) => i.complete && i.naturalWidth === 540)
  })
const paths = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((all) => all.map((i) => new URL((i as HTMLImageElement).src).pathname))

test("several journeys are selected, reviewed, saved and run from the builder", { timeout: 60000, skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }, async (t) => {
  const { calls } = await sites(t, "shop")
  const build = apk("1.0")
  for (const name of ["one", "two", "three", "four", "five"]) await addJourney(name, build)
  const { page, base, errors, check, button } = await start(t)
  await page.goto(base + "/#runs/suite")
  const group = page.getByRole("group", { name: "Android journeys" })
  const box = (name: string) => group.getByRole("checkbox", { name: new RegExp("^Check " + name) })
  await box("two").focus()
  await page.keyboard.press("Space")
  for (const name of ["one", "three", "four"]) await box(name).check()
  assert(await box("five").isDisabled())
  await box("three").uncheck()
  assert(await box("five").isEnabled())
  await box("four").uncheck()
  await page.getByRole("checkbox", { name: /^shop/ }).check()
  assert.deepEqual(await page.locator(".suite-order li").allInnerTexts(), ["two\nAndroid", "one\nAndroid", "shop\n1 test + later"])
  await check("builder")
  await button("Review suite").click()
  const targets = page.locator(".suite-plan > li")
  await targets.nth(2).waitFor()
  assert.match(await targets.nth(0).innerText(), /1 · Android · two[\s\S]*Check two/i)
  assert.match(await targets.nth(1).innerText(), /2 · Android · one/i)
  await page.getByText(/Each one starts a fresh emulator/).waitFor()
  await check("review")
  const downloading = page.waitForEvent("download")
  await button("Download selection").click()
  const saved = JSON.parse(readFileSync(await (await downloading).path(), "utf8"))
  assert.deepEqual(saved.deployments, [{ android: "two" }, { android: "one" }, { environment: "shop" }])

  // Two builds of one app are named before anything can run.
  await addJourney("one", apk("1.1"))
  await button("Change selection").click()
  await page.getByLabel("Selection JSON file").setInputFiles({
    name: "suite.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "qa.verify/v1", deployments: [{ android: "two" }, { android: "one" }, { android: "gone" }] })),
  })
  const mixed = page.getByText(/different builds of org\.qa\.notes · two 1\.0/)
  await mixed.first().waitFor()
  assert.equal(await mixed.count(), 2)
  assert(await button("Run in background").isDisabled())
  await button("Change selection").click()
  const gone = group.getByRole("checkbox", { name: /^gone/ })
  assert(await gone.isChecked())
  await gone.click()
  assert.equal(await gone.count(), 0)
  // Both builds are already named while choosing.
  await group.getByText(/one 1\.1, two 1\.0 use different builds of org\.qa\.notes/).waitFor()

  // A file with one journey too many can be corrected instead of retyped.
  const names = ["two", "three", "four", "five", "one"]
  assert.equal(names.length, maxPhones + 1)
  await page.getByLabel("Selection JSON file").setInputFiles({
    name: "suite.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "qa.verify/v1", deployments: names.map((android) => ({ android })) })),
  })
  await page.getByRole("alert").getByText(/up to 4 Android journeys and this selection has 5/).waitFor()
  await page.getByText("Remove 1 Android journey to continue.").waitFor()
  assert(await button("Review suite").isDisabled())
  await check("too-many")
  await button("Remove one").click()
  assert.equal(await page.getByRole("alert").count(), 0)
  assert(await button("Review suite").isEnabled())
  await button("Restore it").click()
  assert.deepEqual(await page.locator(".suite-order li").allInnerTexts(), ["two\nAndroid", "one\nAndroid"])
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().length, 0)

  await addJourney("one", build)
  await button("Review suite").click()
  await button("Run in background").click()
  await page.waitForURL(/#runs\/report\//)
  await page.getByText("2 of 2 targets passed").waitFor({ timeout: 30000 })
  assert.deepEqual(errors, [])
})

test("a report and its comparisons never show one journey's screens for another", { timeout: 60000 }, async (t) => {
  init()
  const long = "backup-with-a-long-registered-name"
  const title = "Keep a note"
  const first = phonesRun([
    { name: "timer", marks: ["pass", "fail"], app: { title } },
    { name: long, marks: ["pass", "pass", "pass", "pass"], app: { title } },
  ]).result
  const later = phonesRun([
    { name: "timer", marks: ["pass", "pass", "pass", "pass"], app: { title, ...next } },
    { name: long, marks: ["pass", "pass", "fail"], app: { title, ...next } },
  ], first).result
  const { page, base, errors, check } = await start(t)
  await page.goto(base + "/#runs/report/" + first.id)
  await page.getByRole("link", { name: "Compare timer with latest repeat" }).waitFor()
  await page.goto(base + "/#runs/report/" + later.id)
  const card = (name: string) => page.locator("#target-android-" + name)
  await card("timer").getByRole("link", { name: "Compare timer with previous run" }).waitFor()
  assert.equal(await page.getByRole("link", { name: /^Compare Android/ }).count(), 0)
  for (const name of ["timer", long]) {
    const sources = await paths(page, "#target-android-" + name + " .phone-screen img")
    assert(sources.length > 1 && sources.every((s) => s.startsWith("/api/verify/" + later.id + "/journeys/" + name + "/images/")), sources.join())
  }
  await check("report")

  // Equal step numbers return each journey's own bytes. Nothing is guessed.
  const get = (path: string) => page.evaluate(async (p) => {
    const response = await fetch("/api/verify/" + p)
    const bytes = await response.arrayBuffer()
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    return {
      status: response.status, text: new TextDecoder().decode(bytes),
      hash: [...digest].map((n) => n.toString(16).padStart(2, "0")).join(""),
    }
  }, later.id + path)
  for (const [i, name] of ["timer", long].entries()) {
    const image = await get("/journeys/" + name + "/images/01.png")
    assert.deepEqual([image.status, image.hash], [200, later.items[i]!.rows[0]!.screen!.sha256])
  }
  for (const path of ["/images/01.png", "/phone-diff", "/phone-diff/screens", "/phone-diff/02.png"]) {
    const { status, text } = await get(path)
    assert.equal(status, 400, path)
    assert.match(text, /Name one of them · timer, backup/)
  }
  for (const path of ["/journeys/share/images/01.png", "/journeys/" + long + "/images/04.png", "/journeys/timer/images/receipt.json"])
    assert.equal((await get(path)).status, 400, path)

  await card("timer").getByRole("link", { name: "Compare timer with previous run" }).click()
  await page.getByRole("heading", { name: "First changed step · 2. Save" }).waitFor()
  await page.getByText(/timer passed but this suite failed/).waitFor()
  await loaded(page)
  const journeys = page.getByRole("navigation", { name: "Android journeys in this suite" })
  assert.equal(await journeys.getByRole("link", { name: "timer" }).getAttribute("aria-current"), "page")
  await check("compare")
  await page.getByRole("tab", { name: /1\. / }).click()
  assert.match(page.url(), /android-timer\/step-01$/)
  await page.reload()
  await page.getByRole("tabpanel").getByRole("heading", { name: "1. The list opens" }).waitFor()
  await journeys.getByRole("link", { name: long }).click()
  await page.getByRole("heading", { name: "First changed step · 3. Saved note" }).waitFor()
  await loaded(page)
  assert.deepEqual(await paths(page, ".phone-diff-screen img"),
    [first.id, later.id].map((id) => "/api/verify/" + id + "/journeys/" + long + "/images/03.png"))

  // Equal titles stay distinct in the history picker.
  await page.goto(base + "/#runs/history/android/" + long)
  const options = page.getByRole("combobox", { name: "Deployment" }).locator("option")
  await options.nth(1).waitFor({ state: "attached" })
  assert.deepEqual((await options.allInnerTexts()).filter((text) => text.startsWith(title)).sort(), [title + " · " + long + " · Failed", title + " · timer · Passed"])
  await check("history")
  assert.deepEqual(errors, [])
})
