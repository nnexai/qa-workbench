import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import type { Locator, Page } from "playwright-core"
import { loadCase } from "../src/local.ts"
import { storeTest } from "../src/collections.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { register } from "./android-apps-fixture.ts"
import { crowd, team, workbench } from "./deployment-fixture.ts"

simulatedPhoneSuite()

async function sound(page: Page) {
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.setViewportSize({ width: 320, height: 740 })
  await accessible(page)
}
const box = async (l: Locator) => (await l.boundingBox())!

test("the overview separates its choices and finds one of many environments", { timeout: 60000 }, async (t) => {
  const { calls, state } = await team(t)
  state.stock = false
  const input = { format: "qa.verify/v1", environment: "storefront", tests: ["service-health", "stock-available"] }
  await execute({ input })
  const contacted = calls.length
  const { page, go, errors } = await workbench(t)
  register("first-launch", { id: "com.example.shop", title: "First launch" })
  register("basket", { id: "com.example.shop", title: "Check basket", bytes: "other build" })
  await go("runs/deployment")
  await page.getByRole("form", { name: "Test a URL" }).waitFor()
  assert.equal(await page.getByRole("link", { name: "Build a release suite" }).getAttribute("href"), "#runs/suite")
  const list = page.getByRole("region", { name: "Websites and APIs" })
  const rows = list.getByRole("listitem")
  assert.equal(await rows.count(), 9)
  const shop = list.getByRole("link", { name: /^storefront/ })
  assert.match(await shop.innerText(), /6 saved tests\s*4 web · 2 API\s*1 failed\s*Last run/)
  assert.match(await list.getByRole("link", { name: /^help-centre/ }).innerText(), /No tests yet/)
  await page.getByRole("link", { name: /com\.example\.shop/ }).waitFor()
  await sound(page)

  const search = page.getByRole("searchbox", { name: "Search environments" })
  await search.fill("STAGING portal")
  assert.deepEqual(await rows.locator("b").allInnerTexts(), ["partner-portal"])
  await search.fill("nothing like this")
  await page.getByText("No environments match.").waitFor()
  await page.getByRole("button", { name: "Clear filters" }).click()
  await page.getByLabel("Filter environments").selectOption("attention")
  assert.deepEqual(await rows.locator("b").allInnerTexts(), ["storefront"])

  // The Android choice moves keyboard users to the list below.
  await page.getByRole("button", { name: "Android apps" }).press("Enter")
  assert.equal(await page.evaluate(() => document.activeElement?.id), "android-apps")
  await page.keyboard.press("Tab")
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "New Android journey")

  await go("runs/deployment/unknown")
  await page.getByRole("alert").getByText(/website is unavailable/).waitFor()
  assert.equal(calls.length, contacted, "Browsing contacts no site")
  assert.deepEqual(errors, [])
})

test("a phone keeps the run in reach and every row lines up", { timeout: 60000 }, async (t) => {
  const { calls } = await team(t)
  const { page, go, errors } = await workbench(t)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await page.setViewportSize({ width: 320, height: 740 })
  await go("runs/deployment/storefront")
  await page.getByText("5 of 6 ready").waitFor()
  await page.getByText("1 blocked test will prevent a pass.").waitFor()
  const run = button("Run checks")
  const inView = async () => {
    const { y, height } = await box(run)
    return y >= 0 && y + height <= 740
  }
  assert(await inView(), "No scrolling is needed to start")
  // The global navigation styles must not be needed to separate site tools.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 740 })
    const links = page.getByRole("navigation", { name: "Environment" }).getByRole("link")
    const history = await box(links.first())
    const setup = await box(links.last())
    assert(setup.x >= history.x + history.width + 12 || setup.y >= history.y + history.height + 4)
  }
  await page.setViewportSize({ width: 320, height: 740 })
  await sound(page)

  // The last control must scroll clear of the bar, not behind it.
  const last = button("Refresh selection")
  await last.focus()
  await last.evaluate((e) => e.scrollIntoView({ block: "end" }))
  const bar = await box(page.locator(".deploy-run"))
  const { y, height } = await box(last)
  assert(y + height <= bar.y, "The bar hides the last control")
  assert(await inView())
  await button("Options").click()
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Deployment check")
  await page.getByLabel("Check the release ID").check()
  await page.getByText("Enter the release ID", { exact: true }).waitFor()
  assert(await run.isDisabled())
  await page.getByLabel("Check the release ID").uncheck()

  // Authoring stays one step away and returns focusable, named choices.
  const add = button("Add test")
  await add.press("Enter")
  assert.equal(await button("Close").getAttribute("aria-expanded"), "true")
  for (const name of ["Build a journey", "New API test", "Compare page with API"])
    await page.getByRole("link", { name, exact: true }).waitFor()
  await button("Test a requirement").waitFor()
  await sound(page)
  // The explanatory line is part of the choice, even during a press.
  const description = page.getByText("Describe what a page should show or do.")
  await description.evaluate((e) => e.scrollIntoView({ block: "center" }))
  const rect = await box(description)
  await page.mouse.click(rect.x + 8, rect.y + rect.height / 2)
  await page.getByRole("dialog").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("dialog").waitFor({ state: "detached" })
  await button("Close").press("Enter")
  assert.equal(await button("Test a requirement").count(), 0)

  await page.setViewportSize({ width: 1280, height: 800 })
  for (const actions of [page.getByRole("button", { name: /^Preview test / }), page.locator(".deploy-last")]) {
    const edges = await actions.evaluateAll((all) => all.map((e) => {
      const r = e.getBoundingClientRect()
      return Math.round(e.matches("button") ? r.right : r.left)
    }))
    assert.equal(edges.length, 6)
    assert.equal(new Set(edges).size, 1, "Uneven rows " + edges)
  }
  assert.equal(await page.getByRole("link", { name: /^Edit journey/ }).count(), 1)
  await page.getByRole("link", { name: "Edit journey find-a-lamp" }).click()
  await page.getByRole("heading", { name: "Edit journey" }).waitFor()
  assert.deepEqual(calls, [])

  // An empty site offers a first test and nothing to run.
  await go("runs/deployment/help-centre")
  await page.getByRole("link", { name: "New API test", exact: true }).waitFor()
  assert.equal(await run.count(), 0)
  await sound(page)
  assert.deepEqual(errors, [])
})

test("filters narrow a long list without changing the selection behind it", { timeout: 60000 }, async (t) => {
  const { calls, state } = await team(t)
  state.stock = false
  const apis = ["product-api-04", "product-api-08"]
  await execute({ input: { format: "qa.verify/v1", environment: "catalog", tests: apis } })
  const contacted = calls.length
  const { page, go, errors } = await workbench(t)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const tests = page.locator(".deploy-tests li")
  const status = (n: number) => page.getByText(n + " of " + n + " ready", { exact: true }).waitFor()
  await go("runs/deployment/catalog")
  await status(crowd)
  assert.equal(await tests.count(), crowd)
  await sound(page)

  const search = page.getByRole("searchbox", { name: "Search tests" })
  const filter = page.getByLabel("Filter tests")
  await search.fill("page-0")
  const some = page.getByRole("checkbox", { name: "Select 7 shown" })
  assert(await some.isChecked())
  await some.uncheck()
  await page.getByText("49 of 56 selected").waitFor()
  await page.getByRole("checkbox", { name: "product-page-01" }).check()
  assert(await some.evaluate((e: HTMLInputElement) => e.indeterminate))
  await search.fill("")
  await page.getByText("50 of 56 selected").waitFor()
  await page.getByRole("checkbox", { name: "Select all" }).click()
  await page.getByText("56 of 56 selected").waitFor()
  await page.getByRole("checkbox", { name: "Select all" }).click()
  await page.getByText("Choose a test to run").waitFor()
  assert(await button("Run checks").isDisabled())

  await filter.selectOption({ label: "Smoke" })
  assert.deepEqual(await tests.locator("b").allInnerTexts(), ["product-api-04", "product-page-01"])
  await search.fill("no such test")
  await page.getByText("No tests match.").waitFor()
  await sound(page)
  await button("Clear filters").click()

  // Repeat only what failed. Nothing starts until Run checks.
  await filter.selectOption("failed")
  assert.deepEqual(await tests.locator("b").allInnerTexts(), ["product-api-04"])
  await button("Select only these").click()
  await status(1)
  await page.getByText("1 of 56 selected").waitFor()
  assert.equal(calls.length, contacted)
  state.stock = true
  await button("Run checks").click()
  await page.waitForURL(/#runs\/report\//)
  const report = await open(page.url().split("/").at(-1)!, true)
  assert.deepEqual(report.verified!.result.items[0]!.rows.map((r) => r.status), ["pass"])

  // A definition that changes behind the page withdraws the approval.
  await go("runs/deployment/catalog")
  await status(crowd)
  const old = loadCase("product-api-08")
  storeTest([old.name, old.request, old.revision], undefined, undefined, old.updated)
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.getByText(/Saved tests or the host changed/).waitFor()
  assert(await button("Run checks").isDisabled())
  await sound(page)
  await button("Refresh selection").click()
  await page.locator(".deploy-go .primary:enabled").waitFor()
  await status(crowd)
  assert.deepEqual(errors, [])
})
