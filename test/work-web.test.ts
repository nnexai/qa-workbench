import "./support.ts"
import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { PNG } from "pngjs"
import { launch } from "../src/browser.ts"
import { init } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { wait, submit } from "../src/work/dispatch.ts"
import { verifyBundle } from "../src/work/export.ts"
import { inspectProject, installProject } from "../src/work/projects.ts"
import { recent, work } from "../src/work/store.ts"

init()
function register(id: string, controls = false) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "shot.png"), PNG.sync.write(new PNG({ width: 10, height: 20 })))
  writeFileSync(
    join(dir, "check.mjs"),
    [
      'import {test} from "node:test"',
      'import assert from "node:assert/strict"',
      'import {readFileSync,writeFileSync,copyFileSync} from "node:fs"',
      'test("Save <item>", () => {',
      '  const value = readFileSync("value", "utf8")',
      '  writeFileSync("/proofs/data.json", JSON.stringify({ value }))',
      '  copyFileSync("shot.png", "/proofs/shot.png")',
      '  assert.equal(value, "saved", "The item still shows up in drafts")',
      "})",
    ].join("\n"),
  )
  function commit(value: string) {
    writeFileSync(join(dir, "value"), value)
    git(dir, "add", ".")
    git(dir, "commit", "-qm", value)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit("draft")
  const profile = {
    format: "qa.project/v1",
    name: "Review " + id,
    defaults: ["save"],
    description: "Verify saved items.",
    controls: controls
      ? [
          {
            id: "draft",
            title: "Keep the item in drafts",
            check: "save",
            path: "value",
            before: "saved",
            after: "draft",
            failure: "Save <item>",
          },
        ]
      : undefined,
    checks: [
      {
        id: "save",
        title: "Changes persist",
        report: "tap",
        artifacts: ["shot.png", "data.json"],
        cases: [
          { id: "drafts", title: "A saved item leaves drafts", test: "Save <item>", artifacts: ["shot.png"] },
        ],
        command: ["node", "--test", "--test-reporter=tap", "check.mjs"],
      },
      { id: "extra", title: "Nonempty stored file", report: "exit", command: ["test", "-s", "value"] },
    ],
  }
  installProject(inspectProject(dir, { profile, id }).project)
  return { dir, base, commit }
}

test("project API enforces the local boundary from review to file retrieval and export", linux, async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const { dir, base } = register("api")
  const token = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const headers = { "X-QA-Key": token }
  const url = ui.url + "/api/work"
  const post = (path: string, value: unknown, origin = ui.url) =>
    fetch(url + "/" + path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", origin },
      body: JSON.stringify(value),
    })
  const order = { project: "api", key: "from-api" }
  assert.equal((await fetch(url)).status, 403)
  assert.equal((await post("submit", order, "http://localhost:5000")).status, 403)
  assert.equal((await post("submit", { ...order, command: ["ls"] })).status, 400)
  assert.equal((await post("submit", { ...order, ref: "-a" })).status, 400)
  assert.equal((await post("calibrate", { project: "api", path: "value", after: "draft" })).status, 400)
  assert.equal((await post("calibrate", { project: "api" }, "https://outside.invalid")).status, 403)
  assert.equal((await post("add", { id: "api" })).status, 400)
  assert.equal((await post("draft", { project: "api", brief: "A request", ref: "HEAD" })).status, 400)
  assert.equal((await post("queue", { order })).status, 400)
  const preview = await (await post("preview", { order })).json()
  assert.equal(
    (await post("queue", { order: { ...order, checks: ["extra"] }, stamp: preview.stamp })).status,
    400,
  )
  assert.equal((await post("preview", { order, tracked: true, previous: "not-a-work-id" })).status, 400)
  const plan = await (await post("plan", order)).json()
  assert.equal(plan.source.commit, base)
  assert.equal(JSON.stringify(plan).includes(dir), false)
  assert.equal(JSON.stringify(plan).includes("check.mjs"), false)
  assert.equal(recent("api").length, 0)
  const { id } = await (await post("submit", order)).json()
  assert(id)
  assert.equal((await (await post("submit", order)).json()).id, id)
  const done = await wait(id)
  assert.equal(done.verdict, "fail")
  const get = (path = "") => fetch(url + "/" + id + path, { headers })
  assert.equal((await (await get()).json()).results[0].confirmation, "reproduced")
  assert.equal((await (await get("/verify")).json()).intact, true)
  assert.equal((await (await get("/result.json")).json()).id, id)
  assert.equal((await get("/files/save/bogus/1")).status, 400)
  assert.equal((await get("/files/save/candidate/999")).status, 400)
  const attempt = done.results[0]!.attempts[0]!
  const index = attempt.artifacts.findIndex((a) => a.name === "shot.png")
  const file = "/files/save/candidate/" + index
  assert.equal((await fetch(url + "/" + id + file)).status, 403)
  const png = await get(file)
  assert.equal(png.headers.get("content-type"), "image/png")
  assert.equal(png.headers.get("x-qa-sha256"), attempt.artifacts[index]?.sha256)
  assert.deepEqual(Buffer.from(await png.arrayBuffer()), readFileSync(join(dir, "shot.png")))
  const bundle = await get("/evidence.zip")
  assert.equal(bundle.headers.get("content-type"), "application/zip")
  const audit = verifyBundle(Buffer.from(await bundle.arrayBuffer()))
  assert.equal(audit.intact, true)
  assert.equal(audit.evidence, 4)
  assert.equal(audit.logs, 0)
  rmSync(join(evidenceDir(id), "save", "candidate", String(index)))
  assert.equal((await get(file)).status, 400)
  assert.equal((await get("/summary.zip")).status, 400)
  assert.equal((await (await get("/verify")).json()).intact, false)
  const damaged = await (await get()).json()
  assert.equal(damaged.verdict, "fail")
  assert.equal(damaged.integrity.recorded, "fail")
  assert.equal(damaged.results[0].confirmation, undefined)
  assert.equal((await post("remove", { id })).status, 200)
  assert.equal((await get()).status, 400)
})

async function accessible(page: Page) {
  const issues = await page.evaluate(async () => {
    const { violations } = await (window as any).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })
    return violations.map((v: { id: string; nodes: { html: string }[] }) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.html),
    }))
  })
  assert.deepEqual(issues, [])
}

async function fits(page: Page) {
  for (const width of [320, 390, 812, 1024, 1320]) {
    await page.setViewportSize({ width, height: 825 })
    const overflow = await page.evaluate(() => {
      const dialog = document.querySelector("dialog")
      return (
        document.documentElement.scrollWidth > document.documentElement.clientWidth ||
        !!(dialog && dialog.scrollWidth > dialog.clientWidth)
      )
    })
    assert.equal(overflow, false, "Horizontal overflow at " + width)
  }
}

test(
  "project work in Chrome maps criteria, confirms a failure, inspects proof, exports and checks a fix",
  {
    ...linux,
    timeout: 50000,
  },
  async (t) => {
    const { base, commit } = register("browser")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    page.setDefaultTimeout(7500)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const modal = page.getByRole("dialog")
    await page.goto(ui.url + "/#projects")
    await button("Choose checks for Review browser").waitFor()
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
    await button("Choose checks for Review browser").click()
    await page.getByLabel("Work title", { exact: false }).fill("Save my changes")
    await button("Add acceptance criterion").click()
    await modal.getByLabel("Acceptance criterion 1").fill("The saved item leaves drafts")
    await modal.getByText(/criterion without a check/).waitFor()
    await modal.getByLabel("Evidence").selectOption("save/drafts")
    await fits(page)
    await accessible(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await button("Queue 1 check").click()
    await page.getByText("Reproduced in a fresh copy").waitFor()
    await page.getByText("The item still shows up in drafts", { exact: false }).first().waitFor()
    await page.getByText("The saved item leaves drafts").waitFor()
    const id = recent("browser")[0]!.id
    assert.equal(work(id).verdict, "fail")
    assert.equal(work(id).plan.source.commit, base)
    await page.getByRole("link", { name: "save/drafts" }).click()
    await page.locator(".work-case.focused").waitFor()
    await button("Open shot.png for A saved item leaves drafts").click()
    await modal.getByRole("img").waitFor()
    await page.keyboard.press("Escape")
    await fits(page)
    await accessible(page)
    await button("Confirmation").click()
    await button("shot.png").click()
    await modal.getByRole("img").waitFor()
    assert.ok(await modal.getByRole("img").evaluate((img: HTMLImageElement) => img.naturalHeight === 20))
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: /data\.json/ }).click()
    await modal.locator("pre").filter({ hasText: "draft" }).waitFor()
    await page.keyboard.press("Escape")
    await button("Export").click()
    await modal.getByLabel(/Include evidence and logs/).check()
    await modal.getByText(/Raw logs can reveal/).waitFor()
    await fits(page)
    await accessible(page)
    const [download] = await Promise.all([page.waitForEvent("download"), button("Download ZIP").click()])
    const audit = verifyBundle(readFileSync(await download.path()))
    assert.equal(audit.intact, true)
    assert.equal(audit.id, id)
    assert.equal(audit.include, "all")
    assert.ok(audit.logs > 0)
    await page.getByRole("link", { name: "Projects", exact: true }).last().click()
    await page.getByText("Reproduced", { exact: true }).waitFor()
    await page.locator(".project-lesson").first().click()
    await button("Check a fix").click()
    const fixed = commit("saved")
    await button("Compare revisions").click()
    await page.getByText("Failed on the reference").waitFor()
    const next = work(recent("browser")[0]!.id)
    assert.equal(next.previous, id)
    assert.equal(next.verdict, "pass")
    assert.equal(next.plan.source.commit, fixed)
    assert.equal(next.plan.reference?.commit, base)
    assert.equal(next.results[0]!.comparison, "improved")
    await button("Reference").click()
    await page.getByText(/The item still shows up/).waitFor()
    await page.getByText(/files verified/).waitFor()
    const attempt = next.results[0]!.attempts[0]!
    const position = attempt.artifacts.findIndex((a) => a.name === "data.json")
    rmSync(join(evidenceDir(next.id), "save", "candidate", String(position)))
    await button("Verify again").click()
    await page
      .locator(".work-overview")
      .getByText(/Evidence changed after/)
      .waitFor()
    assert.equal(await page.locator(".work-overview .badge").first().innerText(), "Inconclusive")
    assert.equal(await page.locator(".work-criteria .badge").innerText(), "Inconclusive")
    assert.deepEqual(errors, [])
  },
)
test(
  "a ticket moves from New test through an unassigned request to a linked verification in Chrome",
  { ...linux, timeout: 55000 },
  async (t) => {
    const { commit } = register("ticket")
    const saved = commit("saved")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(9000)
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const dialog = page.getByRole("dialog")
    const brief = "# Verify an edit\n- A saved item should leave drafts\n- Keep a nonempty file"
    await page.goto(ui.url + "/#projects")
    await button("New test").click()
    await dialog.getByLabel("What should we test?").fill(brief)
    await button("Local project").click()
    await dialog.getByLabel("Local project").selectOption("ticket")
    await dialog.getByText("Planned revision").waitFor()
    assert.equal(await dialog.getByLabel("What should we verify?").inputValue(), brief)
    assert.equal(await dialog.locator(".project-clause").count(), 2)
    assert.equal(await dialog.locator(".project-clause .selected").count(), 0)
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
    await button("save/drafts").click()
    await dialog.getByText("1 of 2 assigned").waitFor()
    await dialog.getByText(new RegExp(saved.slice(0, 10))).waitFor()
    await button("Queue 1 check").click()
    await page
      .locator(".work-report")
      .getByText(/files verified/)
      .waitFor()
    const first = work(recent("ticket")[0]!.id)
    assert.equal(first.verdict, "inconclusive")
    assert.equal(first.plan.order.brief, brief)
    assert.equal(first.plan.source.commit, saved)
    await page.getByRole("link", { name: "Projects", exact: true }).last().click()
    const open = page.getByRole("region", { name: "Open requests" })
    await open.getByText("Verify an edit").waitFor()
    await fits(page)
    await accessible(page)
    await open.getByText("Verify an edit").click()
    await button("Update coverage").click()
    await button("extra").click()
    await dialog.getByText("2 of 2 assigned").waitFor()
    await fits(page)
    await accessible(page)
    await button("Verify assignments").click()
    await page.waitForURL((url) => url.hash.startsWith("#projects/") && !url.hash.includes(first.id))
    await page
      .locator(".work-report")
      .getByText(/files verified/)
      .waitFor()
    const latest = work(recent("ticket")[0]!.id)
    assert.equal(latest.verdict, "pass")
    assert.equal(latest.previous, first.id)
    assert.equal(latest.plan.order.brief, brief)
    assert.deepEqual(
      latest.plan.checks.map((c) => c.id),
      ["save", "extra"],
    )
    await page.getByRole("link", { name: "Projects", exact: true }).last().click()
    await button("New request").click()
    assert.equal(await open.getByText("Verify an edit").count(), 0)
    await dialog.getByLabel("Local project").selectOption("ticket")
    await dialog
      .getByLabel("Load project requirement")
      .setInputFiles({ name: "ticket.md", mimeType: "text/markdown", buffer: Buffer.from(brief) })
    await dialog.getByText("2 of 2 assigned").waitFor()
    assert.equal(await dialog.getByText("Reused from a verified request").count(), 2)
    assert.deepEqual(errors, [])
  },
)

test("recheck a ticket from a newer commit without rebuilding its request in Chrome", linux, async (t) => {
  const id = "sweep-browser"
  const { base, commit } = register(id)
  const failed = await submit(
    { project: id, title: "Recheck drafts", criteria: [{ text: "Leaves drafts", checks: ["save/drafts"] }] },
    undefined,
    true,
  )
  assert.equal(failed.verdict, "fail")
  const fixed = commit("saved")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(7500)
  await page.goto(ui.url + "/#projects")
  const area = page.getByRole("region", { name: "Open requests" })
  await area.getByRole("button", { name: "Review new commits" }).click()
  const plan = area.locator(".request-sweep")
  await plan.getByText(base.slice(0, 8) + " → " + fixed.slice(0, 8), { exact: false }).waitFor()
  assert.equal(recent(id).length, 1)
  await page.evaluate(axe.source)
  await fits(page)
  await accessible(page)
  const send = plan.getByRole("button", { name: /^Recheck \d+ requests?$/ })
  await send.click()
  await page
    .getByText(/Queued \d+ requests?\./)
    .first()
    .waitFor()
  const w = await wait(recent(id)[0]!.id)
  assert.equal(w.previous, failed.id)
  assert.equal(w.verdict, "pass")
  assert.equal(w.plan.source.commit, fixed)
  assert.deepEqual(w.plan.order.criteria, failed.plan.order.criteria)
  await page.reload()
  await page
    .getByText("Review " + id, { exact: true })
    .first()
    .waitFor()
  assert.equal(await area.getByText("Recheck drafts", { exact: true }).count(), 0)
})

test(
  "test reliability in Chrome previews one private fault and keeps it out of project results",
  { ...linux, timeout: 50000 },
  async (t) => {
    const id = "calibration"
    const { commit } = register(id, true)
    commit("saved")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    page.setDefaultTimeout(9500)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const modal = page.getByRole("dialog")
    await page.goto(ui.url + "/#projects")
    await page.getByRole("link", { name: /Test reliability · 0 of 1/ }).click()
    await page.getByRole("heading", { name: "Test reliability" }).waitFor()
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
    await page.getByLabel("Filter faults by project").selectOption(id)
    await button("Preview open faults").click()
    await modal.getByText("Expected failure · Save <item>", { exact: true }).waitFor()
    await fits(page)
    await accessible(page)
    assert.equal(recent(id).length, 0)
    commit("saved again")
    await button("Run 1 fault").click()
    await modal.getByText(/calibration changed/).waitFor()
    assert.equal(recent(id).length, 0)
    await page.keyboard.press("Escape")
    commit("saved")
    await button("Preview open faults").click()
    await button("Run 1 fault").click()
    await page.getByText("1 of 1 faults caught", { exact: true }).waitFor({ timeout: 17000 })
    await page.getByRole("link", { name: "Evidence", exact: true }).click()
    await page.getByText("Caught", { exact: true }).waitFor()
    await page.getByText(/Only the expected test failed/).waitFor()
    await page
      .getByText(/Modified copy/)
      .first()
      .waitFor()
    assert.equal(await button("Repeat trial").count(), 0)
    await fits(page)
    await accessible(page)
    await page.getByRole("link", { name: "Test reliability", exact: true }).click()
    await button("Preview repeat").waitFor()
    await page.locator(".fault-board").getByRole("link", { name: "Projects", exact: true }).click()
    await button("Choose checks for Review calibration").waitFor()
    assert.equal(
      await page
        .locator(".project-item")
        .filter({ hasText: "Review calibration" })
        .getByText("Untested", { exact: true })
        .count(),
      1,
    )
    assert.equal(await page.locator(".work-entry").filter({ hasText: "Keep the item in drafts" }).count(), 0)
    assert.deepEqual(errors, [])
  },
)

test(
  "investigate a real Git range in Chrome and recover the verified boundary after a reload",
  { ...linux, timeout: 48000 },
  async (t) => {
    const id = "bisect"
    const { commit, dir } = register(id)
    const base = commit("saved")
    git(dir, "commit", "--allow-empty", "-qm", "Still saved")
    const good = git(dir, "rev-parse", "HEAD")
    const broken = commit("waiting")
    commit("draft again")
    const w = await submit({ project: id, against: base }, undefined, true)
    assert.equal(w.results[0]!.comparison, "regression")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(11000)
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const range = page.locator(".investigation")
    await page.goto(ui.url + "/#projects/" + w.id)
    await button("Find the change").click()
    await range.getByText("Regression range").waitFor()
    await range.getByText(/3 steps apart/).waitFor()
    await page.evaluate(axe.source)
    await fits(page)
    await accessible(page)
    assert.equal(recent(id).length, 1)
    await button("Narrow the range").click()
    await range.getByText("Passing parent and failing child").waitFor({ timeout: 20000 })
    const phase = async () => {
      await range.getByText(/1 step apart/).waitFor()
      await range.locator("code[title='" + good + "']").waitFor()
      await range.locator("code[title='" + broken + "']").waitFor()
      assert.equal(await range.locator("a").count(), 2)
      assert.equal(recent(id).length, 3)
    }
    await phase()
    await fits(page)
    await accessible(page)
    await page.reload()
    await phase()
    await range.locator("a").first().click()
    await page.getByText(/Diagnostic run for/).waitFor()
    assert.equal(await button("Run again").count(), 0)
    assert.equal(await button("Check a fix").count(), 0)
    await page.getByRole("link", { name: "Original regression" }).click()
    await phase()
    assert.deepEqual(errors, [])
  },
)
