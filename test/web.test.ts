import "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { unzipSync } from "fflate"
import { once } from "node:events"
import { createServer } from "node:http"
import { launch } from "../src/browser.ts"
import { configSchema, type Run } from "../src/model.ts"
import { randomUUID } from "node:crypto"
import { report } from "../src/report.ts"
import { overview } from "../src/overview.ts"
import { config, init, saveConfig, loadCase, removeCase, getRun, runPath, write } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { history, start } from "../src/run.ts"
import { hasPi } from "../src/pi.ts"
import { join } from "node:path"
import { plan } from "../src/plan.ts"
import { coverage, summary, storyboard } from "../src/results.ts"
import { withScreenshots } from "../src/handoff.ts"
import { copyFileSync, writeFileSync, unlinkSync } from "node:fs"

init()
test("local API accepts only same-origin actions and single-use previews", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const html = await (await fetch(ui.url)).text()
  const token = html.match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const post = async (path: string, data: unknown, origin = ui.url, key = token) =>
    fetch(ui.url + "/api/" + path, {
      method: "POST",
      headers: { origin, "X-QA-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
  const headers = { "X-QA-Key": token }
  assert.equal((await fetch(ui.url + "/api/catalog")).status, 403)
  assert.equal((await fetch(ui.url + "/api/catalog", { headers })).status, 200)
  assert.equal((await post("plan", { input: "sample" }, "https://wrong.invalid")).status, 403)
  assert.equal((await post("plan", { input: "sample" }, ui.url, "bad")).status, 403)
  assert.equal((await post("start", { token: crypto.randomUUID(), plan: {} })).status, 400)
  const preview = await (
    await post("plan", { input: { target: "sample", goal: "Test", checks: ["validation"], widths: [320] } })
  ).json()
  assert(preview.token)
  const { id } = await (await post("start", { token: preview.token })).json()
  assert(id)
  assert.equal((await post("start", { token: preview.token })).status, 400)
  const sse = await (await fetch(ui.url + "/api/runs/" + id + "/events", { headers })).text()
  assert(sse.includes('"verdict":"running"'))
  assert(sse.includes('"verdict":"fail"'))
  assert.match(sse, /"imageHashes":\{"shot-1\.png":"[0-9a-f]{64}"/)
  for (const name of ["report.html", "result.json", "shot-1.png"]) {
    const res = await fetch(ui.url + "/api/runs/" + id + "/" + name, { headers })
    assert.equal(res.status, 200)
    assert((await res.arrayBuffer()).byteLength > 100)
  }
  const downloads = ["brief.md", "findings.json", "handoff.zip", "evidence.zip"]
  for (const name of downloads) {
    const res = await fetch(ui.url + "/api/runs/" + id + "/" + name, { headers })
    assert.equal(res.status, 200)
    assert.match(res.headers.get("content-disposition") || "", /attachment/)
    if (name === "brief.md") assert.match(await res.text(), /Empty title prevents saving/)
    if (name === "findings.json") assert.equal((await res.json()).format, "qa-workbench/v1")
    if (name.endsWith(".zip")) {
      const files = unzipSync(new Uint8Array(await res.arrayBuffer()))
      assert.equal(!!files["shot-1.png"], name === "evidence.zip")
      assert(files["findings.schema.json"])
      assert(!files["run.json"])
    }
  }
  assert.equal((await fetch(ui.url + "/api/runs/" + id + "/other.png", { headers })).status, 404)
  assert.equal((await post("remove", { id })).status, 200)
  assert.equal(history().length, 0)
})
test("a submitting plan must be approved per run and cannot be widened by the UI", async (t) => {
  saveConfig(
    configSchema.parse({
      environments: {
        sandbox: {
          url: "https://site.invalid",
          widths: [700],
          recipes: {
            publish: {
              title: "Publish",
              effect: "commit",
              steps: [
                { op: "expect", id: "complete", title: "Completed", selector: "main", state: "visible" },
              ],
            },
          },
        },
      },
    }),
  )
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(5000)
  await page.goto(ui.url)
  await page.locator('header a[href="#apps"][aria-current="page"]').waitFor()
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox", { name: "What should we test?" }).fill("test sandbox for publish")
  await modal.getByRole("button", { name: "Preview plan" }).click()
  const run = modal.getByRole("button", { name: "Run test" })
  await run.waitFor()
  assert(await run.isDisabled())
  await modal.getByRole("checkbox").check()
  assert(await run.isEnabled())
  await modal.getByRole("button", { name: "Edit", exact: true }).click()
  await modal.getByRole("button", { name: "Preview plan" }).click()
  await run.waitFor()
  assert(await run.isDisabled())
  assert.equal(history().length, 0)
  await page.keyboard.press("Escape")
})
test("web journey from a description through save, progress, evidence, replay, and small screens", async (t) => {
  saveConfig(configSchema.parse({}))
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 } })
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url)
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  const modal = page.getByRole("dialog")
  await modal
    .getByRole("textbox", { name: "What should we test?" })
    .fill('test sample for heading "New entry" and button "Save"')
  await modal.getByRole("button", { name: "Preview plan" }).click()
  await modal.getByText("Visible button named “Save”").waitFor()
  await modal.getByText("Inspect", { exact: true }).waitFor()
  await modal.getByRole("button", { name: "Edit", exact: true }).click()
  await modal.getByLabel("Structured request").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  const checklist = 'Acceptance criteria\n- heading "New entry"\n- button "Save"\n- click Save'
  const description = modal.getByRole("textbox", { name: "What should we test?" })
  await description.fill("test sample for " + checklist)
  for (let i = 0; i < 2; i++) {
    await modal.getByRole("button", { name: "Preview plan" }).click()
    await modal.getByText("Visible button named “Save”").waitFor()
    await modal.getByText("No visibility check for line 4 “click Save”.").waitFor()
    assert.equal(await modal.getByRole("button", { name: "Save as test" }).count(), 0)
    await modal.getByRole("button", { name: "Edit", exact: true }).click()
    assert.equal(await description.inputValue(), checklist)
  }
  await description.fill(checklist.replace("click Save", 'textbox "Title"'))
  await modal.getByRole("button", { name: "Preview plan" }).click()
  await modal.getByText("Visible textbox named “Title”").waitFor()
  await modal.getByRole("button", { name: "Save as test" }).waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  await modal.getByRole("textbox", { name: "What should we test?" }).fill("test sample for validation")
  await page.setViewportSize({ width: 320, height: 680 })
  await modal.getByText("Test data and screen size").click()
  const data = modal.getByRole("combobox", { name: "Test data", exact: true })
  await modal.getByText("Test data fields · title").waitFor()
  assert.match(await data.locator("option:checked").innerText(), /draft/)
  const size = await data.boundingBox()
  assert(size && size.width > 240)
  const controls = modal.locator(".checks-grid input")
  assert((await controls.count()) > 2)
  await controls.first().focus()
  for (let i = 0; i < (await controls.count()); i++) {
    if (i) await page.keyboard.press("Tab")
    const box = await controls.nth(i).evaluate((el) => {
      const b = el.getBoundingClientRect()
      const visible = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === el
      return { focused: document.activeElement === el, visible, large: b.width >= 24 && b.height >= 24 }
    })
    assert.deepEqual(box, { focused: true, visible: true, large: true })
  }
  await page.setViewportSize({ width: 1280, height: 920 })
  await modal.getByRole("button", { name: "Preview plan" }).click()
  await modal.getByText("4 required observations").waitFor()
  await modal.getByRole("button", { name: "Save as test" }).click()
  await modal.getByRole("button", { name: "Save test", exact: true }).click()
  await modal.getByText(/Saved as/).waitFor()
  await modal.getByRole("button", { name: "Run test" }).click()
  await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 20000 })
  assert.equal(history()[0]?.verdict, "fail")
  const attempt = history()[0]!
  assert(attempt.saved)
  assert.equal(loadCase(attempt.saved).request.goal, attempt.goal)
  assert.equal(getRun(attempt.id).saved, attempt.saved)
  const runs = page.getByLabel("Search runs")
  await runs.fill("CHECKS sample validation")
  await page
    .locator(".item.active .item-info")
    .getByText(/Checks · [0-9]/)
    .waitFor()
  assert.match(await page.locator(".item.active .item-info").innerText(), /2 failures/)
  await runs.fill("recording sample validation")
  await page.getByText("No runs match that search.").waitFor()
  await runs.fill("")
  await page.getByRole("button", { name: "1024 px", exact: true }).click()
  await page.evaluate(axe.source)
  const scan = () =>
    page.evaluate(async () => {
      const { violations } = await (window as any).axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })
      return violations.map((v: { id: string; nodes: { html: string }[] }) => ({
        id: v.id,
        nodes: v.nodes.map((n) => n.html),
      }))
    })
  assert.deepEqual(await scan(), [])
  await page.getByRole("button", { name: /View screenshot for/ }).click()
  await modal.getByRole("img").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Timeline", exact: true }).click()
  await page.getByText("Run ended · fail").waitFor()
  await page.getByRole("button", { name: "Plan", exact: true }).click()
  await page.getByText("4 required observations").waitFor()
  await page.getByRole("button", { name: "Checks", exact: true }).click()
  await page.getByRole("button", { name: "Run again" }).click()
  await modal.getByRole("button", { name: "Run test" }).waitFor()
  await page.keyboard.press("Escape")
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 760 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      "Overflow at " + width,
    )
  }
  await page.getByRole("button", { name: "Export for agents" }).click()
  await modal.getByText("Preview the Markdown brief").click()
  await modal.locator("pre").filter({ hasText: "Empty title prevents saving" }).waitFor()
  const zip = modal.getByRole("link", { name: "Download ZIP" })
  assert.match((await zip.getAttribute("href"))!, /handoff.zip$/)
  await modal.getByRole("checkbox").check()
  assert.match((await zip.getAttribute("href"))!, /evidence.zip$/)
  const download = page.waitForEvent("download")
  await zip.click()
  assert.match((await download).suggestedFilename(), /evidence.zip$/)
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Tests", exact: true }).click()
  const search = page.getByRole("searchbox", { name: "Search saved tests" })
  await search.waitFor()
  assert.deepEqual(await scan(), [])
  await search.fill("no-result-here")
  await page.getByText("No saved tests match these filters.").waitFor()
  await page.getByRole("button", { name: "Clear filters" }).click()
  assert.equal(await search.inputValue(), "")
  await search.fill("VALidation sample")
  assert.equal(
    await page.getByRole("link", { name: /Latest run/ }).getAttribute("href"),
    "#runs/" + history()[0]?.id,
  )
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await modal.getByText("4 required observations").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Workspace" }).click()
  await page.getByRole("link", { name: "Environment setup" }).click()
  await page.getByRole("button", { name: "Add environment" }).click()
  await modal.getByLabel("Environment name").fill("stage")
  await modal.getByLabel("Starting URL").fill("https://site.invalid")
  await modal.getByRole("button", { name: "Add environment" }).click()
  await page.getByRole("heading", { name: "stage" }).waitFor()
  await page.getByRole("button", { name: "Test setup" }).click()
  await modal.getByRole("button", { name: "Add data" }).click()
  await modal.getByLabel("Name", { exact: true }).fill("Draft title")
  await modal.getByLabel("Value", { exact: true }).fill("Private draft")
  await modal.getByRole("button", { name: "Save data" }).click()
  await modal.getByText("Available when useful").waitFor()
  assert.equal(config().environments.stage?.fixtures["draft-title"]?.["draft-title"], "Private draft")
  assert.equal(config().environments.stage?.fixture, undefined)
  await modal.getByRole("button", { name: "Add data" }).click()
  await modal.getByLabel("Name", { exact: true }).fill("Archive note")
  await modal.getByLabel("Note for agents").fill("Archived drafts are read-only.")
  await modal.getByRole("button", { name: "Save data" }).click()
  await modal.getByText("Archived drafts are read-only.").waitFor()
  assert.equal(await modal.getByText("Available when useful").count(), 2)
  assert.equal(await modal.getByRole("button", { name: "Test a requirement" }).isEnabled(), true)
  assert.equal(config().environments.stage?.fixture, undefined)
  assert(!(await page.evaluate(async () => (await fetch("/api/catalog")).text())).includes("Private draft"))
  await modal.getByText("Advanced tools").click()
  await modal.getByRole("button", { name: /Import a journey/ }).click()
  await modal.getByLabel("Journey ID").fill("menu")
  await modal.getByRole("button", { name: "Add journey" }).click()
  await modal.getByText("Journey added.").waitFor()
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "hidden" })
  assert.equal(config().environments.stage?.recipes.menu?.steps?.length, 4)
  const permissions = page.getByRole("button", { name: "Permissions" })
  await permissions.click()
  await modal.getByLabel("Enable agent tests by default").check()
  await modal.getByLabel("Allow local screenshots").check()
  await modal.getByLabel("Allow isolated Python and JavaScript").uncheck()
  await modal.getByText("Network permissions").click()
  await modal.getByLabel("Read-only POST paths").fill("/bootstrap\n/search")
  await modal.getByLabel("Agent write paths").fill("/draft/")
  assert.equal(await modal.getByLabel("Submission POST paths").isVisible(), false)
  await modal.getByText("Submissions that need approval").click()
  await modal.getByLabel("External submission origins").fill("https://gateway.invalid")
  await modal.getByLabel("Submission POST paths").fill("/submit")
  await modal.getByRole("button", { name: "Save permissions" }).click()
  await modal.waitFor({ state: "hidden" })
  await permissions.click()
  assert(await modal.getByLabel("Enable agent tests by default").isChecked())
  assert(await modal.getByLabel("Allow local screenshots").isChecked())
  assert(!(await modal.getByLabel("Allow isolated Python and JavaScript").isChecked()))
  assert.equal(await modal.getByLabel("Read-only POST paths").inputValue(), "/bootstrap\n/search")
  assert.equal(await modal.getByLabel("Agent write paths").inputValue(), "/draft/")
  assert.equal(await modal.getByLabel("External submission origins").inputValue(), "https://gateway.invalid")
  assert.equal(await modal.getByLabel("Submission POST paths").inputValue(), "/submit")
  assert.equal(config().environments.stage?.fixtures["draft-title"]?.["draft-title"], "Private draft")
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Workspace" }).click()
  await page.getByRole("link", { name: "Model settings" }).click()
  await page.getByLabel("Runner default").fill("localtest/default")
  await page.getByRole("button", { name: "Use for all roles" }).click()
  assert.equal(await page.locator('input[name="executor"]').inputValue(), "localtest/default")
  await page.getByLabel("Model", { exact: true }).first().fill("localtest/plan")
  await page.getByLabel("Thinking").first().selectOption("high")
  await page.getByRole("button", { name: "Save models" }).click()
  await page.getByText("Saved on this computer.").waitFor()
  assert.equal(config().runnerModel, "localtest/default")
  assert.equal(config().models.planner?.model, "localtest/plan")
  assert.equal(config().models.planner?.thinking, "high")
  await page.reload()
  assert.equal(await page.getByLabel("Runner default").inputValue(), "localtest/default")
  assert.equal(await page.getByLabel("Thinking").first().inputValue(), "high")
  await page.getByLabel("Runner default").fill("")
  await page.getByRole("button", { name: "Save models" }).click()
  await page.getByText("Saved on this computer.").waitFor()
  assert.equal(config().runnerModel, undefined)
  assert.equal(config().models.planner?.model, "localtest/plan")
  assert.equal(await page.getByLabel("Thinking").last().inputValue(), "medium")
  assert.deepEqual(errors, [])
})
test("reviewing an old run restores its checks and surfaces a changed environment", async (t) => {
  const site = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" })
    res.end("<p>Loaded</p>")
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  const cfg = configSchema.parse({
    environments: { stage: { url: `http://127.0.0.1:${addr.port}`, widths: [390] } },
  })
  saveConfig(cfg)
  const ui = await serve(0)
  t.after(() => ui.close())
  const html = await (await fetch(ui.url)).text()
  const token = html.match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const post = async (path: string, data: unknown) =>
    (
      await fetch(ui.url + "/api/" + path, {
        method: "POST",
        headers: { origin: ui.url, "X-QA-Key": token, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      })
    ).json()
  const p = await post("plan", { input: "test stage for render" })
  const run = await post("start", { token: p.token })
  await (await fetch(ui.url + "/api/runs/" + run.id + "/events", { headers: { "X-QA-Key": token } })).text()
  cfg.environments.stage!.url += "/changed"
  saveConfig(cfg)
  const preview = await post("plan", { previous: run.id })
  assert.deepEqual(preview.plan.checks, p.plan.checks)
  assert(preview.plan.warnings[0].includes("changed"))
  assert.notEqual(preview.plan.revision, p.plan.revision)
})

test(
  "sandbox opt-in is separate from preview approval and is cleared by editing and loading a saved case",
  { skip: !hasPi() },
  async (t) => {
    saveConfig(
      configSchema.parse({
        models: { executor: { model: "test/executor", thinking: "low" } },
        environments: {
          checkout: {
            url: "https://merchant.invalid/",
            allowModels: true,
            commitOrigins: ["https://gateway.invalid"],
          },
          ordinary: { url: "https://site.invalid/", allowModels: true },
        },
      }),
    )
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(5000)
    await page.goto(ui.url)
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
    await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
    const modal = page.getByRole("dialog")
    const text = modal.getByRole("textbox", { name: "What should we test?" })
    const intent = modal.getByRole("checkbox", { name: "Plan one sandbox submission" })
    const confirm = modal.getByRole("checkbox", { name: /authorize one submission/ })
    const run = modal.getByRole("button", { name: "Run test", exact: true })
    const btn = (name: string) => modal.getByRole("button", { name, exact: true })
    await text.fill("test ordinary for checkout")
    assert.equal(await intent.count(), 0)
    await text.fill("test checkout for one sandbox order")
    await intent.check()
    await btn("Inspect and plan").waitFor()
    await text.fill("test ordinary for checkout")
    await text.fill("test checkout for one sandbox order")
    assert(!(await intent.isChecked()))
    await btn("JSON").click()
    await modal.getByLabel("Structured request").fill(
      JSON.stringify({
        target: "checkout",
        goal: "One order",
        usePi: true,
        agentPlan: {
          strategy: "Order once",
          steps: ["Check confirmation."],
          checkpoints: [{ id: "receipt", title: "Receipt", expected: "Confirmation." }],
        },
      }),
    )
    await intent.check()
    await btn("Preview plan").click()
    await run.waitFor()
    assert(await run.isDisabled())
    assert(!(await confirm.isChecked()))
    await confirm.check()
    assert(await run.isEnabled())
    await btn("Edit").click()
    assert(!(await intent.isChecked()))
    await intent.check()
    await btn("Preview plan").click()
    await run.waitFor()
    assert(await run.isDisabled())
    await btn("Save as test").click()
    await modal.getByLabel("Test name").fill("sandbox-submit")
    await btn("Save test").click()
    await modal.getByText(/Saved as/).waitFor()
    const saved = loadCase("sandbox-submit")
    assert(saved.requiresCommit)
    assert(!JSON.stringify(saved).includes("allowCommit"))
    await page.keyboard.press("Escape")
    await page.getByRole("link", { name: "Tests", exact: true }).click()
    await page
      .locator("article")
      .filter({ hasText: "sandbox-submit" })
      .getByRole("button", { name: "Preview", exact: true })
      .click()
    await run.waitFor()
    assert(await run.isDisabled())
    assert(!(await confirm.isChecked()))
    removeCase("sandbox-submit")
  },
)

test("old screenshots group by adjacent content per width and jump to a filtered-out check", async (t) => {
  saveConfig(configSchema.parse({}))
  const job = start(
    await plan({ target: "sample", goal: "Two widths", checks: ["validation"], widths: [390, 1024] }),
  )
  await job.done
  const run = getRun(job.id)
  const root = runPath(run.id)
  const original = run.rows.find((r) => r.evidence)!
  assert(original)
  // Simulate an existing journey before the storyboard. The same image
  // returns after another screen and must remain a separate visit.
  const path = (n: number) => join(root, "shot-" + n + ".png")
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
  page.setDefaultTimeout(5000)
  await page.setContent("<h1>Another screen</h1>")
  writeFileSync(path(3), await page.screenshot())
  for (const n of [2, 4, 5, 6]) copyFileSync(path(1), path(n))
  copyFileSync(path(3), path(7))
  copyFileSync(path(3), path(8))
  run.rows = Array.from({ length: 8 }, (_, i) => ({
    ...original,
    id: "case-" + (i % 4),
    title: "Checkpoint " + ((i % 4) + 1),
    status: i === 1 ? "fail" : "pass",
    width: i < 4 ? 390 : 1024,
    evidence: "shot-" + (i + 1) + ".png",
    time: i,
  }))
  for (const n of [9, 10]) {
    copyFileSync(path(n === 9 ? 3 : 1), path(n))
    run.rows.push({
      ...original,
      id: "extra-" + n,
      title: "Extra " + n,
      status: "pass",
      width: 390,
      evidence: "shot-" + n + ".png",
      time: n,
    })
  }
  write(join(root, "run.json"), run)
  const { mode, durationMs, ...older } = summary(run)
  write(join(root, "summary.json"), older)
  const previous = history().find((r) => r.id === run.id)
  assert.equal(previous?.mode, mode)
  assert.equal(previous?.durationMs, durationMs)
  const screens = storyboard(withScreenshots(run), 390)
  assert.deepEqual(
    screens.map((s) => s.rows.length),
    [2, 1, 1, 1, 1],
  )
  assert.equal(screens[0]?.primary.status, "fail")
  const reviewed: Run = {
    ...run,
    rows: [...run.rows, { ...run.rows[1]!, quality: true, check: "reviewer", status: "review", time: 12 }],
  }
  const updated = storyboard(withScreenshots(reviewed), 390)
  assert.deepEqual(
    updated.map((s) => s.rows.length),
    [3, 1, 1, 1, 1],
  )
  assert.equal(updated[0]?.rows.at(-1)?.check, "reviewer")
  assert.equal(updated[0]?.primary.status, "fail")
  const ui = await serve(0)
  t.after(() => ui.close())
  await page.goto(ui.url + "/#runs/" + run.id)
  const strip = page.locator(".story")
  await strip.waitFor()
  const modal = page.getByRole("dialog")
  assert.equal(await strip.locator(".frame").count(), 5)
  assert(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth))
  await strip.getByRole("button", { name: "Scroll to later screenshots" }).click()
  await page.waitForFunction(() => document.querySelector(".filmstrip")!.scrollLeft > 0)
  assert.equal(await strip.locator(".frame-count").innerText(), "+1")
  await page.getByLabel("Screenshot width").selectOption("1024")
  assert.equal(await strip.locator(".frame").count(), 2)
  await page.locator(".filters button").filter({ hasText: "Failed" }).click()
  assert.equal(await page.locator("article.finding").count(), 1)
  await strip.locator(".frame").first().click()
  await modal.waitFor()
  await modal.getByRole("button", { name: "Next screenshot" }).click()
  assert.equal(await modal.getByRole("img").getAttribute("src"), "/api/runs/" + run.id + "/shot-7.png")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowRight")
  assert(await modal.getByRole("button", { name: "Next screenshot" }).isDisabled())
  await modal.getByRole("button", { name: /Checkpoint 4/ }).click()
  const focused = page.locator(".finding-title:focus")
  await focused.waitFor()
  assert.match(await focused.innerText(), /Checkpoint 4/)
  assert.equal(await focused.getAttribute("aria-expanded"), "true")
  assert.equal(
    await page.locator(".finding:has(.finding-title:focus) .preview img").getAttribute("src"),
    "/api/runs/" + run.id + "/shot-8.png",
  )
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    assert(
      await page
        .locator(".filmstrip")
        .evaluate(
          (el) =>
            el.clientHeight === el.scrollHeight && document.documentElement.scrollWidth === window.innerWidth,
        ),
    )
  }
  unlinkSync(path(6))
  assert.equal(withScreenshots(run).imageHashes["shot-6.png"], undefined)
})

test("an incomplete run leads with a readable summary and keeps coverage and diagnostics available", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const id = randomUUID()
  const lead = "We couldn't check if the draft survived a refresh. Workbench blocked saving the draft."
  const extra = "More evidence from the original reporter. ".repeat(20)
  const steps = [
    { id: "initial-title", title: "Original draft title", expected: "The draft has a title." },
    { id: "saved-title", title: "Saved draft title", expected: "The title survives a refresh." },
  ]
  const p = await plan(
    {
      target: "sample",
      goal: "Does the draft survive a refresh?",
      agentPlan: { strategy: "Save a draft.", steps: ["Refresh the draft."], checkpoints: steps },
      usePi: true,
      widths: [390, 1280],
    },
    configSchema.parse({ models: { executor: { model: "example/test", thinking: "low" } } }),
  )
  const now = new Date().toISOString()
  const run: Run = {
    id,
    plan: p,
    started: now,
    ended: now,
    verdict: "inconclusive",
    events: [],
    notes: { reporter: lead + "\n\n" + extra },
    activity: [
      {
        role: "reviewer",
        at: Date.now(),
        description: "Check the list",
        tool: "follow_up",
        width: 390,
        checkpoint: { id: "draft-list", title: "Draft in the list", expected: "One draft" },
      },
    ],
    coverage: { reached: 0, required: 0, missing: [] },
    rows: [
      {
        check: "agent",
        id: "agent-outcome",
        width: 390,
        title: "Test completion",
        source: "completion",
        actual: "Missing evidence for initial-title, saved-title.",
        expected: "Record the results.",
        status: "inconclusive",
        time: 1,
      },
      {
        check: "agent",
        id: "restricted",
        width: 390,
        title: "Network scope",
        status: "inconclusive",
        time: 2,
        expected: "Allowed requests",
        actual: "Blocked PUT /drafts",
      },
    ],
  }
  run.coverage = coverage(run)
  const root = runPath(id)
  write(join(root, "run.json"), run)
  write(join(root, "summary.json"), summary(run))
  assert.equal(run.coverage.required, 7)
  const old = overview(run)
  assert.equal(old.lead, lead)
  assert.match(overview({ ...run, notes: {} }).fallback, /Workbench blocked/)
  assert.equal(overview({ ...run, ended: undefined }).count, 0)
  assert.deepEqual(old.byWidth.get(1280), ["Original draft title", "Saved draft title", "Test completion"])
  assert.equal(old.byWidth.get(390)?.at(-1), "Draft in the list")
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
  page.setDefaultTimeout(5000)
  await page.goto(ui.url + "/#runs/" + id)
  const heading = page.getByRole("region", { name: "Run summary" })
  await heading.getByText(lead, { exact: true }).waitFor()
  const results = page.locator(".results")
  assert.doesNotMatch(
    await results.innerText(),
    /Missing evidence|initial-title|Original draft title|More evidence|Blocked PUT/,
  )
  assert.equal(await results.locator(".finding.expanded").count(), 0)
  await heading.getByText("7 unverified observations").click()
  assert.equal(await heading.getByText("Original draft title", { exact: true }).count(), 2)
  await heading.getByText("Draft in the list").waitFor()
  assert.doesNotMatch(await heading.innerText(), /initial-title|agent-outcome/)
  await heading.getByText("More from the reporter").click()
  await heading.getByText(/More evidence from/).waitFor()
  await page.getByRole("button", { name: /Test completion/ }).click()
  await results.getByText(/Missing evidence for/).waitFor()
  const text = "Updated description <i>for readers</i>"
  write(join(root, "reporter.json"), { id, ended: now, text })
  await page.reload()
  await heading.getByText(text, { exact: true }).waitFor()
  assert.equal(await heading.locator("i").count(), 0)
  const downloaded = await page.evaluate(async (id) => {
    const base = "/api/runs/" + id + "/"
    return {
      html: await (await fetch(base + "report.html")).text(),
      raw: await (await fetch(base + "result.json")).json(),
    }
  }, id)
  assert.deepEqual(downloaded.raw, JSON.parse(JSON.stringify(run)))
  assert.equal(downloaded.html, report({ ...run, updatedSummary: text }))
  assert(downloaded.html.includes("Updated description &lt;i&gt;for readers&lt;/i&gt;"))
  assert(!downloaded.html.includes(text))
  assert(downloaded.html.includes("<summary>7 unverified observations</summary>"))
  writeFileSync(join(root, "reporter.json"), "{")
  await page.reload()
  await heading.getByText(lead, { exact: true }).waitFor()
})
