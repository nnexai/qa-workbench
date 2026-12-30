import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { cases, config, getRun, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { history } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const original = () => ({
  items: [
    { id: 1, name: "ValueCanary", owner: null as string | null },
    { id: 2, name: "SecondCanary", owner: "OwnerCanary" },
  ],
  total: 2,
  apiKeyCanary: "SecretCanary",
  balances: { alicecanary: 1, bobcanary: 2 },
})
async function fixture(t: TestContext, name: string) {
  const calls: string[] = []
  const site = { body: original() as unknown, status: 200, before: async () => {} }
  const server = createServer(async (req, res) => {
    calls.push(req.method + " " + req.url)
    await site.before()
    res.writeHead(site.status, { "Content-Type": "application/json" }).end(JSON.stringify(site.body))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/home"
  saveConfig(
    configSchema.parse({
      environments: {
        [name]: {
          url,
          sources: {
            feed: { kind: "http", title: "Feed", path: "/feed" },
            notes: { kind: "http", title: "Notes", path: "/notes", format: "text" },
          },
        },
      },
    }),
  )
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  const errors: string[] = []
  const wire: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("response", (r) => {
    if (r.url().includes("/api/contract/")) void r.text().then((text) => wire.push(text))
  })
  page.setDefaultTimeout(9000)
  await page.goto(ui.url + "/#runs/api/" + name)
  await page.evaluate(axe.source)
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true })
  const panel = page.getByRole("region", { name: "Suggested checks" })
  const endpoint = page.getByRole("combobox", { name: "Endpoint", exact: true })
  const rules = page.locator(".api-rule")
  return { page, ui, calls, site, errors, wire, button, panel, endpoint, rules }
}
function move(name: string, path: string) {
  const cfg = config()
  const source = cfg.environments[name]!.sources!.feed!
  assert(source.kind === "http")
  source.path = path
  saveConfig(cfg)
}
function stored(dir: string): string {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), "utf8"))
    .join("\n")
}

test("suggestions are reviewed, added beside existing checks and enforced on later runs", { timeout: 60000 }, async (t) => {
  const { page, ui, calls, site, errors, wire, button, panel, endpoint, rules } = await fixture(t, "shop")
  const before = config()
  await endpoint.selectOption("notes")
  assert(await button("Suggest checks").isDisabled())
  await endpoint.selectOption("feed")
  await page.getByLabel("Expected status").fill("201")
  await button("Add check").click()
  await rules.first().getByLabel("Comparison").selectOption("max-bytes")
  await rules.first().getByLabel("Maximum size (bytes)").fill("4096")
  await button("Add check").click()
  await rules.nth(1).getByLabel("JSON pointer").fill("/total")
  await rules.nth(1).getByLabel("Expected type").selectOption("number")
  assert.deepEqual(calls, [])

  await button("Suggest checks").click()
  await panel.waitFor()
  assert(await panel.evaluate((e) => document.activeElement === e))
  assert.deepEqual(calls, ["GET /feed"])
  assert.equal(await rules.count(), 2)
  assert.equal(await page.getByLabel("Expected status").inputValue(), "201")
  await panel.getByText(/expects HTTP 201. The endpoint returned 200/).waitFor()
  await panel.getByText(/look(s)? private/).waitFor()
  await panel.getByText(/keys are hidden/).waitFor()
  const total = panel.getByRole("checkbox", { name: /^\/total/ })
  assert(await total.isDisabled())
  assert(!(await total.isChecked()))
  await panel.getByText(/Already in your checks/).waitFor()
  const list = panel.getByRole("group", { name: "Every item in /items" })
  await list.getByText(/Text in 1 item and null in 1/).waitFor()
  await accessible(page)
  await fits(page)
  for (const width of [320, 1320]) {
    await page.setViewportSize({ width, height: 900 })
    await accessible(page)
    if (process.env.QA_SHOTS) await page.screenshot({ path: process.env.QA_SHOTS + "/" + width + ".png", fullPage: true })
  }

  // Discarding changes nothing. A second read needs a second click.
  await button("Discard suggestions").click()
  await panel.waitFor({ state: "hidden" })
  assert.equal(await rules.count(), 2)
  await page.waitForFunction(() =>
    document.activeElement instanceof HTMLButtonElement && document.activeElement.textContent?.includes("Suggest checks"),
  )
  assert.equal(calls.length, 1)
  await page.keyboard.press("Enter")
  await panel.waitFor()
  assert.equal(calls.length, 2)
  await list.getByRole("checkbox", { name: /^\/owner/ }).uncheck()
  await panel.getByRole("checkbox", { name: /^\/balances/ }).uncheck()
  await button(/^Add \d+ checks$/).click()
  await panel.waitFor({ state: "hidden" })
  await page.getByRole("status").getByText(/8 checks added/).waitFor()
  assert.equal(await rules.count(), 10)
  assert.equal(await rules.first().getByLabel("Maximum size (bytes)").inputValue(), "4096")
  await page.waitForFunction(() => document.activeElement?.closest(".api-rule")?.textContent?.includes("Check 3"))
  assert.equal(calls.length, 2)
  assert.equal(cases().length, 0)
  assert.equal(history().length, 0)
  assert.deepEqual(config(), before)

  // Added checks are ordinary rows. Tighten one before saving.
  const index = await rules.evaluateAll((rows) =>
    rows.findIndex(
      (row) =>
        row.querySelector("select")!.value === "type" &&
        [...row.querySelectorAll("input")].some((input) => input.value === "/id"),
    ),
  )
  await rules.nth(index).getByLabel("Expected type").selectOption("integer")
  await page.getByLabel("Expected status").fill("200")
  await button("Preview test").click()
  await page.getByText("Every item in items must have id of type integer.").waitFor()
  await page.getByText("Every item in items must include name.").waitFor()
  await accessible(page)
  await page.getByLabel("Test name").fill("feed-contract")
  await button("Save test").click()
  await page.getByRole("checkbox", { name: "feed-contract" }).waitFor()
  assert.equal(calls.length, 2)
  assert.equal(loadCase("feed-contract").request.probes?.length, 11)

  async function run(expected: string) {
    const known = new Set(history().map((r) => r.id))
    await page.goto(ui.url + "/#runs/deployment/shop")
    await button("Run checks").click()
    await page.waitForURL(/#runs\/report\//)
    for (let i = 0; i < 150; i++) {
      const done = history().find((r) => !known.has(r.id) && r.ended)
      if (done) {
        const result = getRun(done.id)
        assert.equal(result.verdict, expected, JSON.stringify(result.rows))
        return result
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.fail("The run did not finish.")
  }
  await run("pass")
  const same = original()
  same.items.push({ id: 77, name: "New", owner: null })
  same.total = 50
  site.body = same
  await run("pass")
  const missing = original() as { items: { id?: number }[] }
  delete missing.items[1]!.id
  site.body = missing
  const failed = await run("fail")
  assert(failed.rows.some((r) => r.status === "fail" && /lacked the field/.test(r.actual)))
  const wrong = original() as { items: { id: unknown }[] }
  wrong.items[0]!.id = "1"
  site.body = wrong
  assert((await run("fail")).rows.some((r) => r.status === "fail" && /had type string/.test(r.actual)))
  assert.equal(calls.length, 6)

  assert.equal(wire.filter((text) => text.includes("suggestions")).length, 2)
  assert.doesNotMatch(wire.join("\n"), /canary|127\.0\.0\.1/i)
  assert.doesNotMatch(stored(temp), /canary/i)
  assert.deepEqual(errors, [])
})

test("changed endpoints, failed reads and leaving the page never add checks", { timeout: 60000 }, async (t) => {
  const { page, calls, site, errors, button, panel, endpoint, rules } = await fixture(t, "moving")
  const saved = cases()
  await endpoint.selectOption("feed")
  await button("Add check").click()
  const alert = page.getByRole("alert")
  // Wait for the form to learn which address it represents.
  await page.waitForLoadState("networkidle")

  move("moving", "/second")
  await button("Suggest checks").click()
  await alert.getByText(/Nothing was read/).waitFor()
  assert.deepEqual(calls, [])

  site.before = async () => move("moving", "/third")
  await button("Suggest checks").click()
  await alert.getByText(/changed while/).waitFor()
  assert.deepEqual(calls, ["GET /second"])
  assert.equal(await panel.count(), 0)

  site.before = async () => {}
  await button("Suggest checks").click()
  await panel.waitFor()
  move("moving", "/fourth")
  await button(/^Add \d+ checks$/).click()
  await alert.getByText(/No checks were added/).waitFor()
  assert.deepEqual(calls, ["GET /second", "GET /third"])
  assert.equal(await panel.count(), 0)
  assert.equal(await rules.count(), 1)

  site.status = 503
  await button("Suggest checks").click()
  await alert.getByText(/HTTP 503/).waitFor()
  await accessible(page)

  site.status = 200
  await button("Suggest checks").click()
  await panel.waitFor()
  await endpoint.selectOption("entry")
  await panel.waitFor({ state: "hidden" })
  assert.equal(await rules.count(), 1)
  assert.equal(calls.length, 4)

  // One click is one request, and the form is locked until it answers.
  let release = () => {}
  site.before = () => new Promise<void>((resolve) => (release = resolve))
  await button("Suggest checks").dblclick()
  await page.getByText("Reading the endpoint once…").waitFor()
  assert(await button("Preview test").isDisabled())
  assert(await endpoint.isDisabled())
  while (calls.length < 5) await new Promise((r) => setTimeout(r, 10))
  await page.getByRole("link", { name: "Back to deployment" }).click()
  await page.getByRole("link", { name: "New API test" }).waitFor()
  release()
  assert.equal(calls.length, 5)
  assert.deepEqual(cases(), saved)
  assert.deepEqual(errors, [])
})

test("the check limit blocks an oversized selection instead of trimming it", { timeout: 60000 }, async (t) => {
  const { page, errors, button, panel, endpoint, rules } = await fixture(t, "full")
  await endpoint.selectOption("feed")
  for (let i = 0; i < 34; i++) await button("Add check").click()
  await button("Suggest checks").click()
  await panel.getByText(/room for 5 checks/).waitFor()
  assert(await button(/^Add \d+ checks$/).isDisabled())
  for (const box of await panel.getByRole("checkbox").all()) if (await box.isEnabled()) await box.uncheck()
  assert(await button("Choose checks to add").isDisabled())
  await panel.getByRole("checkbox", { name: /^\/items/ }).check()
  await button("Add 1 check").click()
  await panel.waitFor({ state: "hidden" })
  assert.equal(await rules.count(), 35)
  assert.deepEqual(errors, [])
})
