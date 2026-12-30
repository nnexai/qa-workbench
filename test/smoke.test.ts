import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { once } from "node:events"
import { statSync } from "node:fs"
import { join } from "node:path"
import { launch } from "../src/browser.ts"
import { config, getRun, init, root, runPath, saveConfig } from "../src/local.ts"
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
    if (req.url === "/boot")
      return res.end(`<!doctype html><html lang="en"><body>Starting…<script>
      fetch("/initialize?key=private-value",{method:"POST"}).then(()=>document.body.innerHTML="<button>Ready</button>").catch(()=>document.body.innerText="Startup failed")
    </script></body></html>`)
    res.end(`<!doctype html><html lang="en"><title>Tests</title>
      <main style="min-width:${req.url === "/wide" ? 780 : 100}px"><h1>Test page</h1>
      <button onclick="fetch('/activated')">Continue</button></main>
      ${req.url === "/responsive" ? `<script>
        if (innerWidth > 600) document.querySelector("main").dataset.ready = "private-marker"
        else fetch("/missing")
      </script>` : ""}
      ${req.url === "/scoped" ? '<script>fetch("/bootstrap?value=temporary", {method:"POST"}).catch(() => {})</script>' : ""}
      </html>`)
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
test("smoke retains evidence and stops only the width where the ready selector was missing", async (t) => {
  const { url, visits } = await target(t)
  const site = {
    url: "http://" + url + "/responsive",
    ready: '[data-ready="private-marker"]',
    screenshots: true,
  }
  saveConfig(configSchema.parse({ environments: { staging: site } }))
  const run = await start(await plan({ target: "staging", goal: smokeGoal, widths: [390, 1280] })).done
  assert.equal(run.verdict, "inconclusive")
  const blocked = run.rows.find((r) => r.width === 390 && r.id === "render")
  assert.equal(blocked?.status, "inconclusive")
  assert.equal(blocked.blockedBy, "setup")
  assert.match(blocked.actual, /HTTP 200.*ready selector matched no elements after 7\.5 seconds/)
  assert.equal(overview(run).fallback, blocked.actual)
  assert.equal(blocked.network?.[0]?.status, 404)
  assert(blocked.evidence && statSync(join(runPath(run.id), blocked.evidence)).size > 0)
  assert(!JSON.stringify(run).includes("private-marker"))
  assert(!run.rows.some((r) => r.width === 390 && ["layout", "keyboard", "accessibility"].includes(r.id)))
  assert.equal(run.coverage.required, 14)
  assert.equal(run.coverage.reached, 7)
  assert.equal(run.rows.find((r) => r.width === 1280 && r.id === "render")?.status, "pass")
  assert.deepEqual(visits, ["GET /responsive", "GET /missing", "GET /responsive"])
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
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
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

test("a phone can check an exact URL without creating an environment or opening a page", async (t) => {
  const { url, visits } = await target(t)
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 780 } })
  page.setDefaultTimeout(7500)
  await page.goto(ui.url)
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  const modal = page.getByRole("dialog")
  const button = (name: string) => modal.getByRole("button", { name, exact: true })
  await modal.getByLabel("URL or environment").fill(url + "/missing")
  const direct = modal.getByLabel("Check the URL response only")
  await direct.check()
  assert.equal(await modal.getByLabel("Save screenshots locally").count(), 0)
  await button("Preview plan").click()
  await modal.getByText("The target URL returns HTTP 200.", { exact: true }).first().waitFor()
  assert.deepEqual(visits, [])
  await button("Edit").click()
  assert(await direct.isChecked())
  await direct.uncheck()
  await button("Run smoke test").waitFor()
  await direct.check()
  await button("Check response").click()
  await modal.waitFor({ state: "hidden" })
  await page
    .locator(".results")
    .getByText(/returned HTTP 404/)
    .first()
    .waitFor()
  const run = getRun(history()[0]!.id)
  assert.equal(run.verdict, "fail")
  assert.deepEqual(run.plan.widths, [])
  assert.deepEqual(run.plan.models, {})
  assert.deepEqual(visits, ["GET /missing"])
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
})

test("move a pasted page into a named environment after reviewing blocked paths", async (t) => {
  const { url, visits } = await target(t)
  const targetUrl = "http://" + url + "/scoped"
  const first = await start(await plan({ target: targetUrl, goal: smokeGoal, widths: [390] })).done
  assert.deepEqual(visits, ["GET /scoped"])
  assert.equal(first.verdict, "inconclusive")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
  page.setDefaultTimeout(7500)
  const modal = page.getByRole("dialog")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await page.goto(ui.url + "/#runs/" + first.id)
  await button("Set up environment").click()
  assert.equal(await modal.getByLabel("Starting URL").inputValue(), targetUrl)
  assert.equal(await modal.getByLabel("Widths in px").inputValue(), "390")
  await modal.getByText("POST /bootstrap", { exact: true }).waitFor()
  assert(!(await modal.innerText()).includes("temporary"))
  assert.equal(await modal.getByLabel("Read-only POST paths").inputValue(), "")
  assert.equal(await modal.getByLabel("Agent write paths").inputValue(), "")
  assert(!(await modal.getByLabel("Enable agent tests by default").isChecked()))
  assert.equal(await modal.evaluate((el) => el.scrollWidth - el.clientWidth), 0)
  await modal.getByLabel("Environment name").fill("docs")
  await modal.getByLabel("Read-only POST paths").fill("/bootstrap")
  await modal.getByLabel("External resource origins").fill("https://static.invalid/files")
  await button("Add environment").click()
  await modal.getByRole("alert").waitFor()
  assert(!config().environments.docs)
  await modal.getByLabel("External resource origins").fill("https://static.invalid")
  await button("Add environment").click()
  await modal.waitFor({ state: "hidden" })
  const profile = config().environments.docs
  assert.equal(profile?.url, targetUrl)
  assert.deepEqual(profile.readPaths, ["/bootstrap"])
  assert.deepEqual(profile.resources, ["https://static.invalid"])
  assert.deepEqual(visits, ["GET /scoped"])
  await button("Test with these settings").click()
  assert.equal(await modal.getByLabel("URL or environment").inputValue(), "docs")
  await button("Run smoke test").click()
  await page.waitForURL((u) => u.hash.startsWith("#runs/") && !u.hash.endsWith(first.id))
  await button("Run again").waitFor()
  assert.equal(getRun(history()[0]!.id).verdict, "pass")
  assert.deepEqual(visits, ["GET /scoped", "GET /scoped", "POST /bootstrap?value=temporary"])
  await page.getByLabel("Run options").click()
  await button("Environment permissions").click()
  assert.equal(await modal.getByLabel("External resource origins").inputValue(), "https://static.invalid")
})

test("a blocked startup with only a short message cannot pass readiness or produce misleading secondary audits", async (t) => {
  const { url, visits } = await target(t)
  const check = async (path: string, readPaths?: string[]) =>
    start(
      await plan({
        target: "http://" + url + path,
        goal: smokeGoal,
        widths: [390],
        screenshots: true,
        readPaths,
      }),
    ).done
  const stuck = await check("/boot")
  assert.equal(stuck.verdict, "inconclusive")
  const entry = stuck.rows.find((r) => r.id === "render")
  assert.equal(entry?.status, "inconclusive")
  assert(entry?.evidence)
  assert.match(overview(stuck).fallback, /blocked a startup request/)
  assert(!stuck.rows.some((r) => r.id === "accessibility" || r.id === "keyboard"))
  assert(!JSON.stringify(stuck).includes("private-value"))
  assert.deepEqual(visits, ["GET /boot"])
  const opened = await check("/boot", ["/initialize"])
  assert.equal(opened.rows.find((r) => r.id === "render")?.status, "pass")
  const usable = await check("/scoped")
  assert.equal(usable.rows.find((r) => r.id === "render")?.status, "pass")
  assert.equal(usable.verdict, "inconclusive")
})
