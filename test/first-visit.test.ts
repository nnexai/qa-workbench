import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"

simulatedPhoneSuite()
delete process.env.QA_WORKBENCH_APK_IMPORT

init()
async function start(t: TestContext) {
  saveConfig(configSchema.parse({ environments: {} }))
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(20_000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const link = (name: string) => page.getByRole("main").getByRole("link", { name, exact: true })
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const at = () => new URL(page.url()).hash
  const open = async (hash: string) => {
    await page.goto("about:blank")
    await page.goto(ui.url + "/" + hash)
  }
  return { page, errors, link, button, at, open }
}

test("every empty page leads to the place where a first app is added", { timeout: 60_000 }, async (t) => {
  const { page, errors, link, button, at, open } = await start(t)
  const address = page.getByLabel("Page or API address")
  await open("#runs")
  await link("Choose an app").click()
  await address.waitFor()
  assert.equal(await page.locator("main .btn.primary").count(), 1)
  await open("#runs/suite")
  await link("Add a website or API").click()
  await address.waitFor()
  assert.equal(at(), "#apps")
  await open("#runs/suite")
  await link("Add an Android app").click()
  await page.getByRole("heading", { name: "Add your first Android app" }).waitFor()
  assert.equal(at(), "#runs/android")
  assert(await page.getByText("npm run android", { exact: true }).isVisible())
  await page.getByText("Use the command line instead").click()
  assert(await button("Look for the app").isVisible())
  assert.equal(await page.getByLabel("APK file").count(), 0)
  assert.deepEqual(errors, [])
})

test("the Android section offers a file only when this server accepts one", { timeout: 60_000 }, async (t) => {
  const before = process.env.QA_WORKBENCH_APK_IMPORT
  process.env.QA_WORKBENCH_APK_IMPORT = "1"
  t.after(() => {
    if (before === undefined) delete process.env.QA_WORKBENCH_APK_IMPORT
    else process.env.QA_WORKBENCH_APK_IMPORT = before
  })
  const { page, errors, button, open } = await start(t)
  await open("#apps")
  const file = page.getByLabel("APK file")
  await page.getByText("Choose an APK", { exact: true }).waitFor()
  assert.equal(await page.getByText("npm run android").count(), 0)
  // The address stays the only primary action until someone asks for more.
  assert(!(await file.isVisible()))
  await page.getByText("Choose an APK", { exact: true }).click()
  await file.waitFor()
  assert.equal(await button("Look for the app").count(), 0)
  assert.deepEqual(errors, [])
})

test("two pages of one site become one app whose results lead back to it", { timeout: 120_000 }, async (t) => {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end('<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width">' +
      '<main><h1>Shop</h1><p>Open today</p><button style="min-height:44px">Browse</button></main></html>')
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const url = "http://127.0.0.1:" + (site.address() as { port: number }).port
  const { page, errors, link, button, at, open } = await start(t)
  const review = async (path: string) => {
    await page.getByLabel("Page or API address").fill(url + path)
    await button("Review test").click()
    await button("Save and run").waitFor()
  }
  const settled = async () => {
    await page.evaluate(axe.source)
    await accessible(page)
    await fits(page)
    await page.setViewportSize({ width: 390, height: 844 })
  }

  await open("#apps")
  await review("/")
  assert.deepEqual(calls, [])
  await button("Save and run").click()
  await link("Open app tests").waitFor()
  await page.getByRole("banner").getByRole("link", { name: "Apps", exact: true }).click()
  await review("/delivery")
  await page.getByRole("radio", { name: /^Add to / }).click()
  await page.getByLabel("Test name").waitFor()
  await button("Save only").click()
  await page.getByText("Open the app to run all its tests together.").waitFor()
  await settled()
  await page.getByRole("link", { name: /^Open all .* tests$/ }).click()

  await page.getByText("2 of 2 selected").waitFor()
  const app = at()
  const name = app.split("/").at(-1)!
  calls.length = 0
  await button("Run checks").click()
  await page.getByText("2 of 2 saved tests passed").first().waitFor()
  assert.deepEqual([...new Set(calls)].sort(), ["GET /", "GET /delivery"])
  await settled()
  const small = await page.locator(".verification-back, .verify-open > a")
    .evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().height < 24).map((el) => el.textContent))
  assert.deepEqual(small, [])

  // A report does not narrow the selection when it leads back to the app.
  await link("Open app tests").click()
  await page.getByText("2 of 2 selected").waitFor()
  await link("Results").click()
  const heading = page.getByRole("heading", { name: "Results for " + name, exact: true })
  await heading.waitFor()
  assert.equal(at(), "#runs/site/" + name)
  await page.locator(".result-link").first().click()
  await link("Open run").first().click()
  await page.getByText("One run in").waitFor()
  await link("All results").click()
  await heading.waitFor()
  assert.equal(at(), "#runs/site/" + name)
  await link("Open app").click()
  await page.getByText("2 of 2 selected").waitFor()
  assert.equal(at(), app)
  assert.deepEqual(errors, [])
})
