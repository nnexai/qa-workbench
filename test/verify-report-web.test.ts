import { deploy } from "./stability-fixture.ts"
import { temp } from "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import { next, phoneRun } from "./phone-diff-fixture.ts"
import { sites, suite } from "./suite-fixture.ts"
import { suiteRun, unfinished } from "./suite-history-fixture.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { phoneDir } from "../src/android/evidence.ts"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { frozen, plan } from "../src/plan.ts"
import { init } from "../src/local.ts"
import { removeRun } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"

const site = "customer-portal-staging-europe-west"
const app = { name: "keep-a-note-after-restart", title: "Keep a note after the phone restarts without a connection" }
const guest = "guest-can-reach-checkout-on-a-small-phone"
const all = ["pass", "pass", "pass", "pass"] as const
const wide = { html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Orders</title>
<main><h1>Orders</h1><p style="width:640px">A table that is wider than a phone</p><button>Checkout</button></main></html>` }

async function open(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // Set QA_TEST_SHOTS to keep images for a visual review.
  async function check(name: string) {
    await page.evaluate(axe.source)
    await fits(page)
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await accessible(page)
      // The page grows with its content. Nothing scrolls inside a card.
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("main *")]
        .filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.className)), [])
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + "-" + width + ".png"), fullPage: true })
    }
  }
  return { page, base: ui.url, errors, check }
}

const main = (page: Page) => page.locator("main")
const primary = async (page: Page) =>
  (await main(page).locator(".btn.primary").allInnerTexts()).map((text) => text.trim())
const card = (page: Page, kind: string, id: string) => page.locator("#target-" + kind + "-" + id)
async function guestReview(t: TestContext) {
  const { api } = await deploy(t, site, { "/": [wide], "/health": [{ body: { ready: true } }] })
  await api("service-health-and-readiness")
  const p = await plan({
    target: site, goal: "A guest can reach checkout on a small phone", checks: ["render", "layout"], widths: [390, 1280], screenshots: true,
  })
  storeTest([guest, frozen(p), p.revision])
}

test("a mixed suite leads with the first observation to review and keeps the Android pass separate", { timeout: 90000 }, async (t) => {
  await guestReview(t)
  const result = await suiteRun({
    sites: [{ environment: site }], marks: [...all], app, title: "Spring release candidate for the European customer portal",
  })
  const { page, base, errors, check } = await open(t)
  await page.goto(base + "/#runs/report/" + result.id)
  await page.getByText("1 of 2 targets passed").waitFor()
  const web = card(page, "environment", site)
  const phone = card(page, "android", app.name)
  // The Android target ran first, but the one that needs a person comes first.
  assert.deepEqual(await page.getByRole("article").evaluateAll((all) => all.map((e) => e.id)),
    ["target-environment-" + site, "target-android-" + app.name])
  const contents = page.getByRole("navigation", { name: "Targets in this suite" }).getByRole("listitem")
  assert.match(await contents.nth(0).innerText(), /Review[\s\S]*Website or API · 1 of 2 saved tests passed/)
  assert.match(await contents.nth(1).innerText(), /Passed[\s\S]*Android · 4 of 4 steps passed/)
  assert.deepEqual(await primary(page), ["Review this run"])
  const review = web.getByRole("link", { name: "Review this run" })
  assert.equal(await review.getAttribute("href"), "#runs/" + result.items[1]!.rows.find((r) => r.id === guest)!.run)
  assert.equal(await web.getByText(/Overflow of 258 px/).count(), 1)
  // General reminders give way to the observation they stood for.
  assert.equal(await main(page).getByText(/Review the outstanding evidence|Inspect the flagged/).count(), 0)
  assert.equal(await web.getByRole("link", { name: "Open run", exact: true }).count(), 1)
  await web.getByText("2 runs verified").waitFor()
  await phone.getByText("4 screenshots verified").waitFor()
  assert.equal(await phone.locator(".phone-screen img").count(), 4)
  for (const [area, href] of [[web, "#runs/deployment/" + site], [phone, "#runs/android/" + app.name]] as const) {
    assert.equal(await area.getByRole("link", { name: "Open app tests" }).getAttribute("href"), href)
    assert.equal(await area.getByRole("link", { name: "Deployment history" }).count(), 1)
  }
  await phone.getByText("Build details").click()
  await phone.getByText(/^APK SHA-256 · [a-f0-9]{64}$/).waitFor()
  await phone.getByText("Build details").click()
  for (const name of ["Download summary", "Include evidence", "Recheck evidence", "Remove report"])
    assert(await page.getByRole("button", { name, exact: true }).isVisible(), name)
  for (const name of ["Result JSON", "Markdown handoff", "JUnit XML for CI", "Measure stability"])
    assert(await page.getByRole("link", { name, exact: true }).isVisible(), name)
  await check("mixed")
  const jump = page.getByRole("button", { name: app.name })
  await jump.focus()
  await page.keyboard.press("Enter")
  assert.equal(await page.evaluate(() => document.activeElement?.id), "target-android-" + app.name)

  // Losing one run weakens its site only. The report says what was recorded.
  removeRun(result.items[1]!.rows.find((r) => r.status === "pass")!.run!)
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByText("Originally recorded as review. The evidence available now gives inconclusive.").waitFor()
  await web.getByText("Recorded outcome · pass").waitFor()
  await web.getByText("As recorded. Its evidence could not be verified.").waitFor()
  await web.getByText(/The recorded result is retained/).waitFor()
  assert.equal(await web.getByText(/Review the outstanding evidence/).count(), 0)
  assert.deepEqual(await primary(page), [])
  assert.match(await contents.nth(1).innerText(), /Passed/)
  await check("mixed-lost")
  assert.deepEqual(errors, [])
})

test("one Android report opens on its failed step without repeating its title", { timeout: 60000 }, async (t) => {
  init()
  const first = phoneRun({ marks: [...all], app })
  const second = phoneRun({ marks: ["pass", "fail"], app: { ...app, ...next }, previous: first, reason: "Save stayed disabled for 10 seconds." })
  const { page, base, errors, check } = await open(t)
  await page.goto(base + "/#runs/report/" + second.id)
  await page.getByRole("article", { name: app.title }).waitFor()
  assert.equal(await page.getByRole("heading", { name: app.title }).count(), 1)
  const phone = card(page, "android", app.name)
  assert.deepEqual(await primary(page), ["Open screenshot"])
  assert.equal(await phone.getByRole("link", { name: "Open screenshot", exact: true }).getAttribute("href"),
    "/api/verify/" + second.id + "/journeys/" + app.name + "/images/02.png")
  assert.equal(await phone.getByText("Save stayed disabled for 10 seconds.").count(), 1)
  await phone.getByText("New APK since the earlier result").waitFor()
  await page.getByRole("link", { name: "Compare with previous run" }).waitFor()
  assert.equal(await phone.getByText("Not run after an earlier step stopped the journey.").count(), 2)
  // On a phone the failure is on the first screen, above every image.
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await phone.getByRole("link", { name: "Open screenshot", exact: true }).evaluate((e) => e.getBoundingClientRect().bottom < innerHeight))
  await check("phone")

  rmSync(join(phoneDir(second.id), "02.png"))
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await phone.getByText(/original Android evidence is missing/).waitFor()
  await phone.getByText("As recorded. Its evidence could not be verified.").waitFor()
  assert.equal(await phone.locator("img").count(), 0)
  assert.deepEqual(await primary(page), [])
  await check("phone-lost")

  await page.goto(base + "/#runs/report/" + first.id)
  await page.getByText("4 of 4 steps passed").waitFor()
  assert.deepEqual(await primary(page), [])
  await page.getByRole("button", { name: "Remove report" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove report" }).click()
  await page.waitForURL(/#runs$/)
  assert.deepEqual(errors, [])
})

test("a 24-step journey with long names and a late failure stays readable", { timeout: 60000 }, async (t) => {
  init()
  const steps = Array.from({ length: 24 }, (_, i) => ({ action: "visible" as const, title: i % 2 ? "W".repeat(160) : "Step name " + i }))
  const marks = steps.slice(0, 22).map((_, i) => (i === 21 ? "fail" as const : "pass" as const))
  const { id } = phoneRun({ marks, app: { ...app, steps }, reason: "The control did not appear. ".repeat(12).trim() })
  const { page, base, errors, check } = await open(t)
  await page.goto(base + "/#runs/report/" + id)
  await page.getByText("21 of 24 steps passed").waitFor()
  assert.match(await page.locator(".verify-lead").innerText(), /Failed[\s\S]*22\. W+/)
  // Reading order follows the journey even though the failure leads.
  assert.deepEqual(await page.locator(".phone-proof b").evaluateAll((all) => all.map((e) => parseInt(e.textContent!))), marks.map((_, i) => i + 1))
  await check("long")
  assert.deepEqual(errors, [])
})

test("a blocked target points to its tests, a repeatable pass to a repeat and an interrupted report can be removed", { timeout: 60000 }, async (t) => {
  await sites(t, "shop")
  const { result: blocked } = await execute({ input: suite({ android: "absent" }, { environment: "shop" }) })
  const { result: passed } = await execute({ input: suite({ environment: "shop" }) })
  const { page, base, errors, check } = await open(t)
  await page.goto(base + "/#runs/report/" + blocked.id)
  await page.getByText("1 of 2 targets passed").waitFor()
  assert.deepEqual(await primary(page), ["Open app tests"])
  assert.equal(await card(page, "android", "absent").locator(".btn.primary").getAttribute("href"), "#runs/android/absent")
  await page.getByRole("button", { name: "Run again" }).waitFor()
  await check("blocked")
  await page.goto(base + "/#runs/report/" + passed.id)
  await page.getByText("1 of 1 saved test passed").waitFor()
  assert.deepEqual(await primary(page), ["Run again"])
  await check("passed")
  const active = unfinished(passed, ["running"])
  await page.goto(base + "/#runs/report/" + active.id)
  await page.getByRole("button", { name: "Stop verification" }).waitFor()
  assert.equal(await page.getByRole("button", { name: "Remove report" }).count(), 0)
  active.interrupt()
  await page.getByRole("button", { name: "Remove report" }).waitFor()
  await check("interrupted")
  assert.deepEqual(errors, [])
})

test("the screenshots of a journey open in place and lead from one step to the next", { timeout: 90000 }, async (t) => {
  init()
  const steps = Array.from({ length: 11 }, (_, i) => ({ action: "visible" as const, title: "Screen " + (i + 1) + " shows its content" }))
  const { id } = phoneRun({ marks: [...Array(8).fill("pass"), "fail"], app: { ...app, steps }, reason: "Checkout did not appear." })
  const { page, base, errors, check } = await open(t)
  const image = (n: number) => "/api/verify/" + id + "/journeys/" + app.name + "/images/0" + n + ".png"
  await page.goto(base + "/#runs/report/" + id)
  const list = page.locator(".phone-proof > li")
  await list.first().waitFor()
  assert.equal(await list.count(), 9)
  // What a passed step observed is not repeated under every image.
  assert.equal(await main(page).getByText("Observed control.").count(), 0)
  assert.equal(await list.getByRole("img", { name: "Passed", exact: true }).count(), 8)
  assert.match(await list.last().innerText(), /Failed\s+9\. Screen 9/)
  assert.equal(await page.locator(".verify-row").getByText(/^1[01]\. /).count(), 2)
  await check("gallery")
  // The columns stay wide enough to read, and nothing is squeezed on a phone.
  for (const [width, least] of [[1280, 175], [320, 100]] as const) {
    await page.setViewportSize({ width, height: 800 })
    assert(await list.first().locator("img").evaluate((e, least) => e.getBoundingClientRect().width >= least, least))
    assert(await list.first().locator("div").evaluate((e) => e.getBoundingClientRect().width >= 130))
  }

  const dialog = page.getByRole("dialog")
  const step = async (n: number, outcome: string, reason: string) => {
    await page.getByRole("dialog", { name: "Step " + n + " of 11", exact: true }).waitFor()
    await dialog.getByText(outcome, { exact: true }).waitFor()
    await dialog.getByRole("heading", { name: n + ". Screen " + n + " shows its content" }).waitFor()
    await dialog.getByText(reason).waitFor()
    assert.equal(await dialog.locator("img").getAttribute("src"), image(n))
    assert.equal(await dialog.getByRole("link", { name: "Full size in new tab" }).getAttribute("href"), image(n))
  }
  const second = page.getByRole("link", { name: "Open screenshot of step 2. " })
  await second.focus()
  const before = await page.evaluate(() => scrollY)
  await page.keyboard.press("Enter")
  await step(2, "Passed", "Observed control.")
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), "hidden")
  await page.keyboard.press("ArrowLeft")
  await step(1, "Passed", "Observed control.")
  await page.keyboard.press("ArrowLeft")
  await step(1, "Passed", "Observed control.")
  const forward = dialog.getByRole("button", { name: "Next screenshot" })
  for (let n = 2; n <= 9; n++) await forward.click()
  await step(9, "Failed", "Checkout did not appear.")
  await dialog.getByText("2 later steps without a screenshot. See the report.").waitFor()
  // The last step keeps the focus, so the arrow keys still work from there.
  assert.equal(await forward.getAttribute("aria-disabled"), "true")
  assert(await forward.evaluate((e) => e === document.activeElement))
  await page.keyboard.press("ArrowLeft")
  await step(8, "Passed", "Observed control.")
  // Returning to the window reads the report again without losing the place.
  const again = page.waitForResponse("**/api/verify/" + id)
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await again
  await step(8, "Passed", "Observed control.")
  await fits(page)
  for (const [width, height] of [[1280, 800], [390, 844], [320, 568], [812, 375]] as const) {
    await page.setViewportSize({ width, height })
    for (const name of ["Enlarge screenshot", "Fit screenshot"]) {
      await dialog.getByRole("button", { name }).waitFor()
      await accessible(page)
      // The dialog is the only thing that scrolls, and only up and down.
      assert.deepEqual(await dialog.evaluate((d) => [d.scrollWidth <= d.clientWidth, [...d.querySelectorAll("*")]
        .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY)).length]), [true, 0])
      const box = (await forward.boundingBox())!
      assert(box.y >= 0 && box.y + box.height <= height && box.height >= 40, "Next is in reach at " + width)
      await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, "viewer-" + width + "-" + name.slice(0, 3) + ".png") })
      await dialog.getByRole("button", { name }).click()
    }
  }
  await page.setViewportSize({ width: 320, height: 800 })
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "detached" })
  assert(await second.evaluate((e) => e === document.activeElement))
  // The window was resized above, which can round the position by a pixel.
  assert(Math.abs(await page.evaluate(() => scrollY) - before) <= 2)
  assert(page.url().endsWith("#runs/report/" + id))

  // The failure opens the same viewer. A modified click still opens the file.
  const failure = page.getByRole("link", { name: "Open screenshot", exact: true })
  await failure.click()
  await step(9, "Failed", "Checkout did not appear.")
  await dialog.getByRole("button", { name: "Close" }).click()
  assert(await failure.evaluate((e) => e === document.activeElement))
  const tab = page.context().waitForEvent("page")
  await second.click({ modifiers: ["ControlOrMeta"] })
  const opened = await tab
  await opened.waitForURL("**" + image(2))
  await opened.close()
  assert.equal(await dialog.count(), 0)

  // Evidence that disappears while it is open is never shown as current.
  await second.click()
  await step(2, "Passed", "Observed control.")
  rmSync(join(phoneDir(id), "03.png"))
  await page.route("**" + image(3), (route) => route.fulfill({ status: 400, json: { error: "Missing." } }))
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await dialog.waitFor({ state: "detached" })
  await page.getByText(/original Android evidence is missing/).waitFor()
  assert.equal(await main(page).locator('a[href*="/images/"]').count(), 0)
  assert.equal(await page.locator(".verify-row b").getByText(/^\d+\. Screen/).count(), 11)
  await check("gallery-lost")
  assert.deepEqual(errors, [])
})

test("a screenshot that fails to load leaves its step readable and is not linked", { timeout: 60000 }, async (t) => {
  init()
  const { id } = phoneRun({ marks: [...all], app })
  const { page, base, errors } = await open(t)
  await page.route("**/images/02.png", (route) => route.fulfill({ status: 400, json: { error: "Missing." } }))
  await page.goto(base + "/#runs/report/" + id)
  const row = page.locator(".phone-proof > li").nth(1)
  await row.scrollIntoViewIfNeeded()
  await row.getByText("This screenshot could not be loaded. Recheck the evidence.").waitFor()
  assert.match(await row.innerText(), /2\. Save/)
  assert.equal(await row.getByRole("link").count(), 0)
  await page.getByRole("link", { name: "Open screenshot of step 1. " }).click()
  const dialog = page.getByRole("dialog")
  await page.keyboard.press("ArrowRight")
  await dialog.getByText("This screenshot could not be loaded. Recheck the evidence.").waitFor()
  assert.equal(await dialog.locator("img, a").count(), 0)
  await page.keyboard.press("ArrowRight")
  await dialog.getByRole("heading", { name: "3. Saved note" }).waitFor()
  assert.equal(await dialog.locator("img").count(), 1)
  await page.keyboard.press("Escape")
  await page.unroute("**/images/02.png")
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByRole("link", { name: "Open screenshot of step 2. " }).waitFor()
  assert.deepEqual(errors, [])
})
