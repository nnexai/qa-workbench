import {
  browserRuns, complete, days, hours, interrupted, minutes, phone, report, running,
} from "./reports-fixture.ts"
import { register } from "./verify-fixture.ts"
import { git, linux } from "./work-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { forget } from "../src/verify/records.ts"
import { activity } from "../src/work/activity.ts"
import { workDir } from "../src/work/artifacts.ts"
import { submit, submitTrial } from "../src/work/dispatch.ts"
import { planWork } from "../src/work/projects.ts"
import { enqueue } from "../src/work/store.ts"

const ledger = () => new DatabaseSync(join(workDir, "verifications.sqlite"))
const entry = (id: string) => activity().find((item) => item.id === id)!
function clear() {
  const db = ledger()
  db.exec("DELETE FROM verification")
  db.close()
}

test("a failed report needs attention until a newer one repeats every check that did not pass", () => {
  const failed = report({ ago: 9 * hours, sites: [
    { id: "shop", checks: { cart: "fail", search: "pass", login: "review" } },
    { id: "admin", checks: { users: "pass" } },
  ] })
  assert.equal(entry(failed).attention, true)
  const settledBy = (id: string) => entry(id).newer?.id

  // Other sites, part of the failure or no result at all cannot settle it.
  report({ ago: 8 * hours, sites: [{ id: "other", checks: { cart: "pass", login: "pass" } }] })
  report({ ago: 7 * hours, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  report({ ago: 6 * hours, sites: [{ id: "shop", checks: { cart: "pass", login: "inconclusive" } }] })
  interrupted({ ago: 5 * hours, sites: [{ id: "shop", checks: {} }] })
  const active = running({ ago: 4 * hours, sites: [{ id: "shop", checks: {} }] })
  // An earlier report cannot either, even if it is stored later.
  report({ ago: 20 * hours, sites: [{ id: "shop", checks: { cart: "pass", login: "pass" } }] })
  assert.equal(settledBy(failed), undefined)
  assert.equal(entry(failed).attention, true)

  // The passing site and the passing test need no repeat.
  const again = report({ ago: 3 * hours, sites: [{ id: "shop", checks: { cart: "fail", login: "pass" } }] })
  assert.deepEqual(entry(failed).newer, { id: again, status: "fail" })
  assert.deepEqual([entry(failed).attention, entry(failed).status], [false, "fail"])
  assert.deepEqual([entry(again).attention, entry(again).newer], [true, undefined])
  const fixed = report({ ago: 2 * hours, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  assert.equal(settledBy(again), fixed)
  // The note is about these checks, not about another site in that report.
  forget(fixed)
  const wide = report({ ago: hours, sites: [{ id: "shop", checks: { cart: "pass" } }, { id: "admin", checks: { users: "fail" } }] })
  assert.deepEqual(entry(again).newer, { id: wide, status: "pass" })
  assert.equal(entry(wide).attention, true)
  forget(wide)
  assert.equal(entry(again).attention, true)

  // A journey is one check. An interrupted one waits for any later result.
  const broken = phone({ ago: 90 * minutes, version: "1.0", passes: false })
  assert.equal(entry(broken).attention, true)
  const works = phone({ ago: 60 * minutes, version: "1.1", passes: true })
  assert.equal(settledBy(broken), works)

  // Active work leads and a finished report is ordered by when it ended.
  assert.equal(activity()[0]!.id, active.id)
  complete(active, { ago: 2 * minutes, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  assert.equal(activity()[0]!.id, active.id)

  // One unreadable result must not hide the other reports or invent detail.
  const db = ledger()
  db.prepare("UPDATE verification SET result='{\"items\":[' WHERE id=?").run(failed)
  db.prepare("UPDATE verification SET result='null' WHERE id=?").run(works)
  db.close()
  assert.equal(entry(failed).checks, undefined)
  assert.equal(entry(failed).attention, true)
  assert.equal(entry(broken).attention, true)
  clear()
})

async function open(t: TestContext, viewport: { width: number; height: number }) {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#runs")
  const reports = page.getByRole("region", { name: "Recent reports" })
  await reports.locator(".report-row").first().waitFor()
  await page.evaluate(axe.source)
  return { ui, page, reports, errors, rows: reports.locator(".report-row") }
}
const refresh = (page: Page) => Promise.all([
  page.waitForResponse((r) => r.url().endsWith("/api/work/activity")),
  page.evaluate(() => window.dispatchEvent(new Event("focus"))),
])
const all = { cart: "pass", login: "pass" } as const

test("a busy history keeps new results, open problems and the open run in view", { timeout: 60000 }, async (t) => {
  clear()
  for (let i = 60; i > 2; i--)
    report({ title: "Nightly " + i, ago: i * days, sites: [{ id: "shop", checks: { ...all, cart: i % 5 ? "pass" : "fail" } }] })
  const long = "Regional storefront after the payment provider migration and the second rollback of the week"
  const broken = report({ title: long, ago: 2 * hours, sites: [
    { id: "shop", checks: all }, { id: "admin", checks: { users: "fail" } }, { id: "a-long-regional-environment-name-for-this-test", checks: all },
  ] })
  phone({ ago: hours, version: "4.2", passes: true })
  running({ title: "Release 43", ago: 3 * minutes, sites: [{ id: "shop", checks: all }, { id: "admin", checks: all }] }, 1)
  const ids = await browserRuns(210, (i) => i < 12
    ? { goal: "Old " + i, ago: 10 * days, pin: "Baseline " + i }
    : { goal: "Release page " + i, ago: i * hours })
  const { page, reports, rows, errors, ui } = await open(t, { width: 1320, height: 900 })
  const button = (name: string | RegExp) => reports.getByRole("button", { name })

  assert.match(await rows.first().innerText(), /Running[\s\S]*Release 43[\s\S]*1 of 2 done/)
  assert.equal(await rows.count(), 6)
  // Of all the older failures, only the one nothing repeated is still open.
  await button("Needs attention 1").click()
  assert.deepEqual(await rows.evaluateAll((a) => a.map((x) => x.getAttribute("href"))), ["#runs/report/" + broken])
  assert.match(await rows.first().innerText(), /admin did not pass/)

  // The filter survives a visit to the report.
  await rows.first().click()
  await page.getByRole("link", { name: "All runs" }).click()
  await rows.first().waitFor()
  assert.equal(await button("Needs attention 1").getAttribute("aria-pressed"), "true")
  await button("Clear filters").click()
  await reports.getByLabel("Report type").selectOption("android")
  assert.match(await rows.first().innerText(), /Phone 4\.2/)
  assert.equal(await rows.count(), 1)
  await reports.getByLabel("Search reports").fill("nowhere")
  await reports.getByText("No reports match these filters.").waitFor()
  await accessible(page)
  await button("Clear filters").click()
  await reports.getByLabel("Search reports").fill("nightly 45 failed")
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().innerText(), /Failed when recorded[\s\S]*Passed in a newer report/)
  await reports.getByLabel("Search reports").fill(broken.slice(0, 8))
  assert.equal(await rows.first().getAttribute("href"), "#runs/report/" + broken)
  assert.equal(await rows.count(), 1)
  await reports.getByLabel("Search reports").fill("")

  // Long lists grow in steps and close again without losing the button.
  await button("Show 20 more reports").click()
  assert.equal(await rows.count(), 26)
  for (let i = 0; i < 2; i++) await button(/Show (20 more|all)/).click()
  assert.equal(await rows.count(), 61)
  await button("Show fewer reports").click()
  assert.equal(await rows.count(), 6)
  assert.equal(await button("Show 20 more reports").evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    return top >= 0 && bottom <= innerHeight
  }), true)

  // Two pins stay close. The open run is visible in its list.
  const items = page.locator(".run-items .item")
  assert.equal(await page.locator(".item.pinned").count(), 2)
  const inside = () => page.evaluate(() => {
    const box = document.querySelector(".run-items")!.getBoundingClientRect()
    const run = document.querySelector(".item.active")!.getBoundingClientRect()
    return run.top >= box.top && run.bottom <= box.bottom
  })
  assert.equal(await inside(), true)
  assert.equal(await items.count(), 10)
  await page.getByRole("button", { name: "Pinned", exact: true }).click()
  assert.equal(await page.locator(".item.pinned").count(), 10)
  await page.getByRole("button", { name: "Next page" }).click()
  assert.equal(await page.locator(".item.pinned").count(), 2)
  await page.getByRole("button", { name: "Show the open run" }).click()
  assert.equal(await inside(), true)
  // A direct link to a much older run finds its row without moving the page.
  await page.goto(ui.url + "/#runs/" + ids[190])
  await page.locator(".item.active").getByText("Release page 190").waitFor()
  assert.equal(await inside(), true)
  assert.equal(await page.evaluate(() => scrollY), 0)

  await page.goto(ui.url + "/#runs")
  await rows.first().waitFor()
  await fits(page)
  for (const width of [320, 390, 812, 1320]) {
    await page.setViewportSize({ width, height: 825 })
    await accessible(page)
    const small = await page.locator(".top .primary, .report-tools :is(button, input, select), .report-row").evaluateAll((all) =>
      all.filter((el) => el.closest("a, label, button, select, .report-row")!.getBoundingClientRect().height < 24).length)
    assert.equal(small, 0)
  }
  assert.equal(await page.getByRole("button", { name: "New test" }).count(), 0)
  assert.equal(await page.locator(".run-actions").count(), 0)
  await page.getByRole("link", { name: "Test a deployment" }).click()
  await page.getByRole("heading", { name: "Android apps" }).waitFor()
  assert.deepEqual(errors, [])
})

test("live updates wait while the list is in use and leave the open run alone", { timeout: 60000 }, async (t) => {
  clear()
  for (let i = 9; i > 1; i--) report({ title: "Earlier " + i, ago: i * days, sites: [{ id: "site-" + i, checks: all }] })
  const input = { title: "Release 50", ago: 4 * minutes, took: 4 * minutes, sites: [{ id: "shop", checks: all }] }
  const job = running(input)
  await browserRuns(3, (i) => ({ goal: "Reading page " + i, ago: (i + 1) * hours }))
  const { page, reports, rows, errors } = await open(t, { width: 1320, height: 900 })
  const top = () => rows.evaluateAll((all) => all.map((el) => [el.getAttribute("href"), Math.round(el.getBoundingClientRect().top)]))
  const reading = await page.locator(".report-header h1").innerText()
  assert.equal(await reports.locator(".report-new").count(), 0)

  // The row changes where it stands. A new one waits for the pointer.
  await rows.nth(2).hover()
  const before = await top()
  complete(job, input)
  const added = report({ title: "Hotfix", ago: 0, took: 0, sites: [{ id: "admin", checks: { users: "fail" } }] })
  await refresh(page)
  await rows.first().getByText("Passed when recorded").waitFor()
  await rows.first().getByText("New", { exact: true }).waitFor()
  assert.deepEqual(await top(), before)
  assert.match(await reports.getByRole("status").first().innerText(), /Release 50\. Passed when recorded[\s\S]*1 new report is waiting/)
  await accessible(page)
  // A waiting failure still counts as an open problem.
  await reports.getByRole("button", { name: "Needs attention 1" }).waitFor()
  const show = reports.getByRole("button", { name: "Show 1 new" })
  await show.focus()
  await page.keyboard.press("Enter")
  assert.equal(await rows.first().getAttribute("href"), "#runs/report/" + added)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("href")), "#runs/report/" + added)
  assert.equal(await show.count(), 0)

  // Reading further down has the same protection. An idle list just updates.
  const next = (title: string) => report({ title, ago: 0, took: 0, sites: [{ id: "admin", checks: { users: "pass" } }] })
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.mouse.move(2, 2)
  next("While away")
  await refresh(page)
  await rows.first().getByText("While away").waitFor()
  await page.evaluate(() => scrollTo(0, 700))
  const y = await page.evaluate(() => scrollY)
  next("While reading")
  await refresh(page)
  await show.waitFor({ state: "attached" })
  assert.equal(await page.evaluate(() => scrollY), y)
  await page.evaluate(() => scrollTo(0, 0))
  await refresh(page)
  await rows.first().getByText("While reading").waitFor()

  // Another run appears in the list while the open report stays put.
  await browserRuns(1, () => ({ goal: "Fresh page", ago: 0 }))
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  const fresh = page.locator(".run-items .item", { hasText: "Fresh page" })
  await fresh.getByText("New", { exact: true }).waitFor()
  assert.equal(await page.locator(".report-header h1").innerText(), reading)

  // Opening a report clears its mark.
  await rows.first().click()
  await page.getByRole("link", { name: "All runs" }).click()
  await rows.first().waitFor()
  assert.equal(await rows.first().locator(".report-new").count(), 0)
  assert.equal(await rows.nth(1).locator(".report-new").count(), 1)

  // Losing the server keeps the last list on screen with an explanation.
  await page.route("**/api/work/activity", (route) => route.fulfill({ status: 400, json: { error: "Ledger is busy." } }))
  await refresh(page)
  await reports.getByText("Could not refresh reports. Ledger is busy.").waitFor()
  assert.equal(await rows.count(), 6)
  assert.deepEqual(errors, [])
})

test("another branch or a private trial cannot settle a failed project run", { ...linux, timeout: 60000 }, async () => {
  const { dir, commit } = register("ledger", "no")
  const branch = git(dir, "branch", "--show-current")
  const run = (ref?: string) => submit({ project: "ledger", title: "Ledger", ...(ref && { ref }) }, undefined, true)
  const failed = await run()
  assert.equal(entry(failed.id).attention, true)
  writeFileSync(join(dir, "input"), "yes\n")
  assert.equal((await submitTrial(failed.id, "tracked")).verdict, "pass")
  assert.equal(entry(failed.id).attention, true)
  git(dir, "checkout", "-qb", "fix")
  commit("yes")
  assert.equal((await run("fix")).verdict, "pass")
  assert.equal(entry(failed.id).attention, true)
  git(dir, "checkout", "-q", branch)
  git(dir, "merge", "-q", "fix")
  const passed = await run()
  assert.equal(passed.verdict, "pass")
  assert.deepEqual(entry(failed.id).newer, { id: passed.id, status: "pass" })
})

test("a project worker that died is not listed as running", linux, () => {
  register("stalled")
  const { id } = enqueue(planWork({ project: "stalled", title: "Stalled" }))
  assert.equal(entry(id).status, "queued")
  const db = new DatabaseSync(join(workDir, "queue.sqlite"))
  const changed = db.prepare(
    "UPDATE work SET verdict='running',owner='999999999:gone',detail=json_set(detail,'$.verdict','running'),summary=json_set(summary,'$.verdict','running') WHERE id=?",
  ).run(id).changes
  db.close()
  assert.equal(changed, 1)
  assert.deepEqual([entry(id).status, entry(id).attention], ["inconclusive", true])
})
