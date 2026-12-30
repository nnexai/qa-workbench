import "./support.ts"
import { deploy } from "./stability-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { runPath } from "../src/local.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { planSeries } from "../src/stability/scope.ts"
import { measureSeries } from "../src/stability/series.ts"
import { summarize } from "../src/stability/summary.ts"

const up = { body: { ready: true } }
const down = { status: 503, body: { ready: false } }
// On a phone the second control covers part of the first one.
const map = (phone = "", body = "") => ({
  html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Map</title>
<style>button{position:absolute;top:120px;left:20px;width:120px;height:48px}#zoom{left:220px}@media(max-width:600px){${phone}}</style>
<main><h1>Harbour map</h1><button>Layers</button><button id="zoom">Zoom in</button>${body}</main></html>`,
})
const overlap = map("#zoom{left:80px}")
const unnamed = map("", '<button style="top:220px"><span aria-hidden="true">×</span></button>')

// Page quality is sampled during a recorded journey.
async function record(target: string, name: string, widths = [390]) {
  const p = await plan({
    target, widths, goal: "Check the harbour map", usePi: false, environmentData: false,
    recording: {
      actions: [{ op: "checkpoint", id: "map", state: "visible", selector: "h1" }],
      checkpoints: [{ id: "map", title: "Map heading", expected: "The map heading is visible." }],
    },
  })
  storeTest([name, frozen(p), p.revision])
}
async function measure(environment: string, runs = 2) {
  const request = { environment }
  const series = await measureSeries(request, runs, (await planSeries(request, runs)).stamp)
  return { summary: await summarize(series), hash: "/#runs/stability/results/" + series.attempts.map((a) => a.id).join(",") + "/" + runs }
}
async function app(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } })
  page.setDefaultTimeout(12000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  return { page, base: ui.url, errors }
}
async function layout(page: Page, name: string) {
  await page.evaluate(axe.source)
  await fits(page)
  for (const width of [1320, 320]) {
    await page.setViewportSize({ width, height: 760 })
    await accessible(page)
    if (process.env.QA_SHOTS) await page.screenshot({ path: join(process.env.QA_SHOTS, name + "-" + width + ".png"), fullPage: true })
  }
}
const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { name, exact: true })
const link = (page: Page, name: string | RegExp) => page.getByRole("link", { name, exact: true })
const chips = (page: Page, name: string) =>
  page.getByRole("list", { name: "Results of " + name + " in order" }).getByRole("listitem").allInnerTexts()
const lead = (page: Page) => page.locator(".stability-lead")

test("a repeated warning leads to its observation, and lost evidence takes the claim back", { timeout: 60000 }, async (t) => {
  const { calls, api } = await deploy(t, "eastport", { "/": [overlap], "/health": [up] })
  await record("eastport", "eastport-map", [390, 1280])
  await api("eastport-status")
  const { summary: s, hash } = await measure("eastport")
  assert.deepEqual([s.finding, s.verdict, s.ready], ["review", "review", false])
  const map = s.tests.find((t) => t.name === "eastport-map")!
  assert.deepEqual(map.checks.map((c) => [c.ref, c.differs]), [["quality/overlap@390", false]])
  const run = map.results[0]!.run!
  // The same advice names the command outside the app.
  assert.match(map.next[0]!, new RegExp("^Overlapping controls at 390 px was flagged in every measurement. Open qa show " + run))
  assert.doesNotMatch(map.next.join(" "), /expectation/)

  const { page, base, errors } = await app(t)
  const total = calls.length
  await page.goto(base + hash)
  await heading(page, "Needs a decision").waitFor()
  await heading(page, "Overlapping controls · 390 px").waitFor()
  await lead(page).getByText("Flagged in both runs of eastport-map").waitFor()
  await lead(page).getByText(/intercepted/).waitFor()
  assert.equal(await page.locator("main .btn.primary").count(), 1)
  // Both attempts and their readings are visible without opening anything.
  assert.deepEqual(await chips(page, "eastport-map"), ["1 Review", "2 Review"])
  await link(page, "1 Review").waitFor()
  await link(page, "2 Review").waitFor()
  await layout(page, "repeated")

  const target = "#runs/" + run + "/" + encodeURIComponent("quality/overlap@390")
  assert.equal(await link(page, "run 1").getAttribute("href"), target)
  await link(page, "Review this warning").focus()
  await page.keyboard.press("Enter")
  const finding = page.getByRole("button", { name: /Overlapping controls/, expanded: true })
  await finding.waitFor()
  await page.waitForFunction(() => /Overlapping controls/.test(document.activeElement?.textContent ?? ""))
  assert.equal(new URL(page.url()).hash, target)
  await page.getByText(/check which action fires/).waitFor()
  await page.goBack()

  await link(page, "Open app tests").click()
  await heading(page, "Saved tests").waitFor()
  assert.match(new URL(page.url()).hash, /^#runs\/deployment\/eastport\/eastport-/)
  for (const name of ["eastport-map", "eastport-status"])
    assert(await page.getByRole("checkbox", { name }).isChecked())
  await page.goBack()
  await heading(page, "Needs a decision").waitFor()

  rmSync(runPath(map.results[1]!.run!), { recursive: true })
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await heading(page, "Unconfirmed").waitFor()
  assert.equal(await lead(page).count(), 0)
  // The attempt keeps its place and outcome, but it proves nothing any more.
  assert.deepEqual(await chips(page, "eastport-map"), ["1 Review", "2 Review"])
  await page.getByText(/nothing confirms that this warning repeats/).waitFor()
  await page.getByText("Overlapping controls · 390 px", { exact: true }).click()
  await page.getByText("No reading from run 2").waitFor()
  const main = await page.getByRole("main").innerText()
  assert.doesNotMatch(main, /every run|(both|all 2) runs|Same each time|expectation/)
  await layout(page, "lost")
  assert.equal(calls.length, total)
  assert.deepEqual(errors, [])
})

test("different warnings, a steady failure and a contradiction are not called a repeated warning", { timeout: 90000 }, async (t) => {
  const { page, base, errors } = await app(t)
  await deploy(t, "drifting", { "/": [overlap, unnamed] })
  await record("drifting", "drifting-map")
  const varied = await measure("drifting")
  assert.match(varied.summary.tests[0]!.next[0]!, /not the same in every measurement/)
  await page.goto(base + varied.hash)
  await heading(page, "Needs a decision").waitFor()
  assert.equal(await lead(page).count(), 0)
  // Each warning shows the run that had it and the run that did not.
  assert.equal(await page.locator(".stability-test details[open]").count(), 2)
  await layout(page, "varied")

  // The contradiction comes first and keeps its own advice.
  const mixed = await deploy(t, "mixed", { "/": [overlap], "/health": [up, down] })
  await record("mixed", "mixed-map")
  await mixed.api("mixed-status")
  const unstable = await measure("mixed")
  await page.goto(base + unstable.hash)
  await heading(page, "Unstable").waitFor()
  assert.equal(await lead(page).count(), 0)
  assert.match(await page.locator(".stability-test h3").first().innerText(), /mixed-status/)

  const failing = await deploy(t, "failing", { "/health": [down] })
  await failing.api("failing-status")
  const failed = await measure("failing")
  await page.goto(base + failed.hash)
  await heading(page, "Fails consistently").waitFor()
  await lead(page).getByText("Failed in both runs of failing-status").waitFor()
  await layout(page, "failing")
  await link(page, "Inspect this failure").click()
  await page.waitForURL(/#runs\/[0-9a-f-]{36}\/.+/)
  await page.locator(".finding.expanded").first().waitFor()

  // A failure stays a failure after its evidence is lost, but it no longer
  // shows which check repeated.
  rmSync(runPath(failed.summary.tests[0]!.results[1]!.run!), { recursive: true })
  await page.goto(base + failed.hash)
  await page.getByText("No reading from run 2").first().waitFor({ state: "attached" })
  assert.deepEqual(await chips(page, "failing-status"), ["1 Failed", "2 Failed"])
  assert.equal(await lead(page).count(), 0)
  assert.equal(await page.getByText(/Same each time/).count(), 0)
  assert.deepEqual(errors, [])
})
