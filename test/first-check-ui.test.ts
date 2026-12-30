import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { cases, config, dataDir, getRun, init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { latestRecords } from "../src/verify/records.ts"
import { accessible, fits } from "./web-checks.ts"

init()
async function fixture(t: TestContext) {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.headers.cookie || req.headers.authorization) return res.writeHead(403).end()
    if (req.url === "/status.json") {
      res.setHeader("Content-Type", "application/json")
      return res.end('{"version":"1"}')
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end(
      '<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width">' +
        '<main><h1>Shop</h1><p>Open today</p><button style="min-height:44px">Browse</button></main>',
    )
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.setDefaultTimeout(9000)
  const button = (name: string | RegExp) => page.getByRole("button", { name })
  const heading = (name: string) => page.getByRole("heading", { name, exact: true })
  const start = async (path: string, kind?: string) => {
    await page.goto(ui.url + "/#runs/test-url")
    await page.getByLabel("Address").fill(host + path)
    if (kind) await page.getByRole("radio", { name: kind }).check()
  }
  const host = "127.0.0.1:" + (site.address() as { port: number }).port
  return { page, base: ui.url, host, calls, errors, button, heading, start }
}

test("a keyboard user goes from an empty library to a verified page report and a reusable test", { timeout: 60000 }, async (t) => {
  const { page, base, host, calls, errors, button, heading } = await fixture(t)
  await page.goto(base + "/#saved")
  await page.getByRole("link", { name: "Test a URL" }).waitFor()
  await page.goto(base + "/#runs/deployment")
  await page.evaluate(axe.source)
  const entry = page.getByRole("textbox", { name: "Page or API address" })
  await entry.waitFor()
  await accessible(page)
  await entry.fill(host + "/?campaign=canary")
  await entry.press("Enter")
  const address = page.getByLabel("Address", { exact: true })
  await address.waitFor()
  assert.equal(new URL(page.url()).hash, "#runs/test-url")
  assert(!page.url().includes("canary"))
  assert.equal(await address.inputValue(), host + "/?campaign=canary")
  await page.getByRole("alert").getByText(/query string/).waitFor()
  assert.equal(await address.getAttribute("aria-invalid"), "true")
  await accessible(page)
  await button("Remove it").press("Enter")
  assert.equal(await address.inputValue(), host + "/")
  await fits(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await address.press("Enter")
  await heading("Review test").waitFor()
  assert(await heading("Review test").evaluate((e) => e === document.activeElement))
  await page.getByText("http://" + host + "/", { exact: true }).waitFor()
  await page.getByText("At phone 390 px and desktop 1280 px, one fresh visit each").waitFor()
  await page.getByText(/does not show that sign-in, checkout or any other user journey works/).waitFor()
  await accessible(page)
  await fits(page)
  assert.deepEqual(calls, [])
  assert.deepEqual([cases(), Object.keys(config().environments)], [[], []])
  const site = page.getByLabel("App name")
  await site.fill("Bad Name")
  await site.press("Enter")
  await page.getByRole("alert").getByText(/lowercase/).waitFor()
  assert(await site.evaluate((e) => e === document.activeElement))
  await site.fill("shop")
  await page.getByLabel("Test name").fill("shop-front")
  await button("Save and run").press("Enter")
  await page.waitForURL(/#runs\/report\//)
  const { verified } = await open(page.url().split("/").at(-1)!, true)
  assert.equal(verified?.result.verdict, "pass", JSON.stringify(verified?.result.items))
  const run = getRun(verified!.result.items[0]!.rows[0]!.run!)
  assert.deepEqual([run.plan.widths, run.plan.models, run.plan.account, run.plan.effect], [[390, 1280], {}, undefined, "inspect"])
  assert.deepEqual(calls, ["GET /", "GET /"])
  // The saved pair is an ordinary deployment test from here on.
  await page.goto(base + "/#runs/deployment/shop")
  await page.getByRole("checkbox", { name: "shop-front" }).waitFor()
  await button("Run checks").click()
  await page.waitForURL(/#runs\/report\//)
  assert.equal((await open(page.url().split("/").at(-1)!, true)).verified?.result.ready, true)
  assert.equal(calls.length, 4)
  assert.deepEqual(errors, [])
})

test("collisions, a busy runner and lost replies keep one saved test with a clear next step", { timeout: 60000 }, async (t) => {
  const { page, base, host, calls, errors, button, heading, start } = await fixture(t)
  const prior = { tests: cases().length, reports: latestRecords().length }
  const added = () => [cases().length - prior.tests, latestRecords().length - prior.reports]
  saveConfig(configSchema.parse({ environments: { api: { url: "http://" + host + "/status.json" } } }))
  await start("/status.json", "JSON endpoint")
  await page.evaluate(axe.source)
  await accessible(page)
  const status = page.getByLabel("HTTP status")
  await status.fill("404")
  assert.equal(await page.getByLabel("Response body").isDisabled(), true)
  await status.fill("200")
  await page.getByLabel(/Required field/).fill("version")
  await button("Review test").click()
  await page.getByRole("alert").getByText(/Start the required field/).waitFor()
  await page.getByLabel(/Required field/).fill("/version")
  await button("Review test").click()
  await heading("Review test").waitFor()
  assert(await page.getByRole("radio", { name: "New app" }).isChecked())
  await page.getByLabel("App name").fill("api")
  await button("Save only").click()
  await page.getByRole("alert").getByText(/already in use/).waitFor()
  assert.deepEqual(added(), [0, 0])
  await button(/^Use site-/).click()
  // Choosing the existing site is a separate review with the same expectations.
  // Keep the new selection visible and saving disabled while the response is pending.
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/first-check/review", async (route) => {
    await pending
    await route.abort()
  }, { times: 1 })
  const existing = page.getByRole("radio", { name: "Use api" })
  try {
    await existing.check()
    assert(await existing.isChecked())
    assert(await button("Save and run").isDisabled())
  } finally {
    release()
  }
  await page.getByRole("alert").getByText(/did not answer/).waitFor()
  assert(await page.getByRole("radio", { name: "New app" }).isChecked())
  assert.deepEqual(added(), [0, 0])
  await existing.check()
  await page.getByLabel("App name").waitFor({ state: "hidden" })
  await page.getByLabel("Test name").fill("api-status")
  await accessible(page)
  await fits(page)
  const busy = join(dataDir, "active.json")
  writeFileSync(busy, JSON.stringify({ id: "other", pid: process.pid }))
  await button("Save and run").click()
  await heading("Your test is saved").waitFor()
  await page.getByText(/Another run is in progress/).waitFor()
  await accessible(page)
  await fits(page)
  rmSync(busy)
  assert.deepEqual(calls, [])
  // The start succeeds but its reply never arrives. Trying again must find it.
  await page.route("**/api/first-check/start", async (route) => {
    await route.fetch()
    await route.abort()
  }, { times: 1 })
  await button("Run saved test").click()
  await page.getByRole("alert").getByText(/did not answer/).waitFor()
  await button("Run saved test").click()
  await page.waitForURL(/#runs\/report\//)
  assert.equal((await open(page.url().split("/").at(-1)!, true)).verified?.result.ready, true)
  assert.deepEqual(calls, ["GET /status.json"])
  assert.deepEqual(added(), [1, 1])

  // A lost save is looked up, never repeated.
  await start("/", "Web page")
  await button("Review test").click()
  await page.getByRole("radio", { name: "New app" }).check()
  await page.getByLabel("App name").waitFor()
  let saves = 0
  await page.route("**/api/first-check/run", async (route) => {
    saves++
    await route.fetch()
    await route.abort()
  })
  await page.route("**/api/first-check/find", (route) => route.abort(), { times: 1 })
  await button("Save and run").click()
  await page.getByRole("alert").getByText(/may already be saved/).waitFor()
  assert.equal(await button("Save and run").count(), 0)
  await button("Check what was saved").click()
  await heading("Your test is saved and has a report").waitFor()
  await accessible(page)
  await fits(page)
  await page.getByRole("link", { name: "Open report" }).click()
  await page.waitForURL(/#runs\/report\//)
  await open(page.url().split("/").at(-1)!, true)
  assert.deepEqual([saves, ...added()], [1, 2, 2])

  // A request that never reached the app leaves nothing behind.
  await page.unrouteAll()
  await start("/new")
  await button("Review test").click()
  await page.getByRole("radio", { name: "New app" }).check()
  await page.getByLabel("App name").waitFor()
  await page.route("**/api/first-check/run", (route) => route.abort())
  await button("Save and run").click()
  await page.getByRole("alert").getByText(/no test was saved/).waitFor()
  assert.deepEqual(added(), [2, 2])
  assert.equal(calls.length, 3)
  await page.goto(base + "/#runs/deployment")
  assert.deepEqual(errors, [])
})

test("Apps goes directly from an address to a local review and forgets it on exit", async (t) => {
  const { page, base, host, calls, errors, heading } = await fixture(t)
  const before = [cases(), config().environments, latestRecords()]
  let reviews = 0
  page.on("request", (r) => { if (r.url().endsWith("/api/first-check/review")) reviews++ })
  await page.goto(base + "/#apps")
  const form = page.getByRole("form", { name: "Test a URL" })
  await form.waitFor()
  const review = form.getByRole("button", { name: "Review test" })
  assert(await review.isDisabled())
  await form.getByLabel("Test type").selectOption("json")
  await form.getByLabel("Page or API address").fill(host + "/status.json")
  for (const width of [320, 390, 812, 1280]) {
    await page.setViewportSize({ width, height: 760 })
    const [url, type, submit] = await form.locator("input, select, button").evaluateAll((els) =>
      els.map((el) => { const { top, bottom } = el.getBoundingClientRect(); return { top, bottom } }))
    assert.equal(type!.top, submit!.top)
    assert.equal(type!.bottom, submit!.bottom)
    if (width > 640) assert.equal(url!.top, type!.top)
    else assert(url!.bottom < type!.top)
  }
  await review.click()
  await heading("Review test").waitFor()
  await page.getByText("Guest request · one GET").waitFor()
  await page.getByText("http://" + host + "/status.json", { exact: true }).waitFor()
  assert.equal(reviews, 1)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  assert.equal(await page.getByLabel("Address", { exact: true }).inputValue(), host + "/status.json")
  assert(await page.getByRole("radio", { name: /JSON/ }).isChecked())
  await page.getByRole("link", { name: "All apps" }).click()
  await form.waitFor()
  await page.goBack()
  await page.waitForURL(/#runs\/test-url$/)
  assert.equal(await page.getByLabel("Address", { exact: true }).inputValue(), "")
  assert.equal(reviews, 1)
  assert.deepEqual(calls, [])
  assert.deepEqual([cases(), config().environments, latestRecords()], before)
  assert.deepEqual(errors, [])
})
