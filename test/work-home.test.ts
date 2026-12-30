import "./support.ts"
import { register } from "./verify-fixture.ts"
import { linux } from "./work-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"
import { recent } from "../src/work/store.ts"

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
    await page.locator("header").getByRole("button", { name: "New test", exact: true }).click()
    await modal.getByLabel("What should we test?").waitFor()
    assert.deepEqual(errors, [])
  },
)
