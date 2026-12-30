import "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { register, setup } from "./verify-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { readFileSync, rmSync } from "node:fs"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { plan, frozen } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { verifyPackage } from "../src/verify/bundle.ts"
import { latestRecords } from "../src/verify/records.ts"
import { execute } from "../src/verify/jobs.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { project, installProject } from "../src/work/projects.ts"
import { openRequests } from "../src/work/requests.ts"
import { recent, work } from "../src/work/store.ts"

test(
  "combined reports in Chrome run only after review, survive reload and recheck evidence for every export",
  { ...linux, timeout: 90000 },
  async (t) => {
    const { commit } = register("ui", "yes", 900)
    const config = project("ui")
    config.profile.controls = [
      {
        id: "deny",
        check: "persist",
        title: "Deny the save",
        path: "input",
        before: "yes",
        after: "no",
        failure: "The reviewer <can> save",
      },
    ]
    config.profile.changes = {
      tests: ["probe.mjs"],
      suites: [
        { check: "persist", tests: ["probe.mjs"] },
        { check: "file", when: ["input"] },
      ],
    }
    installProject(config, true)
    setup("browser")
    const p = await plan({
      target: "control",
      goal: "Check title",
      checks: ["render"],
      widths: [320],
      screenshots: true,
    })
    storeTest(["visible", frozen(p), p.revision], ["browser"])
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 844 } })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    page.setDefaultTimeout(10000)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const link = (name: string) => page.getByRole("link", { name, exact: true })
    async function checkLayout() {
      await page.evaluate(axe.source)
      await page.setViewportSize({ width: 320, height: 810 })
      await accessible(page)
      await fits(page)
      await accessible(page)
    }
    await page.goto(ui.url + "/#projects")
    await link("Combined reports").click()
    await button("Review selection").waitFor()
    await checkLayout()
    const file = page.getByLabel("Request JSON file")
    const load = async (text: string) =>
      file.setInputFiles({ name: "scope.json", mimeType: "application/json", buffer: Buffer.from(text) })
    await load("hi")
    await page.getByText("Choose a qa.verify/v1 request saved as JSON.").waitFor()
    await load('{"format":"qa.verify/v1","projects":[],"projects":[{"project":"ui"}]}')
    await page.getByText(/A JSON field is repeated/).waitFor()
    await load(JSON.stringify({ format: "qa.verify/v1", projects: [{ project: "ui", checks: ["file"] }] }))
    await page.getByText(/Review selection · scope.json/).waitFor()
    await page.getByText("Inspect coverage").click()
    await page.getByText("A file exists", { exact: false }).first().waitFor()
    await button("Change selection").click()
    await page.getByLabel(/Report name/).fill("Ship the reviewed changes")
    await page.getByRole("checkbox", { name: /Review ui/ }).check()
    await page.getByRole("checkbox", { name: /Add checks for changed files/ }).check()
    await page.getByLabel(/Git base/).fill(":empty")
    await page.getByRole("checkbox", { name: /Challenge the tests/ }).check()
    await checkLayout()
    await page.getByRole("checkbox", { name: /Release browser/ }).check()
    await button("Review selection").click()
    await button("Run verification").waitFor()
    await page.getByText("Added file for input.").waitFor()
    await page.getByText("Selected test files").click()
    await page.getByText(/1 deliberate fault · up to/).click()
    await page.getByText(/Deny the save/).waitFor()
    await page.getByText("probe.mjs", { exact: true }).waitFor()
    assert.equal(recent("ui").length, 0)
    assert.equal(latestRecords().length, 0)
    await checkLayout()
    commit("no")
    await button("Run verification").click()
    await button("Refresh preview").waitFor()
    assert.equal(recent("ui").length, 0)
    commit("yes")
    await button("Refresh preview").click()
    await button("Refresh preview").waitFor({ state: "detached" })
    await button("Run verification").click()
    await button("Stop verification").waitFor()
    const id = latestRecords()[0]!.id
    assert.ok(page.url().endsWith("#projects/verify/" + id))
    await page.reload()
    await button("Download summary").waitFor({ timeout: 32000 })
    await page.getByText("2 of 2 targets passed").waitFor()
    await page.getByText("Added file for input.").waitFor()
    await checkLayout()
    await page.getByText("1 of 1 deliberate fault caught twice").click()
    const w = recent("ui").find((r) => !r.control)!.id
    const controlled = recent("ui").find((r) => r.control)!.id
    assert.equal(await link("Inspect fault evidence").getAttribute("href"), "#projects/" + controlled)
    await checkLayout()
    assert.equal(await link("Inspect project work").getAttribute("href"), "#projects/" + w)
    assert.equal(await link("Inspect collection").getAttribute("href"), "#collections/browser")
    async function download(name: string) {
      const event = page.waitForEvent("download")
      await button(name).click()
      const file = await event
      const audit = verifyPackage(readFileSync(await file.path()))
      assert.equal(audit.intact, true, JSON.stringify(audit))
      assert.equal(audit.id, id)
      return audit
    }
    assert.equal((await download("Include evidence")).ready, true)
    const markdown = async () => {
      const event = page.waitForEvent("download")
      await link("Markdown handoff").click()
      const note = await event
      assert.equal(note.suggestedFilename(), "qa-verify-" + id + "-brief.md")
      return readFileSync(await note.path(), "utf8")
    }
    assert.match(await markdown(), /2\/2 targets passed/)
    rmSync(evidenceDir(w), { recursive: true })
    assert.match(await markdown(), /1\/2 targets passed[\s\S]*No current proof/)
    assert.equal((await download("Download summary")).ready, false)
    await button("Recheck evidence").click()
    await page.getByText("1 of 2 targets passed").waitFor()
    await page.getByText("Recorded outcome · pass").nth(1).waitFor()
    await button("Remove report").click()
    const modal = page.getByRole("dialog")
    await modal.getByRole("button", { name: "Remove report" }).click()
    await button("Review selection").waitFor()
    assert.equal(latestRecords().length, 0)
    assert.equal(work(w).id, w)
    await page.locator(".verification-back").click()
    await button("Verify all projects").click()
    await button("Download summary").waitFor({ timeout: 18000 })
    assert.equal(latestRecords().length, 1)
    assert.equal(latestRecords()[0]!.targets.length, 1)
    assert.equal(latestRecords()[0]!.targets[0]!.id, "ui")
    assert.equal(recent("ui").length, 3)
    const earlier = latestRecords()[0]!.id
    await button("Repeat verification").click()
    await modal.getByText("Run again").waitFor()
    assert.equal(recent("ui").length, 3)
    await checkLayout()
    commit("no")
    await button("Run again").click()
    await modal.getByText(/reviewed verification changed/).waitFor()
    assert.equal(recent("ui").length, 3)
    await button("Refresh preview").click()
    await button("Refresh preview").waitFor({ state: "detached" })
    await button("Run again").click()
    await link("Previous report").waitFor({ timeout: 18000 })
    assert.equal(await link("Previous report").getAttribute("href"), "#projects/verify/" + earlier)
    await page.getByText("0 of 1 target passed").waitFor()
    assert.equal(latestRecords().length, 2)
    assert.equal(latestRecords()[0]!.recorded, "fail")
    assert.equal(latestRecords()[1]!.recorded, "pass")
    await checkLayout()
    assert.deepEqual(errors, [])
  },
)

test(
  "Chrome shows the automatic comparison, adjacent failures, and lost midpoint evidence",
  { ...linux, timeout: 60000 },
  async (t) => {
    const id = "regression-ui"
    const { dir, base, commit } = register(id)
    await execute({ input: { format: "qa.verify/v1", projects: [{ project: id }] } })
    git(dir, "commit", "--allow-empty", "-qm", "intervening commit")
    const middle = git(dir, "rev-parse", "HEAD")
    const bad = commit("no")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
    page.setDefaultTimeout(18000)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    await page.goto(ui.url + "/#projects/verify")
    await page.getByRole("checkbox", { name: /Review regression-ui/ }).check()
    await page.getByRole("checkbox", { name: /Find where a test started failing/ }).check()
    await button("Review selection").click()
    await page.getByText("Compare with " + base.slice(0, 10)).waitFor()
    await page.getByText(/up to 1 intermediate commit twice/).waitFor()
    await page.evaluate(axe.source)
    await fits(page)
    await button("Run verification").click()
    const probe = page.getByRole("link", { name: /Two attempts/ })
    await probe.waitFor()
    await page.getByText(/The commits are adjacent/).waitFor()
    assert.ok((await probe.innerText()).includes(middle.slice(0, 12)))
    assert.ok((await page.locator(".verify-next").innerText()).includes(bad.slice(0, 12)))
    await fits(page)
    await accessible(page)
    const href = await probe.getAttribute("href")
    assert.ok(href?.startsWith("#projects/"))
    rmSync(evidenceDir(href!.slice("#projects/".length)), { recursive: true })
    await button("Recheck evidence").click()
    await page.getByText(/recorded regression range could not be verified/).waitFor()
    assert.equal(await probe.count(), 0)
    await page.getByText("0 of 1 target passed").waitFor()
    await page.getByRole("link", { name: "Inspect project work" }).waitFor()
  },
)

test(
  "review new controls for an empty challenge, refresh stale proof and keep the original ticket",
  { ...linux, timeout: 60000 },
  async (t) => {
    const id = "uncovered-ui"
    register(id)
    const item = { project: id, criteria: [{ text: "I can save", checks: ["persist"] }], challenge: true }
    const { result } = await execute({ input: { format: "qa.verify/v1", projects: [item] } })
    assert.equal(result.verdict, "review")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
    page.setDefaultTimeout(18000)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const url = ui.url + "/#projects/verify/" + result.id
    await page.goto(url)
    await button("Review new controls").click()
    await page.getByText(/Install a control for an original check/).waitFor()
    const install = (title: string) => {
      const p = project(id)
      p.profile.controls = [
        {
          id: "deny",
          check: "persist",
          title,
          path: "input",
          before: "yes",
          after: "no",
          failure: "The reviewer <can> save",
        },
      ]
      installProject(p, true)
    }
    install("Deny the save")
    await button("Review new controls").click()
    await page
      .getByRole("dialog")
      .getByText(/1 deliberate fault/)
      .waitFor()
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
    install("Prevent the save")
    await button("Run again").click()
    await button("Refresh preview").waitFor()
    assert.equal(recent(id).length, 1)
    await button("Refresh preview").click()
    await button("Refresh preview").waitFor({ state: "detached" })
    await page
      .getByRole("dialog")
      .getByText(/1 deliberate fault/)
      .click()
    await page.getByText(/Prevent the save/).waitFor()
    await button("Run again").click()
    await page.getByText(/1 of 1 deliberate fault caught twice/).waitFor()
    assert.deepEqual(openRequests(id), [])
    assert.notEqual(page.url(), url)
    await page.goto(url)
    await page.getByText(/No deliberate faults are registered/).waitFor()
    assert.equal(await button("Review new controls").count(), 0)
    await fits(page)
  },
)
