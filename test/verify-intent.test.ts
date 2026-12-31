import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { dataDir, getRun, hasCase, init, loadCase, runPath, saveCase, saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { history } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { latestRecords, record } from "../src/verify/records.ts"
import { followup, type Followup } from "../src/verify-intent.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const options = { timeout: 180_000 }
const goal = "Visitors can see the opening hours."
const bin = join(temp, "bin")
const script = join(temp, "moves.json")
const wire = join(temp, "model-calls")
mkdirSync(bin)
process.env.PATH = bin + ":" + process.env.PATH
// A stand-in Pi that drives the real role tools and logs when each role ran.
writeFileSync(
  join(bin, "pi"),
  `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv
if (args.includes("--version")) process.exit(0)
const role = args[args.indexOf("--model") + 1].split("/")[1]
const log = (text) => fs.appendFileSync(${JSON.stringify(wire)}, text + "\\n")
fs.readFileSync(0, "utf8")
log(role)
const moves = JSON.parse(fs.readFileSync(${JSON.stringify(script)}, "utf8"))[role]
let n = 0
const next = () => {
  const [name, params] = moves[n]
  process.send({ id: String(n++), name, params })
}
process.on("message", (m) => {
  if (m.error) process.exit(4)
  if (!m.terminate) return next()
  log(role + " done")
  process.exit(0)
})
next()
`,
  { mode: 0o700 },
)
const wired = () => (existsSync(wire) ? readFileSync(wire, "utf8").trim().split("\n") : [])
const called = () => wired().filter((line) => !line.endsWith(" done"))

const planned = (gaps: string[] = []) => [
  [
    "qa_finish",
    {
      strategy: "Open the hours.",
      steps: ["Click Show hours."],
      checkpoints: [{ id: "hours", title: "Opening hours", expected: "Open today is shown.", requirement: goal }],
      gaps,
    },
  ],
]
const executor = [
  ["qa_click", { role: "button", name: "Show hours" }],
  ["qa_checkpoint", { id: "hours", selector: "#hours", state: "contains", text: "Open today" }],
  ["qa_finish", { summary: "Read the opening hours.", gaps: [] }],
]
const blocked = [["qa_finish", { summary: "Stopped early.", gaps: ["The hours were not measured."] }]]

async function shop(t: TestContext, moves: { planner?: unknown; executor?: unknown } = {}) {
  rmSync(wire, { force: true })
  writeFileSync(script, JSON.stringify({ planner: planned(), executor, ...moves }))
  const hits: string[] = []
  const state = { shown: { agent: "Open today", replay: "Open today" }, gate: undefined as Promise<void> | undefined }
  let arrived = () => {}
  const held = new Promise<void>((resolve) => (arrived = resolve))
  const site = createServer(async (req, res) => {
    hits.push(req.method + " " + req.url)
    const log = wired()
    const phase = log.includes("executor done") ? "replay" : "agent"
    // Hold the agent run itself, after the survey and the plan.
    if (state.gate && phase === "agent" && log.includes("planner done")) {
      arrived()
      await state.gate
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    res.end(
      '<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width">' +
        '<main><h1>Shop</h1><button style="min-height:44px" onclick="hours.textContent=\'' +
        state.shown[phase] +
        '\'">Show hours</button><p id="hours"></p></main></html>',
    )
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const url = "http://127.0.0.1:" + (site.address() as { port: number }).port
  saveConfig(
    configSchema.parse({
      models: { planner: { model: "fixture/planner" }, executor: { model: "fixture/executor" } },
      environments: { shop: { url, widths: [390, 1280], allowModels: true, allowScripts: false } },
    }),
  )
  return { hits, state, url, held }
}
/** Holds the agent run on its first page until it is released. */
function pause(state: { gate?: Promise<void> }) {
  let release = () => {}
  state.gate = new Promise((resolve) => (release = resolve))
  return () => release()
}

async function workbench(t: TestContext) {
  const ui = await serve(0)
  let closed: Promise<void> | undefined
  const close = () => (closed ??= ui.close())
  t.after(close)
  const token = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)?.[1]
  assert(token)
  const call = async (path: string, data?: object) => {
    const res = await fetch(ui.url + "/api/" + path, {
      method: data ? "POST" : "GET",
      headers: { "X-QA-Key": token, "content-type": "application/json", origin: ui.url },
      body: data && JSON.stringify(data),
    })
    return { status: res.status, body: await res.json() }
  }
  const ok = async (path: string, data?: object) => {
    const { status, body } = await call(path, data)
    assert(status < 300, path + " " + JSON.stringify(body))
    return body
  }
  return {
    url: ui.url,
    close,
    call,
    ok,
    /** Launch and wait until planning ends, in a run or in a review. */
    async launch(verifyAs: string) {
      const { id } = await ok("launch", { input: request, verifyAs })
      for (;;) {
        const job = await ok("preparations/" + id)
        if (job.ended) return job
        await delay(100)
      }
    },
    async settled(run: string): Promise<Followup> {
      for (;;) {
        const item: Followup | null = await ok("runs/" + run + "/verify-as")
        assert(item, "This run has no request to save and verify.")
        if (item.outcome) return item
        await delay(150)
      }
    },
  }
}
const request = { target: "shop", goal, usePi: true, widths: [390] }

async function chrome(t: TestContext) {
  const browser = await launch()
  t.after(() => browser.close())
  const errors: string[] = []
  const open = async (url: string) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 825 } })
    page.setDefaultTimeout(20_000)
    page.on("pageerror", (e) => errors.push(e.message))
    await page.goto(url)
    return page
  }
  return { open, errors }
}
async function compose(page: Page, name: string) {
  await page.getByRole("button", { name: "Test a requirement", exact: true }).click()
  await page.getByLabel("URL or environment").fill("shop")
  await page.getByLabel("What should we test?").fill(goal)
  const choice = page.getByRole("checkbox", { name: "Save and verify after this run" })
  assert.equal(await choice.isChecked(), false)
  await choice.check()
  assert.equal(await page.getByLabel("New test name").inputValue(), "visitors-can-see-the-opening-hours")
  await page.getByLabel("New test name").fill(name)
  await page.getByText(/runs twice at one width.*writes this website allows can happen both times/).waitFor()
  return choice
}

test("one opt-in saves and replays a run once although its page was closed", options, async (t) => {
  const { state, held } = await shop(t)
  const release = pause(state)
  t.after(release)
  const { url, settled } = await workbench(t)
  const { open, errors } = await chrome(t)
  const page = await open(url + "/#saved")
  await compose(page, "hours")
  assert.equal(await page.getByLabel("Browser width").inputValue(), "390")
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await page.getByRole("button", { name: "Plan and run" }).click()
  await held
  await page.waitForURL(/#runs\/[0-9a-f-]{36}$/)
  const id = page.url().split("/").at(-1)!
  await page.getByText(/When this run ends, Workbench saves it as hours and replays it once/).waitFor()
  assert.deepEqual([hasCase("hours"), latestRecords().length], [false, 0])
  await page.close()
  release()

  const item = await settled(id)
  assert.deepEqual([item.outcome, item.saved, item.replay.verdict], ["pass", true, "pass"])
  assert.deepEqual(called(), ["planner", "executor"])
  const [original, replay] = [getRun(id), getRun(item.replay.run!)]
  assert.deepEqual([original.plan.widths, replay.plan.widths], [[390], [390]])
  assert.deepEqual([replay.saved, replay.plan.models], ["hours", {}])
  assert.equal(loadCase("hours").request.usePi, false)

  // Reading the result, however often, never starts anything.
  const back = await open(url + "/#runs/" + id)
  await back.getByText(/This run · Passed. Replay of hours · Passed. Both passed/).waitFor()
  await back.reload()
  await back.getByText(/Both passed/).waitFor()
  assert.equal(await back.getByRole("button", { name: "Save as regression" }).count(), 0)
  await back.evaluate(axe.source)
  await accessible(back)
  await fits(back)
  await back.getByRole("link", { name: "Open replay report" }).click()
  await back.getByRole("heading", { name: "Saved test · hours" }).waitFor()
  await back.getByRole("link", { name: "Original agent run" }).click()
  await back.waitForURL(url + "/#runs/" + id)
  assert.deepEqual(latestRecords().map((r) => r.id), [item.replay.id])
  assert.equal(called().length, 2)
  assert.deepEqual(errors, [])
})

test("a preview keeps the choice until it is cleared", options, async (t) => {
  await shop(t)
  const { url, settled, ok } = await workbench(t)
  const { open, errors } = await chrome(t)
  const page = await open(url + "/#saved")
  const choice = await compose(page, "previewed")
  const before = latestRecords().length
  await page.getByLabel("Browser width").selectOption("1280")
  await page.getByRole("button", { name: "Preview plan" }).click()
  const kept = page.getByRole("checkbox", { name: "Save as previewed and verify" })
  await kept.waitFor()
  assert(await kept.isChecked())
  const button = (name: string) => page.getByRole("dialog").getByRole("button", { name, exact: true })
  const save = button("Save as test")
  assert.equal(await save.count(), 0)
  await kept.uncheck()
  await save.waitFor()
  await page.getByText("This plan runs once. Nothing is saved as a test.").waitFor()
  await button("Edit").click()
  assert.equal(await choice.isChecked(), false)
  await page.getByText("390 / 1280 px").waitFor()

  await choice.check()
  assert.equal(await page.getByLabel("Browser width").inputValue(), "1280")
  await page.getByRole("button", { name: "Preview plan" }).click()
  assert(await kept.isChecked())
  await button("Run test").click()
  await page.waitForURL(/#runs\/[0-9a-f-]{36}$/)
  const id = page.url().split("/").at(-1)!
  assert.equal((await settled(id)).outcome, "pass")
  assert.deepEqual(loadCase("previewed").request.widths, [1280])
  assert.equal(latestRecords().length, before + 1)

  // Clearing it runs the same plan once.
  const { token } = await ok("plan", { input: request, verifyAs: "cleared" })
  assert.equal((await ok("previews/" + token)).verifyAs, "cleared")
  const { id: single } = await ok("start", { token, verifyAs: false })
  assert.equal(await ok("runs/" + single + "/verify-as"), null)
  while (!getRun(single).ended) await delay(150)
  assert.deepEqual([hasCase("cleared"), latestRecords().length], [false, before + 1])
  assert.deepEqual(errors, [])
})

test("a plan with a gap waits and starts only without the promise to save it", options, async (t) => {
  await shop(t, { planner: planned(["The closing time is unknown."]) })
  const { url, launch, call, ok } = await workbench(t)
  const job = await launch("gapped")
  assert.deepEqual([job.stage, job.run, job.preview.verifyAs], ["review", undefined, "gapped"])
  const { token } = job.preview
  const { open } = await chrome(t)
  const page = await open(url + "/#planning/" + job.id)
  await page.getByRole("button", { name: "Review plan" }).click()
  await page.getByText(/open requirements cannot be saved/).waitFor()
  const run = page.getByRole("button", { name: "Run test" })
  assert(await run.isDisabled())
  await page.getByRole("checkbox", { name: "Save as gapped and verify" }).uncheck()
  assert(await run.isEnabled())

  const runs = history().length
  const refused = await call("start", { token })
  assert.equal(refused.status, 400)
  assert.match(refused.body.error, /cannot be saved and verified/)
  assert.equal((await call("start", { token, verifyAs: "other" })).status, 400)
  assert.deepEqual([history().length, called()], [runs, ["planner"]])
  await ok("discard", { token })
  assert(!hasCase("gapped"))
})

test("a healthy replay never hides a failed run and an incomplete run saves nothing", options, async (t) => {
  const { state } = await shop(t)
  state.shown.agent = "Closed"
  const { url, launch, settled } = await workbench(t)
  const { open } = await chrome(t)
  const { run: failed } = await launch("was-broken")
  const item = await settled(failed)
  assert.deepEqual([item.outcome, item.saved, item.replay.verdict], ["fail", true, "pass"])
  assert.equal(getRun(failed).verdict, "fail")
  const page = await open(url + "/#runs/" + failed)
  await page.getByText(/This run · Failed. Replay of was-broken · Passed. Together · Failed/).waitFor()
  await page.goto(url + "/#runs/report/" + item.replay.id)
  await page.getByText("This replay does not change that result").waitFor()
  await page.locator(".verify-earlier .badge.fail").waitFor()

  await shop(t, { executor: blocked })
  const before = latestRecords().length
  const { run: partial } = await launch("partial")
  const nothing = await settled(partial)
  assert.deepEqual([nothing.outcome, nothing.saved, nothing.replay.status], ["inconclusive", false, "not-started"])
  assert(nothing.replay.reason)
  assert.deepEqual([hasCase("partial"), latestRecords().length], [false, before])
  await page.goto(url + "/#runs/" + partial)
  await page.getByText(/Nothing was saved as partial and no replay started/).waitFor()
  assert.equal(await page.getByRole("link", { name: "Open replay report" }).count(), 0)
})

test("what cannot be verified is refused before a model, the site or any saved work", options, async (t) => {
  const { hits, url } = await shop(t)
  saveCase("taken", { target: "shop", goal: "Page smoke test", checks: ["smoke"] }, "old")
  const { call } = await workbench(t)
  const before = [history().length, latestRecords().length]
  const refused = async (path: string, data: object, reason: RegExp) => {
    const { status, body } = await call(path, { input: request, verifyAs: "refused", ...data })
    assert.equal(status, 400, JSON.stringify(data))
    assert.match(body.error, reason)
  }
  for (const [data, reason] of [
    [{ verifyAs: "taken" }, /already exists/],
    [{ verifyAs: "Not A Name" }, /short lowercase name/],
    [{ values: { draft: "x" } }, /one-run data/],
    [{ input: { ...request, widths: undefined } }, /one browser width/],
    [{ input: { ...request, widths: [390, 1280] } }, /one browser width/],
    [{ input: { ...request, target: url } }, /saved website/],
    [{ input: { ...request, target: "workshop" } }, /saved website/],
    [{ input: { ...request, target: "missing" } }, /saved website/],
    [{ input: { ...request, allowSimulation: true } }, /simulated setup/],
    [{ input: { ...request, widths: undefined, responseOnly: true } }, /new requirement/],
  ] as const) {
    await refused("launch", data, reason)
    await refused("plan", data, reason)
  }
  await refused("plan", { allowCommit: true }, /cannot include a submission/)
  await refused("plan", { input: { ...request, usePi: false } }, /new requirement/)
  await refused("plan", { input: undefined, saved: "taken" }, /new request/)
  const lock = join(dataDir, "active.json")
  write(lock, { id: randomUUID(), pid: process.pid })
  try {
    await refused("launch", {}, /Another test is in progress/)
  } finally {
    rmSync(lock)
  }
  assert.deepEqual([hits, wired(), hasCase("refused")], [[], [], false])
  assert.deepEqual([history().length, latestRecords().length], before)
})

test("cancelling the run or closing Workbench saves nothing and a restart resumes nothing", options, async (t) => {
  const before = latestRecords().length
  let last = ""
  for (const by of ["cancel", "close"] as const) {
    const { state, held } = await shop(t)
    t.after(pause(state))
    const { launch, ok, close } = await workbench(t)
    const { run } = await launch("stopped-" + by)
    await held
    if (by === "cancel") {
      await ok("cancel", { id: run })
      while (!(await followup(getRun(run)))?.outcome) await delay(100)
    }
    await close()
    const item = await followup(getRun(run))
    assert.deepEqual([getRun(run).verdict, item?.outcome], ["cancelled", "cancelled"])
    assert.deepEqual([item?.saved, item?.replay.status], [false, "not-started"])
    assert.deepEqual([hasCase("stopped-" + by), latestRecords().length], [false, before])
    last = run
  }

  // A process that died is reported as it was left. Nobody picks up its work.
  const owner = "999999999/0"
  const { url, ok } = await workbench(t)
  const { open } = await chrome(t)
  for (const [phase, saved, status] of [
    ["waiting", false, "not-started"],
    ["saving", undefined, "unknown"],
  ] as const) {
    write(join(runPath(last), "verify-as.json"), { name: "crashed", owner, phase })
    const item: Followup = await ok("runs/" + last + "/verify-as")
    assert.deepEqual([item.saved, item.replay.status, item.outcome], [saved, status, "cancelled"])
  }
  const page = await open(url + "/#runs/" + last)
  await page.getByText(/crashed may be saved and its replay may have started/).waitFor()
  assert.deepEqual([hasCase("crashed"), latestRecords().length], [false, before])
})

test("closing Workbench leaves an accepted replay to finish its own report", options, async (t) => {
  await shop(t)
  const { launch, ok, close } = await workbench(t)
  const { run } = await launch("detached")
  let item: Followup
  do {
    await delay(50)
    item = await ok("runs/" + run + "/verify-as")
    assert(item.replay.id || !item.outcome, JSON.stringify(item))
  } while (!item.replay.id)
  const report = item.replay.id
  await close()
  while (!record(report).progress.ended) await delay(150)
  const settled = await followup(getRun(run))
  assert.deepEqual([settled?.outcome, settled?.replay.id], ["pass", report])
  assert.equal(latestRecords().filter((r) => r.title === "Saved test · detached").length, 1)
})
