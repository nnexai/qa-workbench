import "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { editCollection, getCollection, storeTest } from "../src/collections.ts"
import { caseHistory } from "../src/case-history.ts"
import { cases, config, loadCase, saveConfig } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { frozen, plan } from "../src/plan.ts"
import { history, start } from "../src/run.ts"
import { team, workbench } from "./deployment-fixture.ts"

const long = "checkout-keeps-the-basket-after-a-failed-payment"
const goal =
  "When a card payment is declined, the shopper returns to the basket with every item, quantity, gift note and discount code still in place.\n\nAcceptance criteria\n- The basket keeps its quantities\n- A message explains how to pay another way"

async function save(name: string, request: object) {
  const p = await plan({ usePi: false, environmentData: false, ...request })
  storeTest([name, frozen(p), p.revision])
}
async function run(name: string) {
  return start(await plan(loadCase(name).request), { saved: name }).done
}
async function library(t: TestContext, width = 1280) {
  const { page, go, errors } = await workbench(t, width)
  await go("saved")
  await page.getByRole("heading", { name: "Saved tests", exact: true }).waitFor()
  await page.evaluate(axe.source)
  return {
    page, go, errors,
    app: (name: string) => page.getByRole("region", { name, exact: true }),
    row: (name: string) => page.locator("article").filter({ has: page.getByRole("button", { name, exact: true }) }),
    names: () => page.locator("article h3").allInnerTexts(),
    show: page.getByLabel("Filter saved tests"),
    search: page.getByRole("searchbox", { name: "Search saved tests" }),
  }
}
// Every control in the list must be on screen and large enough to tap.
async function tappable(page: Page, width: number, height: number) {
  const boxes = await page.locator(".library :is(a, button, select)").evaluateAll((all) =>
    all.filter((e) => !e.closest("p")).map((e) => {
      const { left, right, height } = (e.closest("h3")?.parentElement ?? e).getBoundingClientRect()
      return { name: e.textContent, left, right, height }
    }))
  for (const b of boxes) assert(b.left >= 0 && b.right <= width && b.height >= height, JSON.stringify(b))
}

test("tests are found by app, state and kind, then run together or reused", { timeout: 60000 }, async (t) => {
  const { state, calls } = await team(t)
  await save(long, { target: "storefront", goal, checks: ["render"], widths: [320, 390, 768, 1280] })
  await save("opening", { target: "control", goal: "The opening screen renders", checks: ["render"], widths: [320] })
  state.stock = false
  const [healthy, failed] = [await run("service-health"), await run("stock-available")]
  const contacted = calls.length
  const { page, go, errors, app, row, names, show, search } = await library(t)

  // Apps come first and built-in examples have no page to run together.
  assert.deepEqual(await page.locator(".library-app h2").allInnerTexts(), ["catalog", "storefront", "control"])
  assert.equal(await app("control").getByRole("link").count(), 0)
  assert.match(await app("control").innerText(), /Built-in example · 1 test/)
  const together = app("storefront").getByRole("link", { name: "Run together on storefront" })
  assert.equal(await together.getAttribute("href"), "#runs/deployment/storefront")
  assert.equal(await page.getByRole("button", { name: "Test a requirement", exact: true }).count(), 1)

  // Each row says what a rerun uses and what was last measured.
  assert.match(await row("service-health").innerText(), /API · No browser\s+Latest run of service-health:\s+Passed/)
  assert.match(await row("home-page").innerText(), /Browser · 390 \/ 1280 px\s+Not run yet/)
  assert.match(await row("gift-card-review").innerText(), /Uses a model/)
  const result = page.getByRole("link", { name: /^Latest run of stock-available: Failed/ })
  assert.equal(await result.getAttribute("href"), "#runs/" + failed.id)

  await show.selectOption("attention")
  assert.deepEqual(await names(), ["stock-available"])
  assert.equal(await app("storefront").getByRole("link", { name: "Open app" }).getAttribute("href"), "#runs/deployment/storefront")
  await show.selectOption("model")
  assert.deepEqual(await names(), ["gift-card-review"])
  await show.selectOption("collection/smoke")
  assert.deepEqual(await names(), ["product-api-04", "product-page-01"])
  assert.equal(await page.getByRole("link", { name: "Open Smoke" }).getAttribute("href"), "#collections/smoke")
  await show.selectOption("collection/*")
  assert.equal((await names()).includes("product-page-01"), false)
  await show.selectOption("api")
  await page.getByLabel("Filter by environment").selectOption("storefront")
  assert.deepEqual(await names(), ["service-health", "stock-available"])

  // The filter survives reading a result, and reaches the app as a selection.
  await result.click()
  await page.getByRole("button", { name: "Run again" }).waitFor()
  await page.goBack()
  await row("service-health").waitFor()
  assert.deepEqual(await names(), ["service-health", "stock-available"])
  await together.click()
  await page.waitForURL(/#runs\/deployment\/storefront\/service-health,stock-available$/)
  await page.getByText("2 of 7 selected").waitFor()
  assert.equal(calls.length, contacted, "Browsing contacts no site")

  await go("saved")
  await search.fill("nothing like this")
  await page.getByRole("button", { name: "Clear filters" }).click()
  await app("catalog").waitFor()
  assert.equal((await names()).length, cases().length)
  assert.deepEqual((await names()).slice(0, 3), ["product-api-04", "product-api-08", "product-api-12"])

  // The whole description opens a row by pointer. Its name opens it by keyboard.
  await search.fill("DECLINED storefront")
  assert.deepEqual(await names(), [long])
  const open = page.getByRole("button", { name: long, exact: true })
  assert.equal(await page.getByRole("button", { name: "Edit copy" }).count(), 0)
  await row(long).getByText(/^When a card/).click({ position: { x: 5, y: 5 }, force: true })
  const expanded = (value: boolean) => page.getByRole("button", { name: long, exact: true, expanded: value }).waitFor()
  await expanded(true)
  await open.press("Enter")
  await expanded(false)
  await open.press("Enter")
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: "Reuse requirement" }).click()
  assert.equal(await dialog.getByLabel("URL or environment").inputValue(), "")
  assert.equal(await dialog.getByLabel("What should we test?").inputValue(), goal)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Edit copy" }).click()
  const copy = JSON.parse(await dialog.getByLabel("Structured request").inputValue())
  assert.deepEqual([copy.target, copy.goal, copy.widths], ["storefront", goal, [320, 390, 768, 1280]])
  await page.keyboard.press("Escape")

  assert.equal(await page.getByRole("link", { name: /^Edit journey/ }).count(), 0)
  await search.fill("find-a-lamp")
  await page.getByRole("button", { name: "find-a-lamp", exact: true }).click()
  assert.equal(await page.getByRole("link", { name: "Edit journey find-a-lamp" }).getAttribute("href"), "#runs/journey/storefront/find-a-lamp")

  await fits(page)
  for (const [width, height] of [[320, 40], [390, 40], [1280, 24]] as const) {
    await page.setViewportSize({ width, height: 800 })
    await tappable(page, width, height)
    await accessible(page)
  }
  assert.equal(history().filter((r) => r.id !== healthy.id && r.id !== failed.id).length, 0)
  assert.deepEqual(errors, [])
})

test("only current evidence keeps its verdict", { timeout: 60000 }, async (t) => {
  await team(t)
  const { page, row, errors, show, go } = await library(t, 390)
  const home = await run("home-page")
  const reload = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
  const latest = (name: string, label: string) => page.getByRole("link", { name: new RegExp("^Latest run of " + name + ": " + label) })
  await reload()
  await latest("home-page", "Passed").waitFor()

  // A label is not part of the setup. A different address is.
  const change = (edit: object) => {
    const c = config()
    saveConfig({ ...c, environments: { ...c.environments, storefront: { ...c.environments.storefront!, ...edit } } })
  }
  const stale = () => caseHistory(history()).cases.find((c) => c.name === "home-page")!.stale
  const { url } = config().environments.storefront!
  change({ fixtures: { unrelated: { title: "Lamp" } } })
  assert.equal(stale(), undefined)
  change({ url: "http://127.0.0.1:9/" })
  assert.equal(stale(), true)
  await reload()
  await latest("home-page", "Earlier setup").waitFor()
  await row("home-page").getByRole("button", { name: "Review plan" }).waitFor()
  await go("apps")
  const shop = page.getByRole("link", { name: /^storefront/ })
  await shop.getByText("1 needs attention").waitFor()
  assert.doesNotMatch(await shop.innerText(), /passed/)
  await shop.click()
  await page.getByRole("link", { name: /^Earlier setup .*last run of home-page/ }).waitFor()
  await page.getByRole("button", { name: "Review plan for home-page" }).waitFor()
  await go("saved")
  await show.selectOption("attention")
  assert.equal(await row("home-page").count(), 1)
  change({ url })
  await reload()
  await latest("home-page", "Passed").waitFor({ state: "detached" })
  await show.selectOption("")
  await latest("home-page", "Passed").waitFor()

  editMarker({ id: home.id, title: "", note: "", correction: { reason: "wrong-expectation" } })
  await reload()
  await latest("home-page", "Expectation withdrawn").waitFor()
  // Repeating a wrong expectation is not offered.
  assert.equal(await row("home-page").getByRole("button", { name: "Preview" }).count(), 0)
  await row("home-page").getByRole("button", { name: "Edit copy" }).click()
  await page.getByRole("dialog").getByLabel("Structured request").waitFor()
  await page.keyboard.press("Escape")
  await go("apps")
  await shop.getByText("1 needs attention").waitFor()
  await shop.click()
  await page.getByRole("link", { name: /^Expectation withdrawn .*last run of home-page/ }).waitFor()
  assert.equal(await page.getByRole("button", { name: "Preview test home-page" }).count(), 0)
  await page.getByRole("button", { name: "Edit copy of home-page" }).waitFor()
  assert.deepEqual(errors, [])
})

test("removing a test is confirmed, recovers from an error and keeps its runs", { timeout: 60000 }, async (t) => {
  editCollection({ op: "create", title: "May release", tests: ["opening", "home-page"], runs: [history()[0]!.id] })
  const { page, go, app, row, errors } = await library(t, 320)
  const runs = history().length
  const dialog = page.getByRole("dialog", { name: "Remove saved test?" })
  await page.getByRole("button", { name: "opening", exact: true }).click()
  const button = page.getByRole("button", { name: "Delete opening" })
  await button.click()
  await accessible(page)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  assert.equal(await button.evaluate((e) => e === document.activeElement), true)
  await page.route("**/api/unsave", (r) => r.fulfill({ status: 400, json: { error: "The file is busy." } }), { times: 1 })
  await button.click()
  await dialog.getByRole("button", { name: "Remove test" }).click()
  await dialog.getByRole("alert").getByText("The file is busy.").waitFor()
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await button.click()
  assert.equal(await dialog.getByRole("alert").count(), 0)
  await dialog.getByRole("button", { name: "Remove test" }).click()
  await page.getByRole("status").getByText("opening was removed.").waitFor()
  await page.waitForFunction(() => document.activeElement?.tagName === "H1")
  assert.deepEqual([await row("opening").count(), await app("control").count(), history().length], [0, 0, runs])
  assert.deepEqual(getCollection("may-release").tests, ["home-page"])

  // A collection links each test to its app and stays readable on a phone.
  await go("collections")
  await page.getByRole("link", { name: /^May release/ }).waitFor()
  await fits(page)
  await accessible(page)
  await page.getByRole("link", { name: /^May release/ }).click()
  const target = page.locator(".saved-group").getByRole("link", { name: "storefront", exact: true })
  assert.equal(await target.getAttribute("href"), "#runs/deployment/storefront")
  await fits(page)
  await accessible(page)
  assert.deepEqual(errors, [])
})
