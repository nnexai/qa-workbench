import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { cases, config, getRun, hasCase, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { history } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { accessible, fits } from "./web-checks.ts"

init()
async function fixture(t: TestContext, name: string) {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.headers.cookie || req.headers.authorization) return res.writeHead(403).end()
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.end(JSON.stringify({ items: [{ id: 1 }, { id: 2 }], active: true, note: "ResponseCanary" }))
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port + "/home"
  saveConfig(
    configSchema.parse({
      environments: { [name]: { url, allowModels: true } },
      models: { executor: { model: "fixture/unused" } },
    }),
  )
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.setDefaultTimeout(9000)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const base = ui.url + "/#runs/"
  return { page, base, errors, calls, button }
}

test(
  "the API builder adds a guest endpoint, reviews constraints and saves without contacting it",
  { timeout: 60000 },
  async (t) => {
    const { page, base, errors, calls, button } = await fixture(t, "stage")
    await page.goto(base + "deployment/stage")
    await page.getByRole("link", { name: "New API test" }).click()
    await page.getByRole("heading", { name: "New API test" }).waitFor()
    await page.evaluate(axe.source)
    await accessible(page)
    const endpoint = page.getByRole("combobox", { name: "Endpoint", exact: true })
    assert.equal(await endpoint.inputValue(), "entry")
    const status = page.getByLabel("Expected status")
    await status.fill("99")
    await button("Preview test").click()
    await page
      .getByRole("alert")
      .getByText(/100 to 599/)
      .waitFor()
    await status.fill("200")
    await button("Add endpoint").click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Name", { exact: true }).fill("Inventory")
    const path = dialog.getByLabel(/Path on this site/)
    await path.fill("/inventory?query=1")
    await button("Add source").click()
    await dialog.getByRole("alert").waitFor()
    await path.fill("/inventory")
    await button("Add source").click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(await endpoint.inputValue(), "inventory")
    let index = 0
    async function add(op: string) {
      await button("Add check").click()
      const row = page.getByRole("group", { name: "Check " + ++index, exact: true })
      await row.getByLabel("Comparison").selectOption(op)
      return row
    }
    const type = await add("type")
    await type.getByLabel("Apply to").selectOption("all")
    await type.getByLabel("List pointer").fill("items")
    await type.getByLabel("Item pointer").fill("/id")
    await type.getByLabel("Expected type").selectOption("integer")
    await button("Preview test").click()
    await page
      .getByRole("alert")
      .getByText(/Check 1.*pointer/)
      .waitFor()
    await type.getByLabel("List pointer").fill("/items")
    const equal = await add("equals")
    await equal.getByLabel("JSON pointer").fill("/active")
    await equal.getByLabel("Compare as").selectOption("boolean")
    await add("content-type")
    await (await add("max-ms")).getByLabel("Maximum time (ms)").fill("8000")
    await (await add("max-bytes")).getByLabel("Maximum size (bytes)").fill("1024")
    await add("exists")
    await button("Remove check 6").click()
    await button("Preview test").click()
    await page.getByText("Every item in items must have id of type integer.").waitFor()
    await page.getByText("/active equals true.").waitFor()
    await page.getByText(/declares media type application\/json/).waitFor()
    await page.getByText(/at most 1024 bytes/).waitFor()
    await accessible(page)
    await fits(page)
    await accessible(page)
    await status.fill("201")
    assert.equal(await button("Save test").count(), 0)
    await status.fill("200")
    await button("Preview test").click()
    const name = page.getByLabel("Test name")
    await name.fill("Invalid Name")
    await button("Save test").click()
    await page
      .getByRole("alert")
      .getByText(/lowercase/)
      .waitFor()
    await name.focus()
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.type("inventory-contract")
    assert.equal(await name.inputValue(), "inventory-contract")
    await button("Save test").click()
    await page.getByRole("checkbox", { name: "inventory-contract" }).waitFor()
    assert.equal(page.url(), base + "deployment/stage")
    assert.deepEqual(calls, [])
    const saved = loadCase("inventory-contract").request
    assert.equal(saved.target, "stage")
    assert.equal(saved.usePi, false)
    assert.equal(saved.environmentData, false)
    assert.equal(saved.probes?.length, 6)
    assert(saved.probes?.every((p) => p.read.source === "inventory"))
    assert.equal(config().environments.stage?.sources?.inventory?.kind, "http")
    await button("Run checks").click()
    await page.waitForURL(/#runs\/report\//)
    const report = await open(page.url().split("/").at(-1)!, true)
    assert.equal(report.verified?.result.ready, true, JSON.stringify(report.verified?.result))
    const run = getRun(report.verified!.result.items[0]!.rows[0]!.run!)
    assert.deepEqual(calls, ["GET /inventory"])
    assert.equal(run.browser, undefined)
    assert.deepEqual(run.plan.models, {})
    assert.doesNotMatch(JSON.stringify(run), /ResponseCanary/)
    assert.deepEqual(errors, [])
  },
)

test(
  "a new site can run a one-off entry check without saving or starting a browser worker",
  { timeout: 30000 },
  async (t) => {
    const { page, base, errors, calls, button } = await fixture(t, "fresh")
    const before = cases().map((c) => c.name)
    await page.goto(base + "api/fresh")
    await page.getByLabel("Expected status").fill("202")
    await button("Preview test").click()
    await page.getByText("The server returns HTTP 202.").waitFor()
    assert.deepEqual(calls, [])
    await button("Run once").click()
    await page.waitForURL(/#runs\/[a-f0-9-]{36}$/)
    const id = page.url().split("/").at(-1)!
    await page
      .getByText(/The server returned HTTP 200/)
      .first()
      .waitFor()
    assert.deepEqual(calls, ["GET /home"])
    const run = getRun(id)
    assert.equal(run.verdict, "fail")
    assert.equal(run.saved, undefined)
    assert.equal(run.browser, undefined)
    assert.equal(run.plan.request.responseOnly, true)
    assert(history().some((r) => r.id === id && r.target === "fresh"))
    assert.deepEqual(
      cases().map((c) => c.name),
      before,
    )
    await page.goto(base + "api/control")
    await page
      .getByRole("alert")
      .getByText(/saved website/)
      .waitFor()
    assert.equal(await button("Preview test").count(), 0)
    assert.deepEqual(errors, [])
  },
)

test("keyboard review refuses a changed entry URL before saving and keeps the checks for another preview", async (t) => {
  const { page, base, errors, calls, button } = await fixture(t, "keyboard")
  await page.goto(base + "api/keyboard")
  const key = (key: string) => page.keyboard.press(key)
  await page.getByLabel("Expected status").focus()
  await key("Tab")
  await key("Enter")
  const comparison = page.getByRole("combobox", { name: "Comparison" })
  await comparison.waitFor()
  await page.waitForFunction(() => document.activeElement?.closest(".api-rule"))
  assert(await comparison.evaluate((e) => document.activeElement === e))
  await key("f")
  assert.equal(await comparison.inputValue(), "exists")
  await key("Tab")
  await key("Tab")
  await page.keyboard.type("/active")
  await key("Tab")
  await key("Tab")
  await key("Enter")
  await page.getByText("/active is present.").waitFor()
  const cfg = config()
  cfg.environments.keyboard!.url += "/changed"
  saveConfig(cfg)
  await key("Tab")
  assert(await button("Edit checks").evaluate((e) => document.activeElement === e))
  await key("Tab")
  assert(await page.getByLabel("Test name").evaluate((e) => document.activeElement === e))
  await key("ControlOrMeta+a")
  await page.keyboard.type("changed-site")
  await key("Tab")
  assert(await button("Save test").evaluate((e) => document.activeElement === e))
  await key("Enter")
  await page
    .getByRole("alert")
    .getByText(/setup changed/i)
    .waitFor()
  assert(!hasCase("changed-site"))
  assert.equal(await button("Save test").count(), 0)
  await button("Preview test").press("Enter")
  await page.getByText("/active is present.").waitFor()
  assert.equal(await page.getByLabel("Test name").inputValue(), "changed-site")
  await button("Save test").press("Enter")
  await page.waitForURL(base + "deployment/keyboard")
  assert.equal(loadCase("changed-site").request.probes?.[1]?.read.path, "/active")
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
