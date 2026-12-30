import "./support.ts"
import { register, setup } from "./verify-fixture.ts"
import { linux } from "./work-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { submit, submitTrial } from "../src/work/dispatch.ts"
import { planWork } from "../src/work/projects.ts"
import { enqueue, recent, stopWork, work } from "../src/work/store.ts"

test("Runs offers a deployment before the first report and refreshes with the catalog", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(9000)
  const deploy = page.getByRole("link", { name: "Test a deployment" })
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await page.goto(ui.url + "/#runs")
  await page.getByRole("button", { name: "Try the offline example" }).waitFor()
  assert.equal(await deploy.count(), 0)
  saveConfig(configSchema.parse({ environments: { staging: { url: "https://stage.invalid" } } }))
  // An unplanned model test needs review. No browser visit or model call is possible.
  storeTest(["unplanned", { target: "staging", goal: "Review cart", usePi: true }, "unused"])
  await refresh()
  await deploy.waitFor()
  assert.equal(await deploy.getAttribute("href"), "#runs/deployment")
  assert.equal(await page.getByRole("heading", { name: "Recent reports" }).count(), 0)
  const { result } = await execute({
    input: { format: "qa.verify/v1", environment: "staging", title: "Storefront deployment" },
  })
  await refresh()
  const report = page.locator('a[href="#runs/report/' + result.id + '"]')
  await report.waitFor()
  assert.match(await report.innerText(), /Environment · staging · stage.invalid/)
  assert.match(await report.innerText(), /Inconclusive when recorded/)
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
})

test(
  "the first request survives project registration and reopens from home above the mobile project list",
  { ...linux, timeout: 60000 },
  async (t) => {
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
    page.setDefaultTimeout(11000)
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const link = (name: string) => page.getByRole("link", { name, exact: true })
    const modal = page.getByRole("dialog")
    const ticket = "# Sign off a correction\n- A reviewer can save\n- Show a dated confirmation"
    await page.goto(ui.url)
    await button("Local project").click()
    await modal.getByText(/qa project inspect/).waitFor()
    const text = modal.getByLabel("What should we verify?")
    await text.fill(ticket)
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
    await button("Refresh projects").click()
    await modal.getByText(/qa project inspect/).waitFor()
    assert.equal(await text.inputValue(), ticket)
    register("first")
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await modal.getByText("1 of 2 assigned").waitFor()
    assert.equal(await modal.getByLabel("Local project").inputValue(), "first")
    assert.equal(await text.inputValue(), ticket)
    await fits(page)
    await accessible(page)
    await page.keyboard.press("Escape")
    assert.deepEqual(recent(), [])
    const { result } = await execute({
      input: {
        format: "qa.verify/v1",
        title: "A private verification",
        projects: [{ project: "first", brief: ticket }],
      },
    })
    assert.equal(result.verdict, "inconclusive")
    for (const id of ["second", "third", "fourth", "fifth", "sixth", "seventh"]) register(id)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.reload()
    await page.evaluate(axe.source)
    const action = page.getByRole("button", { name: /1 open request/ })
    const report = page.locator('.project-overview a[href="#projects/verify/' + result.id + '"]')
    await action.waitFor()
    await report.waitFor()
    assert((await action.boundingBox())!.y < 595)
    assert((await report.boundingBox())!.y < 595)
    assert.equal(await link("QA Workbench").getAttribute("href"), "#projects")
    await action.click()
    assert.equal(await page.evaluate(() => document.activeElement?.id), "open-tickets")
    await page.getByRole("region", { name: "Open requests" }).getByText("Review coverage").click()
    await button("Assign missing checks").waitFor()
    assert((await button("Assign missing checks").boundingBox())!.y < 470)
    assert.equal(await button("Check a fix").count(), 0)
    await button("Assign missing checks").click()
    await modal.getByText("1 of 2 assigned").waitFor()
    await page.keyboard.press("Escape")
    await link("QA Workbench").click()
    await action.waitFor()
    await fits(page)
    await accessible(page)
    await report.click()
    await page.getByRole("heading", { name: "A private verification" }).waitFor()
    await link("Runs").click()
    await button("Try the offline example").waitFor()
    await page.locator('.recent-reports a[href="#projects/verify/' + result.id + '"]').waitFor()
    await page.locator("header").getByRole("button", { name: "New test", exact: true }).click()
    await modal.getByLabel("What should we test?").waitFor()
    assert.deepEqual(errors, [])
  },
)

test(
  "Runs keeps independent trials and combined reports above browser history without rechecking evidence",
  { ...linux, timeout: 60000 },
  async (t) => {
    const project = "ledger"
    const { dir } = register(project, "no")
    const probe = planWork({ project, title: "Internal diagnostic" })
    const control = { id: "save", check: "persist", title: "Save", failure: "Missing", fingerprint: "a" }
    stopWork(enqueue({ ...probe, control }).id)
    const isolation = { id: "probe", check: "persist", run: "x", stamp: "b", limit: 3, step: 1 }
    stopWork(enqueue({ ...probe, isolation }).id)

    const original = await submit({ project, title: "Independent check" }, undefined, true)
    writeFileSync(join(dir, "input"), "yes\n")
    const trial = await submitTrial(original.id, "tracked")
    assert.equal(trial.verdict, "pass")
    rmSync(evidenceDir(trial.id), { recursive: true })
    assert.equal(work(trial.id).verdict, "inconclusive")

    setup("monthly")
    const p = await plan({ target: "control", goal: "Open the page", checks: ["render"], widths: [320] })
    storeTest(["open", frozen(p), p.revision], ["monthly"])
    const { result } = await execute({
      input: {
        format: "qa.verify/v1",
        title: "Monthly release",
        projects: [{ project, checks: ["file"] }],
        collections: ["monthly"],
      },
    })
    const linked = result.items[0]!.work
    const run = result.items[1]!.rows[0]!.run
    assert(linked && run)
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
    page.setDefaultTimeout(11000)
    const requests = new Set<string>()
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname
      if (/^\/api\/(work|verify)/.test(path)) requests.add(path)
    })
    await page.goto(ui.url + "/#runs")
    const reports = page.getByRole("region", { name: "Recent reports" })
    const cards = reports.locator('a[href^="#projects/"],a[href^="#runs/report/"]')
    await cards.first().waitFor()
    assert.equal(await cards.count(), 2)
    assert.equal(await cards.first().getAttribute("href"), "#projects/verify/" + result.id)
    assert.match(await cards.first().innerText(), /Project · Review ledger \/ Collection · Release monthly/)
    assert.equal(await cards.last().getAttribute("href"), "#projects/" + trial.id)
    assert.match(await cards.last().innerText(), /Private trial · Review ledger/)
    assert.match(await cards.last().innerText(), /Passed when recorded/)
    const history = page.getByRole("heading", { name: "Browser history" })
    await history.waitFor()
    assert((await history.boundingBox())!.y < 600)
    await page.evaluate(axe.source)
    await accessible(page)
    await page.getByRole("button", { name: "View latest result" }).click()
    await page.waitForURL(ui.url + "/#runs/" + run)
    await reports.waitFor({ state: "detached" })
    await page.getByRole("button", { name: "Run again" }).waitFor()
    await page.goBack()
    await reports.getByRole("button", { name: /Show all/ }).click()
    assert.equal(await cards.nth(2).getAttribute("href"), "#projects/" + original.id)
    assert.equal(await reports.locator('a[href="#projects/' + linked + '"]').count(), 0)
    assert.doesNotMatch(await reports.innerText(), /Internal diagnostic/)
    await fits(page)
    await accessible(page)
    assert.deepEqual([...requests], ["/api/work/activity"])
    await reports.getByRole("button", { name: "Show fewer reports" }).click()
    assert.equal(await cards.count(), 2)
    await page.getByLabel("Search runs in browser history").fill("Open the page")
    await page.locator(".run-items .item").click()
    await page.waitForURL(ui.url + "/#runs/" + run)
    await reports.waitFor({ state: "detached" })
    await page.getByRole("button", { name: "Run again" }).waitFor()
  },
)
