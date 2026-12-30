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

test("Runs offers a deployment before the first report and refreshes with the catalog", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(9000)
  const deploy = page.getByRole("link", { name: "Test a deployment" })
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.goto(ui.url + "/#runs")
  await page.getByRole("button", { name: "Try the offline example" }).waitFor()
  await deploy.click()
  await page.getByRole("link", { name: "Add a website environment" }).waitFor()
  await page.getByRole("link", { name: "All runs" }).click()
  await page.getByRole("button", { name: "Try the offline example" }).waitFor()
  saveConfig(configSchema.parse({ environments: { staging: { url: "https://stage.invalid" } } }))
  // An unplanned model test needs review. No browser visit or model call is possible.
  storeTest(["unplanned", { target: "staging", goal: "Review cart", usePi: true }, "unused"])
  await refresh()
  await deploy.waitFor()
  assert.equal(await deploy.getAttribute("href"), "#runs/deployment")
  assert.equal(await page.getByRole("heading", { name: "Recent reports" }).count(), 0)
  const { result } = await execute({
    input: { format: "qa.verify/v1", environment: "staging", title: "Storefront deployment" },
  })
  await refresh()
  const report = page.locator('a[href="#runs/report/' + result.id + '"]')
  await report.waitFor()
  assert.match(await report.innerText(), /Environment · staging · stage.invalid/)
  assert.match(await report.innerText(), /Inconclusive when recorded/)
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
})
