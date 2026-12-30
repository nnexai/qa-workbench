import { saveCheck, sites, suite } from "./suite-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { latestRecords } from "../src/verify/records.ts"

async function open(t: TestContext) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 }, acceptDownloads: true })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true })
  async function layout() {
    await page.evaluate(axe.source)
    await page.setViewportSize({ width: 320, height: 760 })
    await accessible(page)
    await fits(page)
    await accessible(page)
    await page.setViewportSize({ width: 320, height: 760 })
  }
  const load = (value: unknown) => page.getByLabel("Selection JSON file").setInputFiles({
    name: "suite.json", mimeType: "application/json",
    buffer: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)),
  })
  return { page, base: ui.url, button, layout, load, errors }
}

test("a suite is assembled by keyboard and touch sizes, reviewed, downloaded and run once", { timeout: 60000 }, async (t) => {
  const { calls } = await sites(t, "shop", "api", "spare")
  await saveCheck("api", "api-extra")
  const { page, base, button, layout, errors } = await open(t)
  await page.goto(base + "/#runs/deployment")
  await page.getByRole("link", { name: "build a release suite" }).click()
  await page.getByText("Select an Android app or a website to begin.").waitFor()
  const review = button("Review suite")
  assert(await review.isDisabled())
  // Nothing starts selected.
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 0)
  assert(await page.getByRole("radio", { name: "No Android app" }).isChecked())
  await layout()
  await page.getByRole("checkbox", { name: /^shop/ }).focus()
  await page.keyboard.press("Space")
  await page.getByRole("checkbox", { name: /^api/ }).check()
  const shop = page.getByRole("group", { name: "Options for shop" })
  const api = page.getByRole("group", { name: "Options for api" })
  await api.getByText("2 of 2 tests selected").click()
  await api.getByRole("button", { name: "Clear" }).click()
  await page.getByText("Select at least one test for api.").waitFor()
  assert(await review.isDisabled())
  await api.getByRole("checkbox", { name: /api-health/ }).check()
  await api.getByText("Only these tests count for this site.").waitFor()
  await shop.getByLabel("Check the release ID on shop").check()
  await page.getByText("Enter the expected release ID for shop.").waitFor()
  await shop.getByLabel("Release endpoint").selectOption("build")
  await shop.getByLabel("Expected release ID").fill("rc-2")
  // A second release check starts from the first ID and can be aligned later.
  await api.getByLabel("Check the release ID on api").check()
  assert.equal(await api.getByLabel("Expected release ID").inputValue(), "rc-2")
  await api.getByLabel("Release endpoint").selectOption("build")
  await api.getByLabel("Expected release ID").fill("rc-1")
  await shop.getByRole("button", { name: "Use rc-2 for every release check" }).click()
  assert.equal(await api.getByLabel("Expected release ID").inputValue(), "rc-2")
  await page.getByLabel(/Report title/).fill("Release 2")
  await layout()
  await review.click()
  await page.getByRole("heading", { name: "Review release suite" }).waitFor()
  assert(await page.getByRole("heading", { name: "Review release suite" }).evaluate((h) => h === document.activeElement))
  const targets = page.getByLabel("Targets in order").getByRole("listitem")
  assert.equal(await targets.count(), 2)
  assert.match(await targets.nth(0).innerText(), /1 · Website or API · shop[\s\S]*Confirm rc-2 at build \/version[\s\S]*shop-health/)
  assert.match(await targets.nth(1).innerText(), /api-health/)
  assert.doesNotMatch(await targets.nth(1).innerText(), /api-extra/)
  await layout()
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().length, 0)
  const downloading = page.waitForEvent("download")
  await button("Download selection").click()
  const download = await downloading
  assert.equal(download.suggestedFilename(), "qa-suite.json")
  const saved = JSON.parse(readFileSync(await download.path(), "utf8"))
  const release = { source: "build", path: "/version", expected: "rc-2" }
  assert.deepEqual(saved, {
    ...suite({ environment: "shop", release }, { environment: "api", tests: ["api-health"], release }), title: "Release 2",
  })
  // The file reproduces exactly the scope and stamp under review.
  const { stamp } = await previewVerification(saved)
  assert((await page.locator("aside code").allTextContents()).some((text) => text.includes("--expect " + stamp)))
  await button("Run in background").click()
  await page.waitForURL(/#runs\/report\//)
  await page.getByText("2 of 2 targets passed").waitFor()
  assert.deepEqual(calls, ["shop /build", "shop /health", "shop /build", "api /build", "api /health", "api /build"])
  await layout()
  await page.getByRole("link", { name: "All runs" }).click()
  await page.getByText("Release suite · shop, api").waitFor()
  assert.deepEqual(errors, [])
})

test("a loaded file keeps its unknown targets, blocks a pass and never drops a gap silently", { timeout: 60000 }, async (t) => {
  const { calls } = await sites(t, "shop", "api")
  // Saved without a plan, so it needs review and cannot run unattended.
  const { storeTest } = await import("../src/collections.ts")
  storeTest(["shop-draft", { target: "shop", goal: "Review cart", usePi: true }, "unused"])
  const { page, base, button, layout, load, errors } = await open(t)
  const earlier = latestRecords().length
  await page.goto(base + "/#runs/suite")
  await button("Load selection").waitFor()
  const alert = page.getByRole("alert")
  await load("not json")
  await alert.getByText("Choose a release suite saved as JSON.").waitFor()
  await load({ format: "qa.verify/v1", projects: [{ project: "repo" }] })
  await alert.getByText(/no deployments list/).waitFor()
  await load(suite({ environment: "shop" }, { environment: "shop" }))
  await alert.getByText(/each environment once/).waitFor()
  await load(suite({ environment: "shop" }, { environment: "gone", tests: ["gone-test"] }, { android: "absent" }))
  const targets = page.getByLabel("Targets in order").getByRole("listitem")
  await targets.nth(2).waitFor()
  assert.match(await targets.nth(0).innerText(), /1 · Android · absent[\s\S]*Register an Android journey/)
  assert.match(await targets.nth(2).innerText(), /gone/)
  await page.getByText(/3 targets cannot pass as selected/).waitFor()
  await layout()
  // Narrowing to ready tests is an explicit choice that shows in the scope.
  await button("Use only the 1 ready test on shop").click()
  await page.getByText(/1 of 2 selected/).waitFor()
  await page.getByText(/2 targets cannot pass as selected/).waitFor()
  await button("Change selection").click()
  assert(await page.getByRole("checkbox", { name: /^gone.*Not configured/ }).isChecked())
  assert(await page.getByRole("radio", { name: /^absent/ }).isChecked())
  await page.getByRole("group", { name: "Options for shop" }).getByText("1 of 2 tests selected").waitFor()
  await layout()
  await button("Review suite").click()
  // An approval that went stale starts nothing until it is reviewed again.
  await targets.nth(2).waitFor()
  await saveCheck("shop", "shop-health", "Still healthy")
  await button("Run in background").click()
  await alert.getByText(/changed/).waitFor()
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().length, earlier)
  await button("Refresh preview").click()
  await button("Refresh preview").waitFor({ state: "detached" })
  await button("Run in background").click()
  await page.waitForURL(/#runs\/report\//)
  await page.getByText("1 of 3 targets passed").waitFor()
  assert.deepEqual(calls, ["shop /health"])
  const contents = page.getByRole("navigation", { name: "Targets in this suite" })
  assert.equal(await contents.getByRole("listitem").count(), 3)
  await contents.getByRole("button", { name: "shop" }).click()
  assert.equal(await page.evaluate(() => document.activeElement?.id), "target-environment-shop")
  await layout()
  await button("Repeat verification").click()
  const dialog = page.getByRole("dialog")
  await dialog.getByText(/Register an Android journey/).waitFor()
  await dialog.getByText(/shop-health/).waitFor()
  assert.deepEqual(errors, [])
})
