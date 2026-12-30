import { temp } from "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Page } from "playwright-core"
import axe from "axe-core"
import { phoneDir } from "../src/android/evidence.ts"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { forget } from "../src/verify/records.ts"
import { next, phoneRun } from "./phone-diff-fixture.ts"
import { accessible, fits } from "./web-checks.ts"

const loaded = (page: Page, count: number) =>
  page.waitForFunction((n) => {
    const all = [...document.querySelectorAll<HTMLImageElement>(".phone-diff-screen img")]
    return all.length === n && all.every((i) => i.complete && i.naturalWidth === 540)
  }, count)
async function checked(page: Page) {
  await page.evaluate(axe.source)
  await fits(page)
  await accessible(page)
}
// Set QA_TEST_SHOTS to keep images for a visual review.
const shot = async (page: Page, name: string, width: number, height: number) => {
  await page.setViewportSize({ width, height })
  await page.screenshot({ path: join(process.env.QA_TEST_SHOTS ?? temp, name + ".png"), fullPage: true })
}

test("a repeat opens at its first changed step and is reviewable by keyboard and on a small screen", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const first = phoneRun({ marks: ["pass", "fail"], boxes: { 0: [[10, 5, 60, 30]] } })
  const second = phoneRun({
    marks: ["pass", "pass", "pass", "pass"], app: next, previous: first, boxes: { 1: [[100, 200, 300, 330]] },
  })

  await page.goto(ui.url + "/#runs/report/" + first.id)
  await page.getByRole("link", { name: "Compare with latest repeat" }).waitFor()
  await page.goto(ui.url + "/#runs/report/" + second.id)
  await page.getByRole("link", { name: "Compare with previous run" }).click()
  await page.getByRole("heading", { name: "First changed step · 2. Save" }).waitFor()
  await loaded(page, 2)
  const panel = page.getByRole("tabpanel")
  assert.match(await panel.innerText(), /Failed before and passes now/)
  const tab = (name: RegExp) => page.getByRole("tab", { name })
  assert.equal(await tab(/2\. Save/).getAttribute("aria-selected"), "true")
  // The clock moved on step 1. That is named and never called a regression.
  await tab(/1\. The list opens.*Only the status bar differs/).waitFor()
  assert.doesNotMatch(await page.locator("main").innerText(), /Regressed/)
  const sources = await page.locator(".phone-diff-screen img").evaluateAll((all) => all.map((i) => new URL((i as HTMLImageElement).src).pathname))
  assert.deepEqual(sources, [first.id, second.id].map((id) => "/api/verify/" + id + "/journeys/notes/images/02.png"))
  await shot(page, "desktop", 1200, 900)
  await checked(page)

  await page.setViewportSize({ width: 1200, height: 900 })
  await page.getByRole("button", { name: "Difference", exact: true }).click()
  await loaded(page, 2)
  await page.locator(".phone-diff-area").waitFor()
  await shot(page, "difference", 1200, 900)
  await accessible(page)
  await page.getByRole("button", { name: "Next change" }).click()
  await panel.getByRole("heading", { name: "3. Saved note" }).waitFor()
  await page.getByText(/Both runs need a verified screenshot/).waitFor()
  await page.getByRole("button", { name: "Side by side" }).click()
  await page.getByText("No screenshot for this step").waitFor()
  await loaded(page, 1)

  await tab(/3\. Saved note/).focus()
  await page.keyboard.press("End")
  assert.equal(await tab(/4\. /).evaluate((e) => e === document.activeElement), true)
  const last = page.getByRole("button", { name: "Next change" })
  assert.equal(await last.getAttribute("aria-disabled"), "true")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowUp")
  assert.equal(await tab(/3\. /).getAttribute("aria-selected"), "true")
  assert.match(page.url(), /step-03$/)
  await page.reload()
  await panel.getByRole("heading", { name: "3. Saved note" }).waitFor()

  await page.setViewportSize({ width: 320, height: 640 })
  await page.getByRole("button", { name: "Previous change" }).click()
  await loaded(page, 2)
  await tab(/3\. /).click()
  await tab(/1\. /).click()
  await panel.getByRole("heading", { name: "1. The list opens" }).waitFor()
  assert.equal(await panel.evaluate((e) => e === document.activeElement && e.getBoundingClientRect().top >= 0), true)
  await loaded(page, 2)
  await page.getByRole("button", { name: "Full size" }).click()
  await checked(page)
  await page.getByRole("button", { name: "Full size" }).click()
  await shot(page, "phone", 320, 640)

  const get = (path: string) => page.evaluate(async (p) => (await fetch("/api/verify/" + p)).status, path)
  // Addresses from before suites had several journeys still work.
  for (const path of ["/phone-diff/02.png", "/images/02.png", "/journeys/notes/phone-diff/02.png"])
    assert.equal(await get(second.id + path), 200, path)
  for (const path of ["/phone-diff/03.png", "/phone-diff/receipt.json", "/phone-diff/..%2f01.png", "/phone-diff/screens/01.png"])
    assert.equal(await get(second.id + path), 400, path)
  assert.equal((await fetch(ui.url + "/api/verify/" + second.id + "/phone-diff")).status, 403)
  assert.deepEqual(errors, [])
})

test("a regression, damaged evidence and a removed report each get a clear state", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(9000)
  const first = phoneRun({ marks: ["pass", "pass", "pass", "pass"] })
  const second = phoneRun({ marks: ["pass", "fail"], app: next, previous: first })
  await page.goto(ui.url + "/#runs/phone-diff/" + second.id)
  await page.locator(".phone-diff-key", { hasText: "Regressed" }).waitFor()
  await page.getByText("2 steps not reached now").waitFor({ timeout: 9000 })
  await loaded(page, 2)
  await checked(page)

  // Damage found by an image request leads to a recheck of the whole pair.
  writeFileSync(join(phoneDir(first.id), "01.png"), "damaged")
  await page.getByRole("tab", { name: /1\. / }).click()
  await page.getByText(/could not be loaded/).waitFor()
  await page.getByRole("tabpanel").getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByRole("heading", { name: "These outcomes cannot be compared" }).waitFor()
  await page.getByText("Screenshot not verified").waitFor()
  assert.doesNotMatch(await page.locator("main").innerText(), /Regressed/)
  await loaded(page, 1)
  await checked(page)
  await shot(page, "unverified", 390, 800)

  forget(first.id)
  await page.getByRole("button", { name: "Recheck evidence" }).first().click()
  await page.getByRole("heading", { name: "No comparison available" }).waitFor()
  await page.getByText(/screenshots were removed/).waitFor()
  assert.equal(await page.locator(".phone-diff-screen").count(), 0)
  await checked(page)

  rmSync(phoneDir(second.id), { recursive: true })
  forget(second.id)
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByRole("alert").getByText("Verification not found.").waitFor()
  await accessible(page)
})

test("a 24-step journey with long names fits and starts at step 1 when only screens changed", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(9000)
  const steps = Array.from({ length: 24 }, (_, i) => ({ action: "visible" as const, title: i % 2 ? "W".repeat(160) : "Step name " + i }))
  const marks = steps.map(() => "pass" as const)
  const first = phoneRun({ marks, app: { steps } })
  const second = phoneRun({ marks, app: { steps }, previous: first, boxes: { 9: [[40, 300, 80, 320]], 20: [[0, 600, 540, 900]] } })
  await page.goto(ui.url + "/#runs/phone-diff/" + second.id)
  await page.getByRole("heading", { name: "No outcome changed. Every step still passes" }).waitFor()
  await page.getByText(/Both runs used the same APK/).waitFor()
  await page.getByText("2 of 24 with a changed outcome or app screen.").waitFor()
  const status = page.getByRole("tabpanel").getByRole("status")
  assert.match(await status.innerText(), /^Step 1 of 24/)
  await page.getByRole("button", { name: "Next change" }).click()
  assert.match(await status.innerText(), /^Step 10 of 24/)
  await page.getByRole("button", { name: "Next change" }).click()
  assert.match(await status.innerText(), /^Step 21 of 24/)
  await loaded(page, 2)
  await checked(page)
  await shot(page, "long", 320, 640)
})
