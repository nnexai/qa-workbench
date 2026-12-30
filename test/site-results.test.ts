import { sites } from "./suite-fixture.ts"
import { hours, phone, report, running } from "./reports-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { editCollection, organize } from "../src/collections.ts"
import { config, loadCase, saveConfig } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"

test("Results for one site hold its runs and reports and keep that scope until someone leaves it", { timeout: 90000 }, async (t) => {
  const { state } = await sites(t, "shop", "shop-admin", "docs", "first-launch")
  const single = async (name: string) => (await start(await plan(loadCase(name + "-health").request)).done).id
  const verify = async (input: object) => (await execute({ input: { format: "qa.verify/v1", ...input } })).result
  state.docs!.healthy = false
  const suite = await verify({ title: "Release 7", deployments: ["shop", "docs"].map((environment) => ({ environment })) })
  const own = await verify({ title: "Nightly", environment: "shop" })
  const alone = await single("shop")
  const pinned = await single("shop")
  editMarker({ id: pinned, title: "Baseline", pinned: true })
  // These only mention the site. A search for shop finds every one of them.
  const near = await single("shop-admin")
  editMarker({ id: near, title: "Compare with shop", pinned: true })
  const wrong = report({ title: "shop", ago: 2 * hours, sites: [{ id: "shop-admin", checks: { health: "pass" } }] })
  // This Android journey has the same name as a site.
  const journey = phone({ ago: 2 * hours, version: "1.0", passes: true })
  // A collection names no site, so its runs say which ones it covered.
  editCollection({ op: "create", id: "health", title: "Health", description: "" })
  for (const name of ["shop", "docs"]) organize({ test: name + "-health" }, ["health"])
  const collected = await verify({ title: "Every health check", collections: ["health"] })
  const gone = report({ title: "Last visit", ago: 3 * hours, sites: [{ id: "retired", checks: { health: "pass" } }] })
  const live = running({ title: "Release 8", ago: 0, sites: [{ id: "docs", checks: {} }, { id: "shop", checks: {} }] })

  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const results = page.getByRole("region", { name: "Results" })
  const rows = results.locator(".result-link")
  const row = (id: string) => results.locator('.result-link[href$="' + id + '"]')
  const listed = () => rows.evaluateAll((all) => all.map((a) => a.getAttribute("href")!.split("/").at(-1)!).sort())
  const link = (name: string) => page.getByRole("link", { name, exact: true })
  const button = (name: string | RegExp) => results.getByRole("button", { name })
  const heading = (name: string) => page.getByRole("heading", { name, exact: true, level: 1 }).waitFor()
  const picker = results.getByLabel("App, result type or collection")
  const at = (hash: string) => page.waitForURL(ui.url + "/" + hash)
  const mine = [suite.id, own.id, alone, pinned, collected.id, live.id].sort()
  const every = [...mine, near, wrong, journey, gone].sort()

  await page.goto(ui.url + "/#runs/deployment/shop")
  const nav = page.getByRole("navigation", { name: "Environment" })
  assert.deepEqual(await nav.getByRole("link").allInnerTexts(), ["Results", "Compare deployments", "Test setup"])
  await page.evaluate(axe.source)
  await fits(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await nav.getByRole("link", { name: "Results" }).click()
  await at("#runs/site/shop")
  await heading("Results for shop")
  await rows.first().waitFor()
  assert.deepEqual(await listed(), mine)
  assert.equal(await picker.inputValue(), "site:shop")
  await results.getByText("6 results.").waitFor()
  // A suite answers for more than this site, and its status is not the site's.
  assert.match(await row(suite.id).innerText(), /Failed when recorded[\s\S]*Suite report · shop passed · also covers docs/)
  assert.equal(await row(suite.id).locator(".result-note").innerText(), "docs failed")
  assert.match(await row(live.id).innerText(), /Running[\s\S]*Suite report · also covers docs/)
  assert.doesNotMatch(await row(own.id).innerText(), /also covers/)
  const matching = results.getByRole("list", { name: "Matching runs in Every health check" }).getByRole("link")
  assert.equal(await matching.count(), 1)
  assert.match(await matching.innerText(), /shop/)
  await button("All 2 runs in Every health check").waitFor()
  assert.equal(await results.locator(".result-runs").count(), 1)
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 390, height: 844 })

  // The other filters work inside the site and never widen it.
  await button("Pinned 1").click()
  assert.deepEqual(await listed(), [pinned])
  await button("Active 1").click()
  assert.deepEqual(await listed(), [live.id])
  await button("Passed").click()
  await results.getByLabel("Search results").fill("nightly")
  assert.deepEqual(await listed(), [own.id])
  await results.getByText("1 of 6 results.").waitFor()

  // Every way back keeps the site and its filters.
  await rows.first().click()
  await at("#runs/report/" + own.id)
  await link("All results").click()
  await at("#runs/site/shop")
  assert.deepEqual(await listed(), [own.id])
  await rows.first().click()
  await at("#runs/report/" + own.id)
  await page.goBack()
  await heading("Results for shop")
  assert.deepEqual(await listed(), [own.id])
  await button("Clear filters").click()
  assert.deepEqual(await listed(), mine)
  assert(await picker.evaluate((e) => e === document.activeElement))
  await row(alone).click()
  await at("#runs/" + alone)
  await link("All results").click()
  await at("#runs/site/shop")
  await rows.first().waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("href")), "#runs/" + alone)
  await link("Compare deployments").click()
  await at("#runs/history/environment/shop")
  await heading("Deployment history")
  await link("All results").click()
  await heading("Results for shop")
  await page.reload()
  await rows.first().waitFor()
  assert.deepEqual(await listed(), mine)

  // One click leads to the app, and Results in the header means all sites.
  await link("Open app").click()
  await heading("shop")
  await page.goBack()
  await heading("Results for shop")
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Results" }).click()
  await at("#runs")
  await heading("Results")
  assert.deepEqual(await listed(), every)
  assert.equal(await picker.inputValue(), "")
  await page.goBack()
  await heading("Results for shop")
  await link("Open app").click()
  await heading("shop")
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Results" }).click()
  await heading("Results")
  assert.equal(await link("Deployment history").getAttribute("href"), "#runs/history")

  // Choosing sites here is a filter, so Back does not step through choices.
  const steps = await page.evaluate(() => history.length)
  assert.deepEqual(await picker.locator('optgroup[label="Websites and APIs"] option').allInnerTexts(), ["docs", "retired", "shop", "shop-admin"])
  await results.getByLabel("Search results").fill("health")
  await picker.focus()
  await picker.selectOption("site:docs")
  await at("#runs/site/docs")
  assert(await picker.evaluate((e) => e === document.activeElement))
  assert.deepEqual(await listed(), [suite.id, collected.id].sort())
  assert.match(await row(suite.id).innerText(), /docs failed · also covers shop/)
  await button("Show all results").click()
  await at("#runs")
  assert.equal(await results.getByLabel("Search results").inputValue(), "health")
  await button("Clear filters").click()
  assert.deepEqual(await listed(), every)
  await picker.selectOption("site:retired")
  assert.deepEqual(await listed(), [gone])
  assert.equal(await link("Open app").count(), 0)
  await picker.selectOption("android")
  await at("#runs")
  assert.deepEqual(await listed(), [journey])
  await picker.selectOption("collection:health")
  await row(collected.id).waitFor()
  assert.equal(await page.evaluate(() => history.length), steps)
  await page.goBack()
  await heading("shop")

  // A site without results says so. An address can name any site.
  await page.goto(ui.url + "/#runs/site/first-launch")
  await results.getByText("No results for first-launch yet.").waitFor()
  await page.evaluate(axe.source)
  assert.equal(await picker.inputValue(), "site:first-launch")
  await accessible(page)
  const long = "a-long-regional-environment-name-for-this-test-x"
  saveConfig({ ...config(), environments: { ...config().environments, [long]: config().environments.shop! } })
  await page.goto(ui.url + "/#runs/site/" + long)
  await page.reload()
  await link("Open app").waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  assert.deepEqual(errors, [])
})
