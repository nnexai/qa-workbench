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

test("the header follows the open report as soon as it ends", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 360, height: 760 } })
  page.setDefaultTimeout(10000)
  // Without the catalog poll, only the report itself can update the header.
  await page.addInitScript(() => {
    const original = window.setInterval
    window.setInterval = ((run: TimerHandler, ms?: number, ...args: unknown[]) =>
      ms === 7000 ? 0 : original(run, ms, ...args)) as typeof window.setInterval
  })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  let reads = 0
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/catalog") reads++
  })
  const header = page.locator("header.top")
  const status = header.locator("a.header-status")
  const stop = page.getByRole("button", { name: "Stop verification" })
  const polled = (id: string) => page.waitForResponse((r) => new URL(r.url()).pathname === "/api/verify/" + id)
  const input = (check: "pass" | "fail") => ({ ago: hours, sites: [{ id: "shop", checks: { health: check } }] })

  // Opens a running report and checks that its own polling leaves the catalog alone.
  async function open(route: string, id: string) {
    await page.goto(ui.url + "/" + route + id)
    await stop.waitFor()
    await status.waitFor()
    await page.waitForLoadState("networkidle")
    const before = reads
    await polled(id)
    await polled(id)
    assert.equal(reads, before)
    return before
  }
  // One read follows the end of a report. Nothing repeats after that.
  async function settled(before: number) {
    await stop.waitFor({ state: "detached" })
    await page.waitForTimeout(1500)
    assert.equal(reads, before + 1)
  }

  for (const [route, check] of [["#runs/report/", "pass"], ["#projects/verify/", "fail"]] as const) {
    const p = running(input(check))
    const before = await open(route, p.id)
    complete(p, input(check))
    await page.getByRole("button", { name: "Recheck evidence" }).waitFor()
    await status.waitFor({ state: "detached" })
    await settled(before)
  }

  const stopping = running(input("pass"))
  const started = await open("#runs/report/", stopping.id)
  await stop.click()
  await header.getByText("Stopping", { exact: true }).waitFor()
  assert.equal(reads, started + 1)
  finishRecord(stopping.id, undefined, "Stopped")
  await status.waitFor({ state: "detached" })
  await settled(started + 1)

  // An interrupted report has no verdict. Another active job stays in the header.
  const ended = running(input("pass"))
  const other = running(input("pass"))
  const before = await open("#runs/report/", ended.id)
  assert.equal(await status.getAttribute("href"), "#runs")
  finishRecord(ended.id, undefined, "Stopped")
  await page.getByRole("heading", { name: "Interrupted" }).waitFor()
  await header.locator(`a.header-status[href="#runs/report/${other.id}"]`).waitFor()
  assert.equal(await status.innerText(), "Running")
  await settled(before)
  finishRecord(other.id, undefined, "Stopped")
  assert.deepEqual(errors, [])
})
