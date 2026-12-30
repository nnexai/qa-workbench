import "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"

test("Results offers a first check before any report and refreshes with the catalog", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(9000)
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.goto(ui.url + "/#runs")
  await page.getByRole("button", { name: "Try the offline example" }).waitFor()
  assert.equal(await page.getByRole("link", { name: "Choose an app" }).getAttribute("href"), "#apps")
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.getByRole("link", { name: "Choose an app" }).click()
  await page.getByRole("link", { name: /add a website environment/i }).waitFor()
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Results" }).click()
  await page.getByRole("button", { name: "Try the offline example" }).waitFor()
  saveConfig(configSchema.parse({ environments: { staging: { url: "https://stage.invalid" } } }))
  // An unplanned model test needs review. No browser visit or model call is possible.
  storeTest(["unplanned", { target: "staging", goal: "Review cart", usePi: true }, "unused"])
  await refresh()
  await page.getByRole("heading", { name: "No results yet" }).waitFor()
  const { result } = await execute({
    input: { format: "qa.verify/v1", environment: "staging", title: "Storefront deployment" },
  })
  await refresh()
  const report = page.locator('a[href="#runs/report/' + result.id + '"]')
  await report.waitFor()
  assert.match(await report.innerText(), /Report · staging · stage.invalid/)
  assert.match(await report.innerText(), /Inconclusive\s+when recorded/)
  await accessible(page)
  await fits(page)
})
