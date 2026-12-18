import "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import axe from "axe-core"
import { unzipSync } from "fflate"
import { once } from "node:events"
import { createServer } from "node:http"
import { launch } from "../src/browser.ts"
import { configSchema } from "../src/model.ts"
import { config, init, saveConfig } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { history } from "../src/run.ts"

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
  await page.getByText("What should we test?", { exact: true }).waitFor()
  await page.locator("header").getByRole("button", { name: "New test" }).click()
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
  await page.locator("header").getByRole("button", { name: "New test" }).click()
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
  await page.locator("header").getByRole("button", { name: "New test" }).click()
  await modal.getByRole("textbox", { name: "What should we test?" }).fill("test sample for validation")
  await modal.getByRole("button", { name: "Preview plan" }).click()
  await modal.getByText("4 required observations").waitFor()
  await modal.getByRole("button", { name: "Save as test" }).click()
  await modal.getByRole("button", { name: "Save test", exact: true }).click()
  await modal.getByText(/Saved as/).waitFor()
  await modal.getByRole("button", { name: "Run test" }).click()
  await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 20000 })
  assert.equal(history()[0]?.verdict, "fail")
  await page.getByRole("button", { name: "1024 px", exact: true }).click()
  await page.evaluate(axe.source)
  const violations = await page.evaluate(async () => {
    const { violations } = await (window as any).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })
    return violations.map((v: { id: string }) => v.id)
  })
  assert.deepEqual(violations, [])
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
  await page.getByRole("link", { name: "Saved tests" }).click()
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await modal.getByText("4 required observations").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Environments" }).click()
  await page.getByRole("button", { name: "Add environment" }).click()
  await modal.getByLabel("Environment name").fill("stage")
  await modal.getByLabel("Starting URL").fill("https://site.invalid")
  await modal.getByRole("button", { name: "Add environment" }).click()
  await page.getByRole("heading", { name: "stage" }).waitFor()
  await page.getByRole("button", { name: "Add data" }).click()
  await modal.getByLabel("Alias").fill("draft")
  await modal.getByLabel("Fixture values").fill('{"title":"Test"}')
  await modal.getByRole("button", { name: "Add fixture" }).click()
  await modal.waitFor({ state: "hidden" })
  assert.equal(config().environments.stage?.fixtures.draft?.title, "Test")
  await page.getByRole("button", { name: "Add data" }).click()
  await modal.getByRole("button", { name: "Journey", exact: true }).click()
  await modal.getByLabel("Alias").fill("menu")
  await modal.getByRole("button", { name: "Add journey" }).click()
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
  await modal.getByRole("button", { name: "Save permissions" }).click()
  await modal.waitFor({ state: "hidden" })
  await permissions.click()
  assert(await modal.getByLabel("Enable agent tests by default").isChecked())
  assert(await modal.getByLabel("Allow local screenshots").isChecked())
  assert(!(await modal.getByLabel("Allow isolated Python and JavaScript").isChecked()))
  assert.equal(await modal.getByLabel("Read-only POST paths").inputValue(), "/bootstrap\n/search")
  assert.equal(await modal.getByLabel("Agent write paths").inputValue(), "/draft/")
  assert.equal(config().environments.stage?.fixtures.draft?.title, "Test")
  await page.keyboard.press("Escape")
  await page.getByRole("link", { name: "Models" }).click()
  await page.getByLabel("Model", { exact: true }).first().fill("localtest/plan")
  await page.getByLabel("Thinking").first().selectOption("high")
  await page.getByRole("button", { name: "Save models" }).click()
  await page.getByText("Saved on this computer.").waitFor()
  assert.equal(config().models.planner?.model, "localtest/plan")
  assert.equal(config().models.planner?.thinking, "high")
  await page.reload()
  assert.equal(await page.getByLabel("Thinking").first().inputValue(), "high")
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
