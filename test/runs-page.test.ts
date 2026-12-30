import {
  browserRuns, complete, days, hours, interrupted, minutes, phone, report, running,
} from "./reports-fixture.ts"
import { register } from "./verify-fixture.ts"
import { git, linux } from "./work-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { existsSync, writeFileSync } from "node:fs"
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
  if (!existsSync(join(workDir, "verifications.sqlite"))) return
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
  const results = page.getByRole("region", { name: "Results" })
  const rows = results.locator(".result-link")
  await rows.first().waitFor()
  await page.evaluate(axe.source)
  return { ui, page, results, errors, rows }
}
const refresh = (page: Page) => Promise.all([
  page.waitForResponse((r) => r.url().endsWith("/api/work/run-reports")),
  page.evaluate(() => window.dispatchEvent(new Event("focus"))),
])
const all = { cart: "pass", login: "pass" } as const

test("one list holds a busy history of reports and single runs", { timeout: 60000 }, async (t) => {
  clear()
  for (let i = 60; i > 2; i--)
    report({ title: "Nightly " + i, ago: i * days, sites: [{ id: "shop", checks: { ...all, cart: i % 5 ? "pass" : "fail" } }] })
  const long = "Regional storefront after the payment provider migration and the second rollback of the week"
  phone({ ago: hours, version: "4.2", passes: true })
  running({ title: "Release 43", ago: 3 * minutes, sites: [{ id: "shop", checks: all }, { id: "admin", checks: all }] }, 1)
  const ids = await browserRuns(210, (i) => i < 12
    ? { goal: "Old " + i, ago: 10 * days, pin: "Baseline " + i }
    : { goal: "Release page " + i, ago: i * hours })
  // Runs 120 to 122 and one pin belong to the broken report.
  const broken = report({ title: long, ago: 2 * hours, sites: [
    { id: "shop", checks: { ...all, browse: "pass" }, runs: [ids[120]!, ids[121]!, ids[0]!] },
    { id: "admin", title: "admin · 1 of 3 selected", checks: { users: "fail" }, runs: [ids[122]!] },
    { id: "a-long-regional-environment-name-for-this-test", checks: all },
  ] })
  const { page, results, rows, errors, ui } = await open(t, { width: 1320, height: 900 })
  const button = (name: string | RegExp) => results.getByRole("button", { name })
  const search = results.getByLabel("Search results")
  const type = results.getByLabel("Type or collection")
  const row = (title: string) => results.locator(".result", { hasText: title })

  // Nothing opens by itself and nothing else scrolls or competes.
  assert.equal(await page.locator(".detail, .run-items, .run-actions").count(), 0)
  assert.match(await rows.first().innerText(), /Running[\s\S]*Release 43[\s\S]*1 of 2 done/)
  assert.equal(await rows.count(), 30)
  assert.equal(await results.locator('a[href="#runs/' + ids[120] + '"]').count(), 0)
  const single = row("Release page 12")
  assert.match(await single.innerText(), /Passed\s+Release page 12\s+Single run · control/)
  assert.doesNotMatch(await single.innerText(), /when recorded/)

  // Runs open inside their report, which leads with its own answer.
  const toggle = button("4 runs in " + long)
  await toggle.focus()
  await page.keyboard.press("Enter")
  assert.equal(await toggle.getAttribute("aria-expanded"), "true")
  assert.equal(await results.getByRole("list", { name: "Runs in " + long }).getByRole("link").count(), 4)
  await accessible(page)

  // Of all the older failures, only the one nothing repeated is still open.
  await button("Needs attention 1").click()
  assert.deepEqual(await rows.evaluateAll((a) => a.map((x) => x.getAttribute("href"))), ["#runs/report/" + broken])
  assert.match(await rows.first().innerText(), /Failed\s+when recorded[\s\S]*admin failed/)
  assert.doesNotMatch(await rows.first().innerText(), /selected did not pass/)

  // The filter and the open rows survive a visit to the report.
  await rows.first().click()
  await page.getByRole("link", { name: "All results" }).click()
  await rows.first().waitFor()
  assert.equal(await button("Needs attention 1").getAttribute("aria-pressed"), "true")
  assert.equal(await toggle.getAttribute("aria-expanded"), "true")
  await toggle.click()
  assert.equal(await toggle.getAttribute("aria-expanded"), "false")
  await button("Clear filters").click()

  // A run inside a report is found with its report. A search never flattens it.
  await search.fill("release page 121")
  assert.equal(await rows.count(), 1)
  assert.deepEqual(await results.locator(".result-runs a").evaluateAll((a) => a.map((x) => x.getAttribute("href"))), ["#runs/" + ids[121]])
  await button("All 4 runs in " + long).click()
  assert.equal(await results.locator(".result-runs a").count(), 4)
  await toggle.click()
  await search.fill(ids[122]!.slice(0, 8))
  assert.equal(await rows.first().getAttribute("href"), "#runs/report/" + broken)
  await search.fill(ids[90]!)
  assert.equal(await rows.first().getAttribute("href"), "#runs/" + ids[90])
  await search.fill(broken.slice(0, 8))
  assert.equal(await rows.count(), 1)
  await search.fill("nightly 45 failed")
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().innerText(), /Failed\s+when recorded[\s\S]*Passed in a newer report/)
  await search.fill("")
  await type.selectOption("android")
  assert.match(await rows.first().innerText(), /Phone 4\.2/)
  assert.equal(await rows.count(), 1)
  await search.fill("nowhere")
  await results.getByText("No results match these filters.").waitFor()
  await accessible(page)
  await button("Clear filters").click()

  // Every pin is one step away, including one inside a report.
  await button("Pinned 12").click()
  assert.equal(await rows.count(), 12)
  assert.match(await row("Baseline 0").innerText(), /Run in Regional storefront/)
  await button("All").click()

  // Long lists grow in place. Coming back finds the same row again.
  await button("Show 30 more").click()
  assert.equal(await rows.count(), 60)
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".result-link")].indexOf(document.activeElement!)), 30)
  const far = rows.nth(52)
  const href = await far.getAttribute("href")
  await far.click()
  await page.waitForURL((u) => u.hash === href)
  await results.waitFor({ state: "detached" })
  await page.goBack()
  await rows.nth(52).waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("href")), href)
  assert.equal(await rows.nth(52).evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    return top >= 0 && bottom <= innerHeight
  }), true)

  // An open run names its report. A single run claims only its own check.
  await page.goto(ui.url + "/#runs/" + ids[122])
  await page.locator(".result-parent").getByText("Failed when recorded").waitFor()
  assert.equal(await page.getByRole("link", { name: long }).getAttribute("href"), "#runs/report/" + broken + "/environment-admin")
  assert.equal(await page.locator(".report-header h1").innerText(), "Release page 122")
  await fits(page)
  await accessible(page)
  await page.goto(ui.url + "/#runs/" + ids[90])
  await page.getByText("Single run. It covers only this check.").waitFor()
  await page.getByRole("link", { name: "All results" }).click()

  await rows.first().waitFor()
  await fits(page)
  await toggle.click()
  for (const width of [320, 390, 812, 1320]) {
    await page.setViewportSize({ width, height: 825 })
    await accessible(page)
    const small = await results.locator("button, select, .result-link, .result-actions a, .result-runs a").evaluateAll((all) =>
      all.filter((el) => el.getBoundingClientRect().height < 24 && !el.closest(".result-status")).length)
    assert.equal(small, 0)
  }
  assert.deepEqual(errors, [])
})

test("live updates wait while the list is in use", { timeout: 60000 }, async (t) => {
  clear()
  for (let i = 9; i > 1; i--) report({ title: "Earlier " + i, ago: i * days, sites: [{ id: "site-" + i, checks: all }] })
  const input = { title: "Release 50", ago: 4 * minutes, took: 4 * minutes, sites: [{ id: "shop", checks: all }] }
  const job = running(input)
  const { page, results, rows, errors } = await open(t, { width: 1320, height: 700 })
  const top = () => rows.evaluateAll((all) => all.map((el) => [el.getAttribute("href"), Math.round(el.getBoundingClientRect().top)]))
  assert.equal(await results.locator(".result-new").count(), 0)

  // The row changes where it stands. A new one waits for the pointer.
  await rows.nth(2).hover()
  const before = await top()
  complete(job, input)
  const added = report({ title: "Hotfix", ago: 0, took: 0, sites: [{ id: "admin", checks: { users: "fail" } }] })
  await refresh(page)
  await rows.first().getByText("Passed when recorded").waitFor()
  await rows.first().getByText("New", { exact: true }).waitFor()
  assert.deepEqual(await top(), before)
  assert.match((await results.getByRole("status").allTextContents()).join(), /Release 50\. Passed when recorded[\s\S]*1 new result is waiting/)
  await accessible(page)
  // A waiting failure still counts as an open problem.
  await results.getByRole("button", { name: "Needs attention 1" }).waitFor()
  const show = results.getByRole("button", { name: "Show 1 new" })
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
  await browserRuns(20, (i) => ({ goal: "Reading page " + i, ago: (i + 1) * hours }))
  await refresh(page)
  await results.getByText("Reading page 5").waitFor()
  await page.evaluate(() => scrollTo(0, 700))
  const y = await page.evaluate(() => scrollY)
  next("While reading")
  await refresh(page)
  await show.waitFor({ state: "attached" })
  assert.equal(await page.evaluate(() => scrollY), y)
  // The way to the new results stays in view however far down someone reads.
  assert((await show.boundingBox())!.y >= 0)
  await page.evaluate(() => scrollTo(0, 0))
  await refresh(page)
  await rows.first().getByText("While reading").waitFor()

  // Opening a report clears its mark.
  await rows.first().click()
  await page.getByRole("link", { name: "All results" }).click()
  await rows.first().waitFor()
  assert.equal(await rows.first().locator(".result-new").count(), 0)
  assert.equal(await rows.nth(1).locator(".result-new").count(), 1)

  // Losing the server keeps the last list on screen with an explanation.
  const shown = await rows.count()
  await page.route("**/api/work/activity", (route) => route.fulfill({ status: 400, json: { error: "Ledger is busy." } }))
  await refresh(page)
  await results.getByRole("alert").getByText("Could not refresh results. Ledger is busy.").waitFor()
  assert.equal(await rows.count(), shown)
  // On a first visit the runs still open, without a guess about their report.
  await page.reload()
  await results.getByRole("alert").getByText("Could not load reports. Ledger is busy.").waitFor()
  await rows.first().waitFor()
  assert.doesNotMatch(await results.locator(".result-list").innerText(), /Single run/)
  await page.unroute("**/api/work/activity")
  await refresh(page)
  await results.getByRole("alert").waitFor({ state: "detached" })
  await rows.first().getByText("While reading").waitFor()
  assert.deepEqual(errors, [])
})

test("older reports load on request and keep their runs", { timeout: 60000 }, async (t) => {
  clear()
  const [early] = await browserRuns(1, () => ({ goal: "Early page", ago: 400 * days }))
  const first = report({ title: "First release", ago: 400 * days, sites: [{ id: "shop", checks: { cart: "pass" }, runs: [early!] }] })
  for (let i = 300; i > 0; i--) report({ title: "Daily " + i, ago: i * days, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  const { results, rows, errors, page } = await open(t, { width: 390, height: 844 })
  const search = results.getByLabel("Search results")
  // The run is not lost and does not pretend to stand alone.
  await search.fill("early page")
  assert.match(await rows.first().innerText(), /Run in First release/)
  await search.fill("first release")
  await results.getByRole("button", { name: "Load older reports" }).click()
  await results.locator('a[href="#runs/report/' + first + '"]').waitFor()
  assert.equal(await rows.count(), 1)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("href")), "#runs/report/" + first)
  await refresh(page)
  assert.equal(await rows.count(), 1)
  assert.equal(await results.getByRole("button", { name: "Load older reports" }).count(), 0)
  await results.getByRole("button", { name: "1 run in First release" }).waitFor()
  // Removing it leaves the run as evidence of its own.
  await rows.first().click()
  await page.waitForURL((u) => u.hash === "#runs/report/" + first)
  forget(first)
  await page.getByRole("link", { name: "All results" }).click()
  await results.getByText("No results match these filters.").waitFor()
  await search.fill("early page")
  await results.getByText(/^Single run · control/).waitFor()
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
