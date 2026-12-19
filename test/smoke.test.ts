import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { once } from "node:events"
import { launch } from "../src/browser.ts"
import { getRun, init, root } from "../src/local.ts"
import { configSchema, type Run } from "../src/model.ts"
import { overview } from "../src/overview.ts"
import { frozen, plan } from "../src/plan.ts"
import { splitRequest, smokeGoal } from "../src/request.ts"
import { history, start } from "../src/run.ts"
import { serve } from "../src/server.ts"

init()
async function target(t: TestContext) {
  const visits: string[] = []
  const host = createServer((req, res) => {
    if (req.url === "/favicon.ico") return res.writeHead(204).end()
    visits.push(req.method + " " + req.url)
    res.writeHead(req.url === "/missing" ? 404 : 200, { "content-type": "text/html" })
    res.end(`<!doctype html><html lang="en"><title>Tests</title>
      <main style="min-width:${req.url === "/wide" ? 780 : 100}px"><h1>Test page</h1>
      <button onclick="fetch('/activated')">Continue</button></main></html>`)
  }).listen(0, "127.0.0.1")
  t.after(() => {
    host.close()
  })
  await once(host, "listening")
  const binding = host.address()
  assert(binding && typeof binding === "object")
  return { visits, url: "127.0.0.1:" + binding.port }
}

test("plain requests preserve the requirement and never pass partial keyword matches", async () => {
  assert.deepEqual(splitRequest("test localhost:4300/library for save\nthen return"), {
    target: "http://localhost:4300/library",
    goal: "save\nthen return",
  })
  assert.equal(splitRequest("preview.invalid/library").target, "https://preview.invalid/library")
  assert.equal(splitRequest("staging for focus").target, "staging")
  const cfg = configSchema.parse({
    models: { planner: { model: "example/model", thinking: "medium" } },
    environments: { staging: { url: "https://preview.invalid/", allowModels: true, screenshots: false } },
  })
  const guest = await plan("test staging", cfg)
  assert.equal(guest.effect, "inspect")
  assert.equal(guest.screenshots, false)
  assert.deepEqual(guest.models, {})
  assert.deepEqual(guest.checks[0]?.required.length, 7)
  const again = await plan(frozen(guest), cfg)
  assert.deepEqual(guest.checks, again.checks)
  const goal = "At mobile width confirm that a private note remains saved after a reload"
  const partial = await plan("preview.invalid for " + goal)
  assert(partial.coverageGaps.length)
  assert.throws(() => frozen(partial), /coverage gaps/)
  const mixed = await plan({ target: "staging", goal, checks: ["smoke"] }, cfg)
  assert(mixed.coverageGaps.length)
  for (const opts of [{ account: "member" }, { checks: ["smoke", "layout"] }, { usePi: true }]) {
    await assert.rejects(plan({ ...guest.request, ...opts }, cfg), /on its own/)
  }
  await assert.rejects(plan(guest.request, cfg, undefined, { allowCommit: true }), /on its own/)
})
test("CLI smoke loads one document per width, takes no actions and needs no provider", async (t) => {
  const { url, visits } = await target(t)
  const run = await new Promise<Run>((resolve, reject) => {
    execFile(
      process.execPath,
      ["src/cli.ts", "smoke", url + "/one", "--widths", "390,1024", "--no-screenshots", "--json"],
      { cwd: root },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(stdout + stderr))
        resolve(JSON.parse(stdout))
      },
    )
  })
  assert.equal(run.verdict, "pass")
  assert.equal(run.plan.goal, smokeGoal)
  assert.equal(run.plan.screenshots, false)
  assert(run.rows.every((r) => !r.evidence))
  assert.deepEqual(run.coverage, { required: 14, reached: 14, missing: [] })
  assert.deepEqual(visits, ["GET /one", "GET /one"])
  assert.deepEqual(run.plan.models, {})
  assert.match(overview(run).fallback, /passed all seven checks at 390 and 1024 px/)
  const missing = await start(
    await plan({ target: "http://" + url + "/missing", widths: [320], goal: smokeGoal }),
  ).done
  assert.equal(missing.verdict, "fail")
  assert.equal(missing.coverage.reached, 1)
  assert.match(overview(missing).fallback, /HTTP 404 at 320 px/)
})
test("New test accepts a fresh address, explains the issue and reopens it for a story", async (t) => {
  const { url, visits } = await target(t)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } })
  page.setDefaultTimeout(12000)
  await page.goto(ui.url)
  await page.locator("header").getByRole("button", { name: "New test" }).click()
  const modal = page.getByRole("dialog")
  const site = modal.getByLabel("URL or environment")
  await site.fill(url + "/wide")
  assert(await modal.getByLabel("Save screenshots locally").isChecked())
  await site.press("Enter")
  await modal.waitFor({ state: "hidden" })
  await page.getByText("The page extends past the screen at 390 px.").waitFor()
  const run = getRun(history()[0]!.id)
  assert.equal(run.verdict, "review")
  assert(run.rows.some((r) => r.evidence))
  assert.equal(run.coverage.reached, 14)
  assert.deepEqual(visits, ["GET /wide", "GET /wide"])
  await page
    .locator(".report-header")
    .getByText(url + "/wide", { exact: true })
    .waitFor()
  await page.getByText("What was checked?", { exact: true }).click()
  await page.getByText("Browser timings", { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  await page.getByLabel("Run options").click()
  await page.getByRole("button", { name: "Test a requirement here" }).click()
  await modal.waitFor()
  assert.equal(await site.inputValue(), "http://" + url + "/wide")
  assert.equal(await modal.getByLabel("What should we test?").inputValue(), "")
})
