import { browserRuns, hours, minutes, report, running } from "./reports-fixture.ts"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import type { Page, Request } from "playwright-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { forget, updateRecord } from "../src/verify/records.ts"
import { workDir } from "../src/work/artifacts.ts"

const paths = ["/api/work/activity", "/api/work/run-reports"] as const
const pathOf = (r: { url(): string }) => new URL(r.url()).pathname
const focus = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("focus")) })
const settled = (page: Page) => page.evaluate(() => new Promise((done) => setTimeout(done, 100)))

function clear() {
  const file = join(workDir, "verifications.sqlite")
  if (!existsSync(file)) return
  const db = new DatabaseSync(file)
  db.exec("DELETE FROM verification")
  db.close()
}

async function open(t: TestContext, prepare?: (page: Page) => Promise<unknown>) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await prepare?.(page)
  // Returns how both lists were answered.
  const after = async (act: () => Promise<unknown>) => {
    const answers = paths.map((path) => page.waitForResponse((r) => pathOf(r) === path))
    await act()
    return Promise.all(answers.map(async (r) => (await r).status()))
  }
  await after(() => page.goto(ui.url + "/#runs"))
  await page.locator(".result-link").first().waitFor()
  return {
    page, errors,
    refresh: () => after(() => focus(page)),
    visit: (to: string) => after(() => page.evaluate((h) => { location.hash = h }, to)),
    row: (title: string) => page.locator(".result-link").filter({ hasText: title }),
  }
}

test("only an identical list is answered without a body", async (t) => {
  clear()
  report({ title: "First", ago: hours, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  const ui = await serve(0)
  t.after(() => ui.close())
  const key = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)![1]!
  const get = (path: string, tag?: string, own = key) =>
    fetch(ui.url + path, { headers: { "X-QA-Key": own, ...(tag && { "If-None-Match": tag }) } })
  const tags: string[] = []
  for (const path of paths) {
    const full = await get(path)
    const tag = full.headers.get("etag")!
    tags.push(tag)
    assert.equal((await full.json()).length, 1)
    const same = await get(path, tag)
    assert.deepEqual([same.status, await same.text()], [304, ""])
    assert.equal(same.headers.get("cache-control"), "no-store")
    assert.equal((await get(path, '"other"')).status, 200)
    assert.equal((await get(path, tag, "wrong")).status, 403)
  }
  report({ title: "Second", ago: 0, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  for (const [i, path] of paths.entries()) {
    const changed = await get(path, tags[i])
    assert.equal(changed.status, 200)
    assert.equal((await changed.json()).length, 2)
  }
  // Lists that are not polled stay as they were.
  for (const path of ["/api/work", "/api/work/activity/older"]) assert.equal((await get(path)).headers.get("etag"), null)
})

test("an unchanged list is not sent again and every change still arrives", { timeout: 60000 }, async (t) => {
  clear()
  const [run] = await browserRuns(1, () => ({ goal: "Cart page", ago: hours }))
  const parent = report({ title: "Nightly", ago: hours, sites: [{ id: "shop", checks: { cart: "pass" }, runs: [run!] }] })
  const job = running({ title: "Release", ago: 3 * minutes, sites: ["a", "b"].map((id) => ({ id, checks: { health: "pass" } })) })
  const { page, errors, refresh, visit, row } = await open(t)
  const nested = page.getByRole("button", { name: "1 run in Nightly" })
  await nested.click()
  assert.deepEqual(await refresh(), [304, 304])
  const child = page.locator('.result-runs a[href="#runs/' + run + '"]')
  assert(await child.isVisible())

  job.targets[0]!.phase = "measured"
  updateRecord(job)
  assert.equal((await refresh())[0], 200)
  await row("Release").filter({ hasText: "1 of 2 done" }).waitFor()
  assert.deepEqual(await refresh(), [304, 304])

  // Results keeps its copies while another page is open.
  await child.click()
  await page.locator(".result-parent").getByRole("link", { name: "Nightly" }).waitFor()
  assert.deepEqual(await visit("#runs"), [304, 304])
  await child.waitFor()

  // Without its report, the run stands alone.
  forget(parent)
  assert.deepEqual(await refresh(), [200, 200])
  await row("Nightly").waitFor({ state: "detached" })
  await row("Single run").waitFor()
  // The copies are never written to browser storage.
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /Release|Nightly/)
  assert.deepEqual(errors, [])
})

test("a failed, cancelled or late answer never replaces the current list", { timeout: 60000 }, async (t) => {
  clear()
  report({ title: "First", ago: hours, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  const { page, errors, refresh, row } = await open(t, (page) => page.addInitScript(() => {
    // Lets a test hold the step between an answer and its tag.
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (...input) => {
      const hash = await digest(...input)
      const text = new TextDecoder().decode(input[1] as Uint8Array<ArrayBuffer>)
      const { hold } = window as { hold?: { text: string; reached: boolean; wait: Promise<void> } }
      if (hold && text.startsWith("[") && text.includes(hold.text) && !hold.reached) {
        hold.reached = true
        await hold.wait
      }
      return hash
    }
  }))
  const sent: Request[] = []
  page.on("request", (r) => { if (paths.some((path) => path === pathOf(r))) sent.push(r) })
  const tags = () => sent.slice(-2).map((r) => !!r.headers()["if-none-match"])
  assert.deepEqual(await refresh(), [304, 304])

  // After a failure of either list, ask for both again.
  for (const path of paths)
    for (const reply of [{ status: 400, json: { error: "Ledger is busy." } }, { status: 200, body: "[" }]) {
      await page.route("**" + path, (route) => route.fulfill(reply), { times: 1 })
      await refresh()
      await page.getByRole("alert").getByText("Could not refresh results.").waitFor()
      assert(await row("First").isVisible())
      assert.deepEqual(await refresh(), [200, 200])
      assert.deepEqual(tags(), [false, false])
      await page.getByRole("alert").waitFor({ state: "detached" })
      assert.deepEqual(await refresh(), [304, 304])
    }

  // A newer refresh cancels one that is still waiting, without an error.
  let arrived = () => {}
  let release = () => {}
  const reached = new Promise<void>((done) => { arrived = done })
  const released = new Promise<void>((done) => { release = done })
  await page.route("**" + paths[0], async (route) => {
    arrived()
    await released
    await route.abort().catch(() => {})
  }, { times: 1 })
  const cancelled = page.waitForEvent("requestfailed", (r) => pathOf(r) === paths[0])
  await focus(page)
  await reached
  report({ title: "Second", ago: 30 * minutes, sites: [{ id: "shop", checks: { search: "pass" } }] })
  assert.deepEqual(await refresh(), [200, 200])
  assert.match((await cancelled).failure()!.errorText, /ABORTED/)
  release()
  await row("Second").waitFor()
  assert.equal(await page.getByRole("alert").count(), 0)
  assert.deepEqual(await refresh(), [304, 304])

  // The answer is complete, so aborting cannot reject it any more.
  const third = report({ title: "Third", ago: 20 * minutes, sites: [{ id: "shop", checks: { login: "pass" } }] })
  await page.evaluate(() => {
    const wait = new Promise<void>((done) => Object.assign(window, { letGo: done }))
    Object.assign(window, { hold: { text: "Third", reached: false, wait } })
  })
  await focus(page)
  await page.waitForFunction(() => (window as unknown as { hold: { reached: boolean } }).hold.reached)
  forget(third)
  report({ title: "Fourth", ago: 10 * minutes, sites: [{ id: "shop", checks: { users: "pass" } }] })
  await refresh()
  await row("Fourth").waitFor()
  await page.evaluate(() => (window as unknown as { letGo: () => void }).letGo())
  await settled(page)
  assert.equal(await row("Third").count(), 0)
  assert(await row("Fourth").isVisible())
  assert.deepEqual(await refresh(), [304, 304])
  assert.deepEqual(errors, [])
})
