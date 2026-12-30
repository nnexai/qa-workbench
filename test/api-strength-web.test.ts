import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { cases, loadCase } from "../src/local.ts"
import { history } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { catalog, site, status, stored } from "./api-strength-fixture.ts"
import { accessible, fits } from "./web-checks.ts"

test("a saved API test is checked on request and its copy is reviewed before saving", { timeout: 60000 }, async (t) => {
  const { calls, reply, save } = await site(t, "shop")
  await save("feed", [status, { op: "exists", path: "/items/0/id" }])
  await save("two", [status, { ...status, source: "build" }])
  const original = loadCase("feed")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  const wire: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("response", (r) => {
    if (r.url().includes("/api/api-strength/")) void r.text().then((text) => wire.push(text))
  })
  const shot = async (name: string) => {
    if (process.env.QA_SHOTS) await page.screenshot({ path: process.env.QA_SHOTS + "/" + name + ".png", fullPage: true })
  }
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true })
  const heading = (name: string | RegExp) => page.getByRole("heading", { name })

  await page.goto(ui.url + "/#runs/deployment/shop")
  await page.evaluate(axe.source)
  const link = page.getByRole("link", { name: "Check reliability of feed" })
  await link.waitFor()
  assert.equal(await page.getByRole("link", { name: /^Check reliability/ }).count(), 1)
  await accessible(page)
  await fits(page)
  await shot("row")
  await link.click()
  await heading("What will be tried").waitFor()
  await accessible(page)
  await fits(page)
  await shot("plan")
  assert.deepEqual(calls, [])

  // One click is one request.
  let release = () => {}
  reply.before = () => new Promise<void>((resolve) => (release = resolve))
  await button("Read once and try changes").dblclick()
  await page.getByRole("status").getByText(/then trying the changes/).waitFor()
  assert(await button("Reading once…").isDisabled())
  while (!calls.length) await new Promise((r) => setTimeout(r, 10))
  release()
  reply.before = async () => {}
  await heading(/^The test would still pass after \d+ changes$/).waitFor()
  assert.match((await page.evaluate(() => document.activeElement?.textContent)) ?? "", /still pass/)
  assert.deepEqual(calls, ["GET /feed"])
  await page.getByText("/id is missing from the last item of /items").waitFor()
  const first = page.getByRole("checkbox", { name: /Every item in items must include id/ })
  assert(await first.isChecked())
  const optional = page.getByRole("group", { name: /^Optional/ }).getByRole("checkbox")
  for (const box of await optional.all()) assert(!(await box.isChecked()))
  for (const width of [320, 1320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.locator(".strength details").evaluateAll((all) => all.forEach((e) => ((e as HTMLDetailsElement).open = true)))
    await accessible(page)
    await shot("result-" + width)
  }
  await fits(page)

  await first.uncheck()
  for (const box of await page.getByRole("group", { name: "Stop missed changes" }).getByRole("checkbox").all()) await box.uncheck()
  assert(await button("Choose checks to add").isDisabled())
  await first.check()
  await button("Open a copy with 2 new checks").click()
  const dialog = page.getByRole("dialog")
  const json = JSON.parse(await dialog.locator("textarea").inputValue())
  assert.deepEqual(json.probes.map((p: any) => p.id), ["check-1", "check-2", "added-1", "added-2"])
  assert.deepEqual(loadCase("feed"), original)
  assert.equal(cases().length, 2)
  assert.equal(history().length, 0)
  assert.equal(calls.length, 1)
  await page.waitForLoadState("networkidle")
  assert.doesNotMatch(wire.join("\n"), /canary/i)
  assert.doesNotMatch(stored(temp), /canary/i)
  assert.deepEqual(errors, [])
})

test("a changed test, a failing response and an ineligible test are explained", { timeout: 60000 }, async (t) => {
  const { calls, reply, save } = await site(t, "moving")
  await save("feed", [status])
  await save("two", [status, { ...status, source: "build" }])
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 825 } })
  page.setDefaultTimeout(9000)
  await page.goto(ui.url + "/#runs/strength/two")
  await page.evaluate(axe.source)
  await page.getByRole("alert").getByText(/reads 2 endpoints/).waitFor()
  assert.equal(await page.getByRole("button", { name: /Read once/ }).count(), 0)
  await accessible(page)

  await page.goto(ui.url + "/#runs/strength/feed")
  const read = page.getByRole("button", { name: "Read once and try changes" })
  await read.waitFor()
  await save("feed", [status, { op: "equals", path: "/total", value: 2 }])
  await read.click()
  await page.getByRole("alert").getByText(/Nothing was read/).waitFor()
  await page.getByText("/total equals 2.").waitFor()
  assert.deepEqual(calls, [])

  reply.body = JSON.stringify({ ...catalog(), total: 3 })
  await read.click()
  await page.getByRole("heading", { name: "The test fails on the current response" }).waitFor()
  await page.getByText(/No changes were tried/).waitFor()
  assert.equal(await page.getByRole("checkbox").count(), 0)
  await accessible(page)
  await fits(page)

  // Advice from an older definition cannot be applied to a newer one.
  reply.body = JSON.stringify(catalog())
  await page.getByRole("button", { name: "Read again" }).click()
  const copy = page.getByRole("button", { name: /^Open a copy/ })
  await copy.waitFor()
  await save("feed", [status])
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.getByText(/saved test changed after this reading/).waitFor()
  assert(await copy.isDisabled())
  assert.equal(calls.length, 2)
})
