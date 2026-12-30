import { sites } from "./suite-fixture.ts"
import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import type { Page } from "playwright-core"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { removeRun } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { next } from "./phone-diff-fixture.ts"
import { suiteRun, unfinished } from "./suite-history-fixture.ts"
import { accessible, fits } from "./web-checks.ts"

const all = ["pass", "pass", "pass", "pass"] as const
const long = "a-long-environment-name-for-small-screens"
// Set QA_TEST_SHOTS to keep images for a visual review.
const shot = async (page: Page, name: string, width: number) => {
  await page.setViewportSize({ width, height: 800 })
  await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + ".png"), fullPage: true })
}
async function open(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  async function check(name: string) {
    await page.evaluate(axe.source)
    await shot(page, name + "-320", 320)
    await accessible(page)
    await fits(page)
    await shot(page, name + "-1200", 1200)
    await accessible(page)
  }
  return { page, base: ui.url, errors, check }
}

test("history follows one target through a suite and names what the others did", { timeout: 60000 }, async (t) => {
  const { state, calls } = await sites(t, "shop", long)
  const both = [{ environment: "shop" }, { environment: long }]
  await suiteRun({ sites: both, marks: [...all], title: "Release 1" })
  state[long]!.healthy = false
  const second = await suiteRun({ sites: both, marks: [...all], app: next, title: "Release 2" })
  const visits = calls.length
  const { page, base, errors, check } = await open(t)
  const suite = page.locator(".history-suite")
  await page.goto(base + "/#runs/history")
  // The newest suite failed. Begin with the site that failed in it.
  await page.getByRole("heading", { name: "1 test regressed" }).waitFor()
  const picker = page.getByRole("combobox", { name: "Deployment" })
  assert.equal(await picker.inputValue(), "environment/" + long)
  assert.deepEqual((await picker.locator("option").allInnerTexts()).sort(), ["Keep a note · Passed", long + " · Failed", "shop · Passed"].sort())
  assert.match(await suite.innerText(), /release suite that failed/)

  // The passing site is clear on its own page and still says the suite failed.
  await suite.getByRole("link", { name: "shop" }).focus()
  await page.keyboard.press("Enter")
  await page.getByRole("heading", { name: "No regression in 1 compared test" }).waitFor()
  assert.equal(page.url(), base + "/#runs/history/environment/shop")
  assert.match(await suite.innerText(), /release suite that failed\. The answer above covers shop only\./)
  assert.match(await suite.getByRole("listitem").filter({ hasText: long }).innerText(), /Failed/)
  await page.getByText("This covers shop alone. Repeat the suite from its report.").waitFor()
  const timeline = page.getByRole("complementary", { name: "Reports" })
  assert.match(await timeline.getByRole("listitem").first().innerText(), /^\s*Passed[\s\S]*Release 2\s+Suite of 3 targets · failed overall/)
  await check("history-site")

  await suite.getByRole("link", { name: "notes" }).click()
  await page.getByRole("heading", { name: "No regression in 4 compared steps" }).waitFor()
  await check("history-phone")
  // A step has no run of its own. Its link lands on the phone in the report.
  await page.setViewportSize({ width: 320, height: 800 })
  const step = page.getByRole("link", { name: "Open report for The list opens" })
  assert.equal(await step.getAttribute("href"), "#runs/report/" + second.id + "/android-notes")
  await step.click()
  await page.getByRole("article", { name: "Keep a note" }).waitFor()
  await page.waitForFunction(() => document.activeElement?.id === "target-android-notes")
  assert(await page.locator("#target-android-notes").evaluate((e) => Math.abs(e.getBoundingClientRect().top) < 60))

  // A newer suite has progress for this site but no result to show yet.
  const active = unfinished(second, ["measured", "measured", "running"])
  await page.goto(base + "/#runs/history/environment/shop")
  await page.getByText(/A newer suite is still running\. shop was checked and its result is saved when the suite ends\./).waitFor()
  assert((await picker.locator("option").allInnerTexts()).includes("shop · Running"))
  await check("history-running")
  active.interrupt()
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByText(/A newer suite was interrupted and has no result/).waitFor()
  assert.equal(calls.length, visits)
  assert.deepEqual(errors, [])
})

test("a journey comparison in a suite states the whole result beside it", { timeout: 60000 }, async (t) => {
  const { state } = await sites(t, "shop", long)
  const both = [{ environment: "shop" }, { environment: long }]
  const first = await suiteRun({ sites: both, marks: ["pass", "fail"], title: "Release 1" })
  state[long]!.healthy = false
  const red = await suiteRun({ sites: both, marks: [...all], app: next, previous: first, title: "Release 2" })
  state[long]!.healthy = true
  const green = await suiteRun({ sites: both, marks: [...all], app: next, previous: red, title: "Release 3" })
  const blocked = await suiteRun({ sites: both, previous: green, title: "Release 4" })
  const { page, base, errors, check } = await open(t)
  await page.goto(base + "/#runs/report/" + first.id)
  await page.getByRole("link", { name: "Compare Android with latest repeat" }).waitFor()
  await page.goto(base + "/#runs/report/" + red.id)
  await page.getByRole("link", { name: "Compare Android with previous run" }).click()
  await page.getByRole("heading", { name: "First changed step · 2. Save" }).waitFor()
  const note = page.getByRole("note").first()
  assert.match(await note.innerText(), new RegExp("journey passed but this suite failed\\. Outside this comparison, " + long + " failed"))
  const runs = page.getByRole("region", { name: "Compared runs" })
  assert.match(await runs.innerText(), /After\s+Android\s+Passed[\s\S]*Release 2 · 3 targets\s+Failed/)
  assert.match(await runs.innerText(), /Release 1 · 3 targets\s+Failed\s+As recorded/)
  await page.getByText(/of 4 with a changed/).waitFor()
  await check("compare-red")

  await page.getByRole("link", { name: /Compare Android with the repeat from/ }).click()
  await page.getByRole("heading", { name: "No outcome changed. Every step still passes" }).waitFor()
  assert.match(await note.innerText(), /This suite passed\. Every other target passed\./)
  // A site that loses its run weakens the suite on the next read.
  removeRun(green.items[1]!.rows[0]!.run!)
  await page.getByRole("button", { name: "Recheck evidence" }).first().click()
  await page.getByText(/this suite is incomplete\. Outside this comparison, shop is incomplete\. Evidence changed/).waitFor()
  await page.getByRole("heading", { name: "No outcome changed. Every step still passes" }).waitFor()

  await page.goto(base + "/#runs/phone-diff/" + blocked.id)
  await page.getByRole("heading", { name: "No comparison available" }).waitFor()
  await page.getByText(/Android did not start in this suite/).waitFor()
  assert.match((await page.getByText(/Previous Android result/).innerText()).replace(/\s+/g, " "), /Previous Android result Passed Suite Passed As recorded/)
  await check("compare-blocked")
  assert.deepEqual(errors, [])
})
