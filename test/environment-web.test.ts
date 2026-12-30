import "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { config, init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { temp } from "./support.ts"

const site = (name: string) => ({ url: "https://" + name + ".staging.invalid/" })
const file = join(temp, "expenses.csv")
writeFileSync(file, "id,total\n1,12\n")
const workspace = {
  storefront: {
    ...site("shop"),
    fixtures: Object.fromEntries(["basket", "coupon", "gift", "address", "phone"].map((n) => [n, { [n]: "x" }])),
    accounts: { shopper: "shopper.json" },
    accountInfo: { shopper: { title: "Weekend shopper", text: "Signed in" } },
    allowModels: true,
  },
  "orders-api": { ...site("orders"), description: "Order service" },
  "marketing-site-spring-campaign-preview": site("spring-campaign-with-a-long-name.preview"),
  expenses: { description: "Monthly export", sources: { export: { kind: "file", file, title: "Expense export", format: "csv" } } },
}

async function open(t: TestContext, environments: object, width = 390) {
  init()
  saveConfig(configSchema.parse({ environments }))
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 825 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const go = async (hash: string) => {
    await page.goto("about:blank")
    await page.goto(ui.url + "/" + hash)
    await page.locator("main h1").waitFor()
    await page.evaluate(axe.source)
  }
  return {
    page, errors, go,
    row: (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) }),
    dialog: page.getByRole("dialog"),
    focused: () => page.evaluate(() => document.activeElement?.textContent?.trim()),
    hash: () => page.evaluate(() => location.hash),
    // Every state must hold at phone, laptop and desktop widths.
    check: async () => {
      await fits(page)
      for (const w of [320, 390, 1024, 1440]) {
        await page.setViewportSize({ width: w, height: 825 })
        await accessible(page)
      }
      await page.setViewportSize({ width, height: 825 })
    },
  }
}

test("Environment setup lists settings by kind and leaves starting website tests to Apps", { timeout: 60000 }, async (t) => {
  const { page, go, row, dialog, check, errors, hash, focused } = await open(t, workspace)
  const p = await plan({ target: "storefront", goal: 'heading "Lamps"', usePi: false, environmentData: false })
  storeTest(["home-page", frozen(p), p.revision])
  await go("#environments")
  await check()
  const shop = await row("storefront").innerText()
  assert.match(shop, /Weekend shopper/)
  assert.match(shop, /basket, coupon, gift and 2 more/)
  assert.match(shop, /Agent tests\s+Available/)
  assert.doesNotMatch(await page.locator("main").innerText(), /Local only|Checks/)
  assert.match(await row("orders-api").innerText(), /Order service[^]*No tests yet[^]*Guest/)

  // A website starts from its own page. A local source has none.
  assert.equal(await row("storefront").getByRole("button", { name: "Test here" }).count(), 0)
  const local = row("expenses")
  assert.match(await local.innerText(), /Expense export/)
  assert.doesNotMatch(await local.innerText(), /Sign-in|Widths/)
  assert.equal(await local.getByRole("link").count(), 0)
  await local.getByRole("button", { name: "Test here" }).click()
  assert.equal(await dialog.getByLabel("URL or environment").inputValue(), "expenses")
  await page.keyboard.press("Escape")
  await local.getByRole("button", { name: "Permissions" }).click()
  await dialog.getByLabel("Enable agent tests").check()
  assert.equal(await dialog.getByText("Network permissions").count(), 0)
  await dialog.getByRole("button", { name: "Save permissions" }).click()
  await dialog.waitFor({ state: "hidden" })
  assert.equal(config().environments.expenses!.allowModels, true)
  assert.match(await local.innerText(), /Agent tests\s+Available/)

  // The examples stay available without taking up the list.
  const sample = row("sample")
  assert.equal(await sample.isVisible(), false)
  await page.getByText("Built-in examples").click()
  assert.equal(await sample.getByRole("button").count(), 1)
  await sample.getByRole("button", { name: "Test here" }).click()
  assert.equal(await dialog.getByLabel("URL or environment").inputValue(), "sample")
  await page.keyboard.press("Escape")

  // Test setup opened here returns here, to the button that opened it.
  const setup = row("orders-api").getByRole("button", { name: "Test setup" })
  await setup.click()
  await page.getByRole("dialog", { name: "Test setup · orders-api" }).waitFor()
  assert.equal(await hash(), "#environments/orders-api")
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "hidden" })
  assert.equal(await hash(), "#environments")
  assert(await setup.evaluate((e) => e === document.activeElement), "Focus is on " + (await focused()))

  assert.equal(await page.getByRole("link", { name: "Open Android apps" }).getAttribute("href"), "#runs/android")
  await row("storefront").getByRole("link", { name: "1 saved test" }).click()
  await page.waitForURL(/#runs\/deployment\/storefront$/)
  assert.deepEqual(errors, [])
})

test("setup opened from an app keeps that app at hand", { timeout: 60000 }, async (t) => {
  const { page, go, row, dialog, check, errors, hash, focused } = await open(t, workspace)
  const setup = page.getByRole("dialog", { name: "Test setup · orders-api" })
  const link = page.getByRole("link", { name: "Test setup" })
  await go("#runs/deployment/orders-api")
  await link.click()
  await setup.waitFor()
  await setup.getByRole("button", { name: "Close", exact: true }).last().click()
  await dialog.waitFor({ state: "hidden" })
  assert.equal(await hash(), "#environments/orders-api")
  assert.equal(await focused(), "Test setup")
  assert.equal(await page.locator(".env-row").count(), 1)
  await check()

  // Permissions and a second look at Test setup need no search for the app.
  await row("orders-api").getByRole("button", { name: "Permissions" }).click()
  await page.getByRole("dialog", { name: "Permissions · orders-api" }).waitFor()
  await page.keyboard.press("Escape")
  await row("orders-api").getByRole("button", { name: "Test setup" }).click()
  // Starting a test here and cancelling it does not lose the app either.
  await setup.getByRole("button", { name: "Start a test" }).click()
  const composer = page.getByRole("dialog", { name: "Test a requirement" })
  assert.equal(await composer.getByLabel("URL or environment").inputValue(), "orders-api")
  await composer.getByRole("button", { name: "Cancel" }).click()
  await dialog.waitFor({ state: "hidden" })
  assert.equal(await hash(), "#environments/orders-api")
  assert.equal(await focused(), "Test setup")

  await page.getByRole("link", { name: "Back to orders-api" }).click()
  await page.waitForURL(/#runs\/deployment\/orders-api$/)
  await link.click()
  await setup.waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "All environments" }).click()
  await page.waitForURL(/#environments$/)
  await row("storefront").waitFor()
  assert.equal(await dialog.count(), 0)

  // A local source has no app page to return to.
  await go("#environments/expenses")
  await page.getByRole("dialog", { name: "Test setup · expenses" }).waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "All environments" }).waitFor()
  assert.equal(await page.getByRole("link", { name: /^Back to/ }).count(), 0)

  // An old link to a removed environment says so and offers the rest.
  await go("#environments/retired")
  await page.getByRole("alert").getByText("“retired” is not configured here.").waitFor()
  await row("storefront").waitFor()
  await check()
  await go("#environments/sample")
  await row("storefront").waitFor()
  assert.deepEqual([await page.getByRole("alert").count(), await dialog.count()], [0, 0])
  assert.deepEqual(errors, [])
})

test("a first site leads to its settings and its first test", { timeout: 60000 }, async (t) => {
  const { page, go, row, dialog, check, errors, hash, focused } = await open(t, {}, 320)
  await go("#environments")
  await page.getByText("None yet.").waitFor()
  assert.equal(await row("sample").isVisible(), true)
  await check()
  await page.getByRole("button", { name: "Add environment" }).click()
  await dialog.getByLabel("Environment name").fill("sample")
  await dialog.getByLabel("Starting URL").fill("https://site.invalid/")
  // A refused name keeps the form and adds nothing.
  await dialog.getByRole("button", { name: "Add environment" }).click()
  await dialog.getByRole("alert").waitFor()
  assert.deepEqual([await hash(), Object.keys(config().environments)], ["#environments", []])
  await dialog.getByLabel("Environment name").fill("stage")
  await dialog.getByRole("button", { name: "Add environment" }).click()
  await dialog.waitFor({ state: "hidden" })
  await page.getByRole("status").getByText("Added stage.").waitFor()
  assert.deepEqual([await hash(), await focused()], ["#environments/stage", "Test setup"])
  await check()
  await page.getByRole("link", { name: "add a first test" }).click()
  await page.waitForURL(/#runs\/deployment\/stage$/)
  await page.getByRole("button", { name: "Test a requirement" }).waitFor()
  assert.deepEqual(errors, [])
})

test("a long list can be searched by name, host or description", { timeout: 60000 }, async (t) => {
  const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => ["service-" + (i + 1), site("node-" + (i + 1))]))
  const { page, go, row, check, errors } = await open(t, { ...many, ...workspace })
  await go("#environments")
  await check()
  const search = page.getByRole("searchbox", { name: "Search environments" })
  const rows = page.locator(".env-row:visible")
  assert.equal(await rows.count(), 28)
  for (const [words, name] of [["node-17", "service-17"], ["order SERVICE", "orders-api"], ["monthly", "expenses"]] as const) {
    await search.fill(words)
    await row(name).waitFor()
    assert.equal(await rows.count(), 1, words)
  }
  await search.fill("nothing-like-this")
  await page.getByText("No environments match.").waitFor()
  assert.equal(await page.getByText("None yet.").count(), 0)
  await check()
  await page.getByRole("button", { name: "Clear search" }).click()
  assert.equal(await rows.count(), 28)
  assert.deepEqual(errors, [])
})
