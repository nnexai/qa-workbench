import { complete, hours, running } from "./reports-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { finishRecord, requestStop } from "../src/verify/records.ts"

test("a service restart leaves the current draft alone and offers to reload the same screen", async (t) => {
  let ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } })
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const address = page.getByLabel("Page or API address")
  const reload = page.getByRole("button", { name: "Reload Workbench" })
  const refresh = () => page.evaluate(() => { window.dispatchEvent(new Event("focus")) })
  const header = page.locator("header.top")
  const status = header.locator("a.header-status")
  await page.goto(ui.url + "/#apps")
  const draft = "https://example.test/unsaved"
  await address.fill(draft)
  assert.equal(await reload.count(), 0)
  const port = Number(new URL(ui.url).port)
  await ui.close()
  ui = await serve(port)
  await refresh()
  await reload.waitFor()
  assert.equal(await address.inputValue(), draft)
  const stale = await page.evaluate(async () => {
    const key = document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content
    const response = await fetch("/api/verify/plan", {
      method: "POST",
      headers: { "X-QA-Key": key, "Content-Type": "application/json" },
      body: "{}",
    })
    return response.status
  })
  assert.equal(stale, 403)
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await Promise.all([page.waitForEvent("load"), reload.click()])
  await address.waitFor()
  assert.equal(page.url(), ui.url + "/#apps")
  assert.equal(await reload.count(), 0)

  // A phone run has no active browser. The header should still lead to
  // its report, including while a stop request waits for the worker.
  const phone = running({ ago: hours, sites: [{ kind: "android", id: "phone", checks: {} }] })
  await refresh()
  await status.waitFor()
  assert.equal(await status.getAttribute("href"), "#runs/report/" + phone.id)
  assert.equal(await status.innerText(), "Running")
  const input = { ago: hours, sites: [{ id: "shop", checks: { health: "pass" as const } }] }
  const other = running(input)
  await refresh()
  await header.locator('a.header-status[href="#runs"]').waitFor()
  complete(other, input)
  requestStop(phone.id)
  await refresh()
  await header.getByText("Stopping").waitFor()
  assert.equal(await status.getAttribute("href"), "#runs/report/" + phone.id)
  await fits(page)
  finishRecord(phone.id, undefined, "Stopped")
  await refresh()
  await header.getByText("Local", { exact: true }).waitFor()
  assert.equal(await status.count(), 0)
  assert.deepEqual(errors, [])
})
