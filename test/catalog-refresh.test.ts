import { clear, register } from "./android-apps-fixture.ts"
import { browserRuns, complete, hours, minutes, report, running } from "./reports-fixture.ts"
import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import type { Page, Response } from "playwright-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { config, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { updateRecord } from "../src/verify/records.ts"

const isCatalog = (r: Response) => r.url().endsWith("/api/catalog")
const sites = (...names: string[]) =>
  saveConfig(configSchema.parse({ ...config(), environments: Object.fromEntries(names.map((n) => [n, { url: `https://${n}.invalid/` }])) }))
const keyOf = async (url: string) => (await (await fetch(url)).text()).match(/name="qa-key" content="([^"]+)"/)![1]!

async function open(t: TestContext, hash: string, prepare?: (page: Page) => Promise<unknown>) {
  let ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.clock.install()
  await prepare?.(page)
  await Promise.all([page.waitForResponse(isCatalog), page.goto(ui.url + "/" + hash)])
  await page.locator("main h1").first().waitFor()
  // Each action reports how its catalog request was answered.
  const after = async (act: () => Promise<unknown>) => (await Promise.all([page.waitForResponse(isCatalog), act()]))[0].status()
  return {
    page, errors,
    poll: () => after(() => page.clock.runFor(7000)),
    focus: () => after(() => focus(page)),
    visit: (to: string) => after(() => page.evaluate((h) => { location.hash = h }, to)),
    restart: async () => {
      const port = Number(new URL(ui.url).port)
      await ui.close()
      ui = await serve(port)
    },
  }
}
const focus = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("focus")) })

test("only an identical catalog is answered without a body", async (t) => {
  sites("shop")
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = await keyOf(ui.url)
  const get = (headers: Record<string, string>) => fetch(ui.url + "/api/catalog", { headers })
  const own = { "X-QA-Key": key }
  const full = await get(own)
  const tag = full.headers.get("etag")!
  const text = await full.text()
  assert.equal(full.status, 200)
  assert(!text.includes(key))
  // Existing clients send no tag and always get everything.
  assert.equal(await (await get(own)).text(), text)

  for (let i = 0; i < 3; i++) {
    const same = await get({ ...own, "If-None-Match": tag })
    assert.deepEqual([same.status, await same.text()], [304, ""])
    for (const name of ["cache-control", "x-content-type-options", "content-security-policy", "etag"])
      assert.equal(same.headers.get(name), full.headers.get(name), name)
    assert.equal(same.headers.get("cache-control"), "no-store")
  }
  for (const other of ['"other"', "*", ""]) assert.equal((await get({ ...own, "If-None-Match": other })).status, 200)
  // A known tag does not replace the key.
  assert.equal((await get({ "If-None-Match": tag })).status, 403)

  // A window from before a restart must hear about it, whatever it holds.
  const stale = { "X-QA-Key": "earlier", "Sec-Fetch-Site": "same-origin" }
  const told = await get({ ...stale, "If-None-Match": tag })
  assert.equal(told.status, 200)
  assert.equal((await told.json()).restarted, true)
  const again = await get({ ...stale, "If-None-Match": told.headers.get("etag")! })
  assert.equal(again.status, 304)
  assert.equal((await get({ ...own, "If-None-Match": told.headers.get("etag")! })).status, 200)

  sites("shop", "added")
  const changed = await get({ ...own, "If-None-Match": tag })
  assert.equal(changed.status, 200)
  assert((await changed.text()).includes("added.invalid"))
  sites("shop")
  assert.equal((await get({ ...own, "If-None-Match": tag })).status, 304)
})

test("progress, reports and apps stay live while the catalog is unchanged", { timeout: 60000 }, async (t) => {
  clear()
  sites("shop")
  const input = { title: "Nightly", ago: 3 * minutes, sites: ["a", "b", "c"].map((id) => ({ id, checks: { health: "pass" as const } })) }
  const job = running(input)
  const { page, errors, poll, focus, visit } = await open(t, "#runs")
  const row = page.locator(".result-link").filter({ hasText: "Nightly" })
  const status = page.locator("header.top a.header-status")
  await row.filter({ hasText: "0 of 3 done" }).waitFor()
  assert.equal(await poll(), 304)
  // The catalog knows that a report is running, but not how far it is.
  for (const [done, refresh] of [[1, poll], [2, focus]] as const) {
    job.targets.forEach((target, i) => { target.phase = i < done ? "measured" : i === done ? "running" : "pending" })
    updateRecord(job)
    assert.equal(await refresh(), 304)
    await row.filter({ hasText: done + " of 3 done" }).waitFor()
  }
  assert.equal(await status.innerText(), "Running")
  complete(job, input)
  assert.equal(await poll(), 200)
  await row.filter({ hasText: "Passed" }).waitFor()
  await status.waitFor({ state: "detached" })
  assert.equal(await poll(), 304)
  report({ title: "From another terminal", ago: 0, sites: [{ id: "shop", checks: { cart: "fail" } }] })
  assert.equal(await poll(), 304)
  await page.locator(".result-link").filter({ hasText: "From another terminal" }).waitFor()

  assert.equal(await visit("#runs/android"), 304)
  await page.getByRole("heading", { name: "Add your first Android app" }).waitFor()
  register("first-launch", { title: "First launch" })
  assert.equal(await focus(), 304)
  await page.getByRole("link", { name: /timekeeper/i }).first().waitFor()

  // A site, a run and a saved test from elsewhere do change it.
  assert.equal(await visit("#apps"), 304)
  sites("shop", "outlet")
  assert.equal(await focus(), 200)
  await page.getByRole("link", { name: /outlet/ }).first().waitFor()
  await browserRuns(1, () => ({ goal: "Brand new run", ago: hours }))
  assert.equal(await visit("#runs"), 200)
  await page.locator(".result-link").filter({ hasText: "Brand new run" }).waitFor()
  const saved = await plan({ target: "control", goal: "Brand new test", checks: ["render"], widths: [320] })
  storeTest(["fresh-test", frozen(saved), saved.revision])
  assert.equal(await visit("#saved"), 200)
  await page.getByText("Brand new test").first().waitFor()
  assert.equal(await poll(), 304)
  assert.deepEqual(errors, [])
})

test("a failed, late or outdated answer never brings back an old catalog", { timeout: 60000 }, async (t) => {
  sites("shop")
  const { page, errors, focus: refresh, restart } = await open(t, "#apps")
  const link = (name: string) => page.getByRole("link", { name: new RegExp(name) }).first()
  const sent: (string | undefined)[] = []
  page.on("request", (r) => { if (r.url().endsWith("/api/catalog")) sent.push(r.headers()["if-none-match"]) })
  assert.equal(await refresh(), 304)
  assert(sent.at(-1))

  // After a failure, ask for everything again.
  for (const reply of [{ status: 400, json: { error: "Catalog unavailable." } }, { status: 200, body: "{" }]) {
    await page.route("**/api/catalog", (route) => route.fulfill(reply), { times: 1 })
    await refresh()
    await page.getByRole("alert").waitFor()
    assert.equal(await refresh(), 200)
    assert.equal(sent.at(-1), undefined)
    await page.getByRole("alert").waitFor({ state: "detached" })
    assert.equal(await refresh(), 304)
  }

  // Hold an unchanged answer until a newer catalog is on screen.
  let arrived = () => {}
  let release = () => {}
  const reached = new Promise<void>((done) => { arrived = done })
  const released = new Promise<void>((done) => { release = done })
  await page.route("**/api/catalog", async (route) => {
    const response = await route.fetch()
    assert.equal(response.status(), 304)
    arrived()
    await released
    await route.fulfill({ response })
  }, { times: 1 })
  await focus(page)
  await reached
  sites("shop", "outlet")
  assert.equal(await refresh(), 200)
  await link("outlet").waitFor()
  const late = page.waitForResponse(isCatalog)
  release()
  assert.equal((await late).status(), 304)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert(await link("outlet").isVisible())
  assert.equal(await refresh(), 304)
  assert(await link("outlet").isVisible())

  const reload = page.getByRole("button", { name: "Reload Workbench" })
  assert.equal(await reload.count(), 0)
  await restart()
  assert.equal(await refresh(), 200)
  await reload.waitFor()
  // The notice stays while later polls find nothing new.
  assert.equal(await refresh(), 304)
  assert(await reload.isVisible())
  await Promise.all([page.waitForEvent("load"), reload.click()])
  await link("outlet").waitFor()
  assert.equal(await reload.count(), 0)
  assert.deepEqual(errors, [])
})

test("a window that cannot compute a tag still gets every update", { timeout: 60000 }, async (t) => {
  sites("shop")
  // As in a browser that reaches a forwarded port over plain HTTP.
  const { page, errors, poll, focus } = await open(t, "#apps", (page) =>
    page.addInitScript(() => Object.defineProperty(Crypto.prototype, "subtle", { value: undefined })))
  assert.equal(await page.evaluate(() => typeof crypto.subtle), "undefined")
  assert.equal(await poll(), 200)
  sites("shop", "outlet")
  assert.equal(await focus(), 200)
  await page.getByRole("link", { name: /outlet/ }).first().waitFor()
  assert.equal(await page.getByRole("alert").count(), 0)
  assert.deepEqual(errors, [])
})
