import { release, sites, suite } from "./suite-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { latestRecords } from "../src/verify/records.ts"

test("a phone-sized operator turns on the suite-wide check, reviews its limits and reads the outcome", { timeout: 60000 }, async (t) => {
  const { calls, state } = await sites(t, "shop", "api", "spare")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  async function layout() {
    await page.evaluate(axe.source)
    await accessible(page)
    await fits(page)
    await page.setViewportSize({ width: 320, height: 760 })
  }
  await page.goto(ui.url + "/#runs/suite")
  const option = page.getByRole("checkbox", { name: /Confirm every release before and after the whole suite/ })
  await option.waitFor()
  assert(await option.isDisabled())
  assert.equal(await option.isChecked(), false)
  await page.getByText("Select a release check on a website or API first.").waitFor()
  for (const name of ["shop", "api", "spare"]) await page.getByRole("checkbox", { name: new RegExp("^" + name) }).check()
  for (const name of ["shop", "api"]) {
    const site = page.getByRole("group", { name: "Options for " + name })
    await site.getByLabel("Check the release ID on " + name).check()
    await site.getByLabel("Release endpoint").selectOption("build")
    await site.getByLabel("Expected release ID").fill("rc-2")
  }
  await option.focus()
  await page.keyboard.press("Space")
  assert(await option.isChecked())
  await page.getByText("Covers shop, api.").waitFor()
  // Removing the last release check must not drop the guarantee silently.
  for (const name of ["shop", "api"]) await page.getByLabel("Check the release ID on " + name).uncheck()
  await page.getByText(/turn off the suite-wide check/).waitFor()
  assert(await button("Review suite").isDisabled())
  for (const name of ["shop", "api"]) await page.getByLabel("Check the release ID on " + name).check()
  await layout()
  await button("Review suite").click()
  const plan = page.getByRole("region", { name: "Suite-wide release check" })
  await plan.getByText(/Both release checks must match before any target starts/).waitFor()
  await plan.getByText(/No release check for spare/).waitFor()
  await plan.getByText(/readings at single moments/).waitFor()
  await layout()
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().length, 0)
  // Changing the selection keeps the choice.
  await button("Change selection").click()
  assert(await option.isChecked())
  await button("Review suite").click()

  // The shop moves on after its own turn.
  state.api!.hold = (path) => { if (path === "/health") state.shop!.build = "rc-3" }
  await button("Run in background").click()
  await page.waitForURL(/#runs\/report\//)
  const result = page.getByRole("region", { name: "Suite-wide release check" })
  await result.getByText(/1 of 2 release checks not confirmed after the suite/).waitFor()
  await result.getByText("shop · Not confirmed").waitFor()
  await result.getByText("api · Confirmed").waitFor()
  await page.getByText("2 of 3 targets passed").waitFor()
  await layout()
  await button("Repeat verification").click()
  const dialog = page.getByRole("dialog")
  await dialog.getByText(/must match before any target starts/).waitFor()
  await layout()
  await button("Cancel").click()

  // A loaded selection with an unavailable check cannot be started.
  calls.splice(0)
  await page.goto(ui.url + "/#runs/suite")
  await page.getByLabel("Selection JSON file").setInputFiles({
    name: "suite.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...suite({ environment: "shop", release }, { environment: "gone", release }), releaseWindow: true })),
  })
  await plan.getByText(/Nothing can run\. These release checks are not available · gone/).waitFor()
  assert(await button("Run in background").isDisabled())
  await layout()
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
