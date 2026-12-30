import "./support.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { config, init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"
import { temp } from "./support.ts"

const file = join(temp, "totals.csv")
writeFileSync(file, "id,total\n1,12\n")
const shop = {
  url: "https://shop.staging.invalid/",
  fixtures: { search: { term: "lamp" }, reference: { code: "one" }, archive: { code: "two" } },
  dataInfo: {
    search: { title: "Known search term", access: "available" },
    reference: { title: "Internal reference", access: "restricted" },
    archive: { title: "Archive reference", access: "restricted" },
  },
  accounts: { shopper: "shopper.json", editor: "editor.json" },
  accountInfo: { shopper: { title: "Weekend shopper", text: "Signed in" } },
}
const environments = {
  shop,
  // The same keys as shop, so a leaked choice would look valid here.
  twin: { ...shop, url: "https://twin.staging.invalid/" },
  plain: { url: "https://plain.staging.invalid/" },
  totals: { description: "Monthly totals", sources: { export: { kind: "file", file, title: "Totals export", format: "csv" } } },
}

async function open(t: TestContext, width = 390) {
  init()
  saveConfig(configSchema.parse({ environments }))
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 825 } })
  page.setDefaultTimeout(7000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  // A simulated skill needs a decision for each test.
  await page.route("**/api/catalog", async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    json.environments.find((e: { name: string }) => e.name === "shop").skills = [
      { name: "host-frame", title: "Host frame", description: "Stands in for the host.", kind: "simulated", data: ["reference"] },
    ]
    await route.fulfill({ response, json })
  })
  // Read what a draft would send. Nothing is planned or opened.
  await page.route("**/api/plan", (route) => route.fulfill({ status: 400, json: { error: "Stopped at preview." } }))
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true })
  const composer = dialog("Test a requirement")
  return {
    page, errors, dialog, composer,
    go: async (hash: string) => {
      await page.goto("about:blank")
      await page.goto(ui.url + "/" + hash)
      await page.locator("main h1").waitFor()
      await page.evaluate(axe.source)
    },
    focused: () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim()),
    check: async () => {
      await fits(page)
      for (const w of [320, 390, 1024, 1440]) {
        await page.setViewportSize({ width: w, height: 825 })
        await accessible(page)
      }
      await page.setViewportSize({ width, height: 825 })
    },
    sent: async () => {
      await composer.getByRole("textbox", { name: "What should we test?" }).fill('heading "Lamps"')
      const request = page.waitForRequest((r) => r.url().endsWith("/api/plan"))
      await composer.getByRole("button", { name: "Preview plan" }).click()
      const { target, fixture, account, environmentData, allowSimulation } = (await request).postDataJSON().input
      return { target, fixture, account, environmentData, allowSimulation }
    },
  }
}
const untouched = { fixture: undefined, account: undefined, environmentData: undefined, allowSimulation: undefined }

test("managing an environment asks nothing about a test and closes first", { timeout: 60000 }, async (t) => {
  const { page, go, dialog, check, focused, errors } = await open(t)
  const setup = dialog("Test setup · shop")
  await go("#environments/shop")
  await setup.waitFor()
  assert.equal(await focused(), "Close")
  assert.equal(await setup.getByRole("checkbox").count(), 0)
  assert.equal(await setup.getByRole("combobox").count(), 0)
  assert.doesNotMatch(await setup.innerText(), /this test|Test a requirement|Cancel|Done/)
  assert.equal(await setup.getByText("Only for tests you choose").count(), 2)
  assert.equal(await setup.getByText("Available when useful").count(), 1)
  await setup.getByText("Needs Internal reference. Choose it when you start a test.").waitFor()
  assert.deepEqual(await setup.locator(".btn.primary").allInnerTexts(), ["Close"])
  await check()

  // By keyboard, leaving or saving an entry returns to it and says it is saved.
  const edit = setup.getByRole("button", { name: "Edit Archive reference" })
  await edit.focus()
  await page.keyboard.press("Enter")
  await page.getByLabel("Note for agents").waitFor()
  await page.keyboard.press("Escape")
  await setup.waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Edit Archive reference")
  assert.equal(await setup.getByRole("status").count(), 0)
  await page.keyboard.press("Enter")
  await page.getByLabel("Note for agents").fill("Old orders only.")
  await page.getByRole("button", { name: "Save changes" }).click()
  const saved = setup.getByRole("status")
  await saved.getByText("Data saved for shop.").waitFor()
  assert.equal(await focused(), "Edit Archive reference")
  assert.equal(config().environments.shop!.dataInfo!.archive!.note, "Old orders only.")
  assert.equal(config().environments.twin!.dataInfo!.archive!.note, undefined)
  await check()

  // Each account can be managed without choosing it for a test.
  await setup.getByRole("button", { name: "Manage sign-in for editor" }).click()
  const manage = dialog("Manage sign-in")
  assert.equal(await manage.getByLabel("Account name").inputValue(), "editor")
  await manage.getByRole("button", { name: "Cancel" }).click()
  await setup.waitFor()
  assert.equal(await focused(), "Manage sign-in for editor")
  assert(await page.evaluate(() => {
    const { bottom } = document.activeElement!.getBoundingClientRect()
    return bottom <= document.querySelector("dialog .footer")!.getBoundingClientRect().top
  }), "The footer covers the focused entry")
  await setup.locator(".btn.primary").click()
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  assert.equal(await focused(), "Test setup")
  assert.deepEqual(errors, [])
})

test("starting from setup chooses data for one draft and never carries it over", { timeout: 60000 }, async (t) => {
  const { page, go, dialog, composer, check, sent, errors } = await open(t, 320)
  const choose = dialog("Setup for this test · shop")
  const start = async (name: string) => {
    await go("#environments/" + name)
    await dialog("Test setup · " + name).getByRole("button", { name: "Start a test" }).click()
  }
  await start("shop")
  await choose.getByText("Your choices apply to this test only.").waitFor()
  await check()
  const reference = choose.getByRole("checkbox", { name: /Internal reference/ })
  const archive = choose.getByRole("checkbox", { name: /Archive reference/ })
  const done = choose.getByRole("button", { name: "Done" })
  assert.deepEqual([await reference.isChecked(), await archive.isChecked()], [false, false])
  assert.equal(await choose.getByLabel("Sign in as").inputValue(), "")
  // Two entries for one field cannot both apply.
  await reference.check()
  await archive.check()
  assert(await done.isDisabled())
  await choose.getByRole("button", { name: "Use Internal reference" }).click()
  await choose.getByLabel("Sign in as").selectOption("shopper")
  await choose.getByLabel("Allow simulated setup for this test").check()
  // Editing a saved entry keeps the choices made so far.
  await choose.getByRole("button", { name: "Edit Known search term" }).click()
  await page.getByLabel("Note for agents").waitFor()
  await page.keyboard.press("Escape")
  await choose.waitFor()
  assert(await reference.isChecked())
  await done.click()
  await choose.waitFor({ state: "hidden" })
  assert.deepEqual(await sent(), { ...untouched, target: "shop", fixture: "reference", account: "shopper", allowSimulation: true })

  // Reopened from the draft, Cancel leaves the earlier choices alone.
  const band = composer.getByRole("button", { name: /^Test setup/ })
  await band.click()
  assert(await reference.isChecked())
  await reference.uncheck()
  await choose.getByRole("button", { name: "Cancel" }).click()
  await choose.waitFor({ state: "hidden" })
  assert.equal((await sent()).fixture, "reference")
  await composer.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("dialog").waitFor({ state: "hidden" })

  // Another start here, and a start on a site with the same keys, are fresh.
  await page.getByRole("button", { name: "Test setup" }).click()
  await dialog("Test setup · shop").getByRole("button", { name: "Start a test" }).click()
  await choose.waitFor()
  assert.equal(await reference.isChecked(), false)
  await reference.check()
  await page.keyboard.press("Escape")
  await choose.waitFor({ state: "hidden" })
  assert.deepEqual(await sent(), { ...untouched, target: "shop" })
  await start("twin")
  await dialog("Setup for this test · twin").getByRole("button", { name: "Done" }).click()
  assert.deepEqual(await sent(), { ...untouched, target: "twin" })
  assert.deepEqual(errors, [])
})

test("a site or local source with nothing to choose starts at the description", { timeout: 60000 }, async (t) => {
  const { page, go, dialog, composer, check, errors } = await open(t, 1280)
  for (const name of ["plain", "totals"]) {
    const setup = dialog("Test setup · " + name)
    await go("#environments/" + name)
    await setup.waitFor()
    await check()
    await setup.getByRole("button", { name: "Start a test" }).click()
    await composer.waitFor()
    assert.equal(await page.getByRole("dialog").count(), 1)
    assert.equal(await composer.getByLabel("URL or environment").inputValue(), name)
    // The draft can still open its own setup.
    await composer.getByRole("button", { name: /^Test setup/ }).click()
    await dialog("Setup for this test · " + name).getByRole("button", { name: "Cancel" }).click()
    await composer.getByRole("button", { name: "Cancel" }).click()
    await page.getByRole("dialog").waitFor({ state: "hidden" })
  }
  assert.deepEqual(errors, [])
})
