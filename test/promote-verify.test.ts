import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { journeyRequest } from "../src/journey.ts"
import { config, dataDir, getRun, hasCase, init, loadCase, root, runPath, saveConfig, write } from "../src/local.ts"
import { configSchema, type Run } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { promoteAndVerify, replayJob, replayReceipt, verifySaved } from "../src/promote-verify.ts"
import { coverage, summary } from "../src/results.ts"
import { start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { open, prepareJob } from "../src/verify/jobs.ts"
import { finishRecord, latestRecords, startRecord } from "../src/verify/records.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const options = { timeout: 120_000 }
const healthy = { source: "status", op: "equals", path: "/healthy", value: true }
const reports = (name: string) => latestRecords().filter((r) => r.title === "Saved test · " + name)

async function shop(t: TestContext) {
  const calls: string[] = []
  const state = { healthy: true, open: true }
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.url!.startsWith("/api/")) {
      res.setHeader("Content-Type", "application/json")
      return res.end(JSON.stringify({ healthy: state.healthy }))
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end(
      '<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width">' +
        '<main><h1>Shop</h1><button style="min-height:44px" onclick="hours.textContent=\'' +
        (state.open ? "Open today" : "Closed") +
        '\'">Show hours</button><p id="hours"></p></main></html>',
    )
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const url = "http://127.0.0.1:" + (site.address() as { port: number }).port
  const file = join(temp, "local.json")
  writeFileSync(file, '{"healthy":true}')
  // The model does not exist. Any attempt to call it would fail the run.
  saveConfig(
    configSchema.parse({
      models: { executor: { model: "tests/unused" } },
      environments: {
        shop: {
          url,
          widths: [390],
          allowModels: true,
          sources: {
            status: { kind: "http", path: "/api/status", title: "Status", format: "json" },
            notes: { kind: "file", file, title: "Notes", format: "json" },
          },
        },
      },
    }),
  )
  return { calls, state, url }
}
// A complete agent run with only source checks makes no model calls.
async function apiRun(target = "shop", read: object = healthy) {
  const p = await plan({
    target,
    goal: "The service is healthy.",
    usePi: true,
    agentPlan: {
      strategy: "Read the status.",
      steps: ["Read the status endpoint."],
      checkpoints: [{ id: "healthy", title: "Healthy", expected: "The service is healthy.", read }],
    },
  })
  assert.deepEqual(p.widths, [])
  return start(p).done
}
// The result of an agent that clicked once and recorded one check.
async function recordedRun() {
  const p = await plan({
    target: "shop",
    goal: "Visitors can see the opening hours.",
    usePi: true,
    widths: [390],
    agentPlan: {
      strategy: "Open the hours.",
      steps: ["Click Show hours."],
      checkpoints: [{ id: "check-1", title: "Opening hours", expected: "Open today is shown." }],
    },
  })
  const { recording } = journeyRequest({
    site: "shop",
    goal: p.goal,
    widths: [390],
    screenshots: false,
    steps: [
      { do: "click", kind: "button", name: "Show hours" },
      { do: "see", text: "Open today" },
    ],
  })
  const at = new Date().toISOString()
  const run: Run = {
    id: randomUUID(),
    plan: p,
    started: at,
    ended: at,
    verdict: "pass",
    rows: ["check-1", "agent-outcome"].map((id) => ({
      id,
      check: "agent",
      title: "Opening hours",
      status: "pass" as const,
      expected: "Open today is shown.",
      actual: "Open today is shown.",
      source: "browser" as const,
      width: 390,
      time: Date.now(),
    })),
    events: [],
    notes: {},
    coverage: { reached: 0, required: 0, missing: [] },
    recordings: { 390: recording },
  }
  run.coverage = coverage(run)
  write(join(runPath(run.id), "run.json"), run)
  write(join(runPath(run.id), "summary.json"), summary(run))
  return run
}
/** The finished report. It must hold one fresh, model-free run of this test and nothing else. */
async function measured(id: string, name: string) {
  const { verified, progress } = await open(id, true)
  assert(verified, progress.error)
  const { result } = verified
  assert.deepEqual(result.items.map((i) => [i.kind, i.id]), [["environment", "shop"]])
  const rows = result.items[0]!.rows
  assert.equal(rows.length, 1, JSON.stringify(rows))
  const run = getRun(rows[0]!.run!)
  assert.equal(run.saved, name)
  assert.deepEqual(run.plan.models, {})
  assert(!run.trace?.some((s) => s.kind === "model"))
  return { verdict: result.verdict, run }
}
const queued = (v: { status: string; id?: string; reason?: string }) => {
  assert.equal(v.status, "queued", v.reason)
  return v.id!
}

test("a saved API comparison is measured again by its own report and keeps a failure", options, async (t) => {
  const { calls, state } = await shop(t)
  const original = await apiRun()
  assert.equal(original.verdict, "pass")
  // Another saved test on this environment must stay out of the replay.
  await promoteAndVerify(original.id, "earlier").then((r) => measured(queued(r.verification), "earlier"))
  calls.length = 0
  const { saved, verification } = await promoteAndVerify(original.id, "healthy")
  assert(!saved.request.usePi && !saved.request.agentPlan)
  const first = await measured(queued(verification), "healthy")
  assert.equal(first.verdict, "pass")
  assert.notEqual(first.run.id, original.id)
  assert.deepEqual(calls, ["GET /api/status"])
  assert.deepEqual([reports("healthy").length, reports("earlier").length], [1, 1])

  state.healthy = false
  const failing = await apiRun()
  assert.equal(failing.verdict, "fail")
  const regression = await promoteAndVerify(failing.id, "unhealthy")
  assert.equal((await measured(queued(regression.verification), "unhealthy")).verdict, "fail")
  state.healthy = true
  const fixed = await verifySaved(loadCase("unhealthy"))
  assert.equal((await measured(queued(fixed), "unhealthy")).verdict, "pass")
})

test("a request that cannot be verified is refused before anything is saved", options, async (t) => {
  const { calls, url } = await shop(t)
  const recorded = await recordedRun()
  const api = await apiRun()
  const local = await apiRun("shop", { ...healthy, source: "notes" })
  const direct = await apiRun(url + "/api/status", { source: "entry", op: "status", value: 200 })
  assert.deepEqual([local.verdict, direct.verdict], ["pass", "pass"])
  calls.length = 0
  const before = latestRecords().length
  const refused = async (id: string, reason: RegExp, choice = {}) => {
    await assert.rejects(promoteAndVerify(id, "refused", choice), reason)
    assert(!hasCase("refused"))
  }
  await refused(recorded.id, /agent plan needs models.*Nothing was saved/, { agent: true })
  await refused(local.id, /HTTP comparisons.*Nothing was saved/)
  await refused(direct.id, /configured website.*Nothing was saved/)
  await refused(api.id, /no browser width/, { width: 390 })
  const lock = join(dataDir, "active.json")
  write(lock, { id: randomUUID(), pid: process.pid })
  try {
    await refused(api.id, /Another run is in progress.*Nothing was saved/)
  } finally {
    rmSync(lock)
  }
  await assert.rejects(promoteAndVerify(api.id, "refused", {}, AbortSignal.abort()), /closed.*Nothing was saved/)
  assert(!hasCase("refused"))

  const { saved, verification } = await promoteAndVerify(api.id, "taken")
  await measured(queued(verification), "taken")
  await assert.rejects(promoteAndVerify(api.id, "taken"), /already in use/)
  assert.deepEqual([loadCase("taken").updated, reports("taken").length], [saved.updated, 1])

  calls.length = 0
  const cfg = config()
  Object.assign(cfg.environments.shop!.sources!.status!, { path: "/api/other" })
  saveConfig(cfg)
  await refused(api.id, /environment changed/i)
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().length, before + 1)
})

test("a saved test without a replay says so and starts nothing", options, async (t) => {
  const { calls } = await shop(t)
  const api = await apiRun()
  calls.length = 0
  // The page closes at the worst moment, right after the test was written.
  const leaving = {
    get aborted() {
      return hasCase("left")
    },
  } as AbortSignal
  const { saved, verification } = await promoteAndVerify(api.id, "left", {}, leaving)
  assert(hasCase("left"))
  assert(verification.status === "not-started")
  assert.match(verification.reason, /page was closed/)
  const receipt = replayReceipt(saved, verification)
  assert.match(receipt.note, /saved but not verified. No replay started/)
  assert.equal(receipt.next, "qa verify --environment shop --tests left")
  assert(!("view" in receipt))
  assert.match(replayReceipt(saved, { status: "unknown", reason: "x" }).note, /may have started/)

  // Same name and save time, but not the content that was promoted.
  const probe = { ...saved.request.probes![0]!, title: "Something else" }
  const other = await verifySaved({ ...saved, request: { ...saved.request, probes: [probe] } })
  assert(other.status === "not-started")
  assert.match(other.reason, /saved test changed/)

  const cfg = config()
  Object.assign(cfg.environments.shop!.sources!.status!, { path: "/api/other" })
  saveConfig(cfg)
  const stale = await verifySaved(saved)
  assert(stale.status === "not-started")
  assert.match(stale.reason, /setup has changed/)
  assert.deepEqual([calls, reports("left")], [[], []])
})

test("a missing acknowledgement cannot turn a previous pass into this replay's result", options, async (t) => {
  const { calls } = await shop(t)
  const api = await apiRun()
  const { saved, verification } = await promoteAndVerify(api.id, "unconfirmed")
  assert.equal((await measured(queued(verification), "unconfirmed")).verdict, "pass")
  calls.length = 0
  let attempts = 0
  const missing = await verifySaved(saved, undefined, async () => {
    attempts++
    throw new Error("Worker connection closed")
  })
  assert.equal(missing.status, "unknown")
  assert.equal(replayReceipt(saved, missing).next, "qa verify --list")
  assert.deepEqual([attempts, calls, reports("unconfirmed").length], [1, [], 1])
})

test("a lost worker reply finds the replay that was accepted and never starts a second", options, async (t) => {
  const { calls } = await shop(t)
  const api = await apiRun()
  const { saved, verification } = await promoteAndVerify(api.id, "accepted")
  await measured(queued(verification), "accepted")
  calls.length = 0
  const { stamp } = await prepareJob(replayJob(saved))
  const id = randomUUID()
  startRecord({
    id,
    title: "Saved test · accepted",
    stamp,
    started: new Date().toISOString(),
    targets: [{ kind: "environment", id: "shop", title: "shop", phase: "running" }],
  })
  try {
    // The real worker refuses this duplicate, as it would a repeated request.
    assert.deepEqual(await verifySaved(saved), { status: "queued", id })
    assert.deepEqual([calls, reports("accepted").length], [[], 2])
  } finally {
    finishRecord(id, undefined, "Stopped by the test.")
  }
})

test("the web API and CLI keep a plain save and report the replay only on request", options, async (t) => {
  const { calls } = await shop(t)
  const api = await apiRun()
  const recorded = await recordedRun()
  calls.length = 0
  const before = latestRecords().length
  const ui = await serve(0)
  t.after(() => ui.close())
  const token = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const post = async (body: object) => {
    const res = await fetch(ui.url + "/api/promote", {
      method: "POST",
      headers: { "X-QA-Key": token, "content-type": "application/json", origin: ui.url },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  }
  const cli = (args: string[], status = 0) => {
    const child = spawnSync(process.execPath, [join(root, "src/cli.ts"), "promote", ...args, "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
    })
    assert.equal(child.status, status, child.stderr + child.stdout)
    return JSON.parse(child.stdout)
  }
  assert.deepEqual(await post({ id: api.id, name: "web-only" }), { status: 200, body: { name: "web-only" } })
  assert(!("verification" in cli([api.id, "cli-only"])))
  assert.deepEqual([calls, latestRecords().length], [[], before])

  const refused = await post({ id: recorded.id, name: "web-agent", agent: true, verify: true })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /Nothing was saved/)
  assert.equal((await post({ id: api.id, name: "web-agent", verify: "yes" })).status, 400)
  assert.match(cli([recorded.id, "cli-agent", "--agent", "--verify"], 2).error, /Nothing was saved/)
  assert.deepEqual([hasCase("web-agent"), hasCase("cli-agent"), latestRecords().length], [false, false, before])

  const web = await post({ id: api.id, name: "web-both", verify: true })
  assert.equal(web.body.name, "web-both")
  assert.equal((await measured(queued(web.body.verification), "web-both")).verdict, "pass")

  const { name, verification } = cli([api.id, "cli-both", "--verify"])
  const id = queued(verification)
  assert.equal(name, "cli-both")
  assert.match(verification.note, /not a pass/)
  assert.equal(verification.next, "qa verify --result " + id + " --wait --brief")
  assert.equal((await measured(id, "cli-both")).verdict, "pass")
})

test("the dialog opens the live report and never hides or repeats an uncertain save", options, async (t) => {
  const { state } = await shop(t)
  const api = await apiRun()
  const recorded = await recordedRun()
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 825 } })
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  let posts = 0
  page.on("request", (r) => {
    if (r.url().endsWith("/api/promote")) posts++
  })
  const both = page.getByRole("button", { name: "Save and verify" })
  const dialog = async (run: Run, name: string) => {
    // A fresh page forgets the previous save.
    await page.goto("about:blank")
    await page.goto(ui.url + "/#runs/" + run.id)
    await page.getByRole("button", { name: "Save as regression" }).click()
    await page.getByLabel("Test name").fill(name)
  }
  const report = async (name: string) => {
    await both.click()
    await page.waitForURL(/#runs\/report\//)
    await page.getByRole("heading", { name: "Saved test · " + name }).waitFor()
    return measured(page.url().split("/").at(-1)!, name)
  }

  await dialog(recorded, "ui-recording")
  await page.getByLabel("How to repeat").selectOption("agent")
  assert.equal(await both.count(), 0)
  await page.getByLabel("How to repeat").selectOption("390")
  await both.waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  const good = await report("ui-recording")
  assert.equal(good.verdict, "pass", JSON.stringify(good.run.rows))
  assert.notEqual(good.run.id, recorded.id)

  await dialog(api, "ui-api")
  assert.equal((await report("ui-api")).verdict, "pass")

  // The saved success check now measures a real break.
  state.open = false
  await dialog(recorded, "ui-regression")
  assert.equal((await report("ui-regression")).verdict, "fail")

  await dialog(api, "ui-plain")
  await page.getByLabel("Test name").press("Enter")
  await page.getByText("Saved as ui-plain").waitFor()
  assert.deepEqual([hasCase("ui-plain"), reports("ui-plain").length], [true, 0])

  // The server finishes, but its answer never arrives.
  posts = 0
  await page.route("**/api/promote", async (route) => {
    await route.fetch()
    return route.abort()
  })
  await dialog(api, "ui-lost")
  await both.click()
  const lost = page.getByRole("dialog", { name: "Save not confirmed" })
  await lost.getByText(/ui-lost may be saved and its replay may have started/).waitFor()
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("did not answer"))
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  assert.equal(await lost.getByRole("link", { name: "Open Results" }).getAttribute("href"), "#runs")
  assert.equal(posts, 1)
  assert.equal(reports("ui-lost").length, 1)
  await measured(reports("ui-lost")[0]!.id, "ui-lost")
  assert.equal(reports("ui-lost").length, 1)
  await page.unroute("**/api/promote")

  await page.route("**/api/promote", (route) =>
    route.fulfill({
      json: { name: "ui-stopped", verification: { status: "not-started", reason: "Another run is in progress." } },
    }),
  )
  await dialog(api, "ui-stopped")
  await both.click()
  const stopped = page.getByRole("dialog", { name: "Saved, not verified" })
  await stopped.getByText(/ui-stopped is saved but not verified. No replay started. Another run/).waitFor()
  assert.equal(
    await stopped.getByRole("link", { name: "Open saved tests" }).getAttribute("href"),
    "#runs/deployment/shop",
  )
  await stopped.getByRole("button", { name: "Close" }).click()
  await page.getByText("Saved as ui-stopped · Not verified").waitFor()
  assert.deepEqual(errors, [])
})
