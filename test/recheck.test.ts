import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { launch } from "../src/browser.ts"
import { init, saveConfig, getRun } from "../src/local.ts"
import { configSchema, type Row, type Run } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { saveData } from "../src/setup.ts"
import { serve } from "../src/server.ts"
import { compare } from "../src/metrics.ts"
import { changeSummary } from "../src/insights.ts"
import { overview, separateBlockers } from "../src/overview.ts"
import { report } from "../src/report.ts"
import { handoff, markdown } from "../src/handoff.ts"

init()

test("replay summaries group the same failure without claiming it happened at another width", async () => {
  const criteria = ["East", "West"].map((title) => ({
    id: title.toLowerCase(),
    title,
    expected: "A result is available.",
  }))
  const p = await plan({
    target: "sample",
    goal: "Check both results",
    widths: [320, 1280],
    recording: {
      checkpoints: criteria,
      actions: criteria.map((c) => ({
        id: c.id,
        op: "checkpoint" as const,
        state: "visible" as const,
        role: "button" as const,
        name: c.title,
      })),
    },
  })
  const now = new Date().toISOString()
  const run: Run = {
    plan: p,
    id: "example",
    started: now,
    ended: now,
    verdict: "fail",
    notes: {},
    events: [],
    coverage: { required: 4, reached: 4, missing: [] },
    rows: [320, 1280].flatMap((width) =>
      criteria.map((c) => ({
        ...c,
        width,
        check: "recording",
        actual: "The list was empty.",
        status: "fail" as const,
        time: 1,
      })),
    ),
  }
  assert.equal(overview(run).fallback, "East and West failed at 320 and 1280 px. The list was empty.")
  run.rows[3]!.status = "pass"
  assert.equal(
    overview(run).fallback,
    "East failed at 320 and 1280 px. The list was empty. West failed at 320 px. The list was empty.",
  )
  run.rows[2]!.actual = "The list was unavailable."
  assert.equal(
    overview(run).fallback,
    "East and West failed at 320 px. The list was empty. East failed at 1280 px. The list was unavailable.",
  )
  run.notes.reporter = "A short, reviewed summary."
  assert.equal(overview(run).lead, run.notes.reporter)
  assert.equal(overview(run).fallback, "")
})

test("a later service error stays separate from a measured failure in the summary", async () => {
  const p = await plan({
    target: "sample",
    goal: "Review the editor",
    widths: [320, 1280],
    checks: ["layout"],
  })
  const failed: Row = {
    check: "layout",
    id: "layout",
    width: 320,
    title: "Editor layout",
    status: "fail",
    expected: "Keep both controls visible.",
    actual: "The toolbar covered Save.",
    time: 1,
  }
  const blocked: Row = {
    ...failed,
    id: "preview",
    title: "Preview",
    status: "inconclusive",
    blockedBy: "dependency",
    expected: "The preview loads.",
    actual: "The preview returned HTTP 500.",
    time: 2,
  }
  const at = new Date().toISOString()
  const run: Run = {
    id: "example",
    started: at,
    ended: at,
    plan: p,
    verdict: "fail",
    events: [],
    notes: {},
    coverage: { required: 4, reached: 2, missing: ["layout/preview @ 320px", "layout/preview @ 1280px"] },
    rows: [
      failed,
      blocked,
      { ...failed, width: 1280, actual: "The toolbar covered Cancel." },
      { ...blocked, width: 1280 },
    ],
  }
  assert.equal(
    overview(run).fallback,
    "320 px · The toolbar covered Save. The same check also failed at 1280 px.",
  )
  assert.deepEqual(
    separateBlockers(run).map((b) => b.detail),
    ["320 and 1280 px · The preview returned HTTP 500."],
  )
  const html = report(run)
  assert(html.indexOf("toolbar covered Save") < html.indexOf("Also blocked"))
  assert(html.includes("Also blocked"))
  run.rows[2]!.actual = failed.actual
  assert.equal(overview(run).fallback, "320 and 1280 px · The toolbar covered Save.")
  run.notes.reporter = "The toolbar covers an action."
  assert.equal(overview(run).lead, run.notes.reporter)
  assert.equal(overview(run).fallback, "")
  assert.equal(separateBlockers({ ...run, verdict: "inconclusive" }).length, 0)
})

test("rechecks require matching evidence, the same test data, and the same expectation at each width", async () => {
  const p = await plan({
    target: "sample",
    goal: "Check the layout",
    checks: ["layout"],
    widths: [320, 1280],
  })
  const observation: Row = {
    check: "layout",
    id: "layout",
    title: "Layout",
    width: 320,
    status: "fail",
    expected: "Fit the viewport",
    actual: "Too wide",
    time: 5,
  }
  const prior: Run = {
    id: "old",
    plan: p,
    started: new Date().toISOString(),
    ended: new Date().toISOString(),
    verdict: "fail",
    notes: {},
    events: [],
    coverage: { required: 2, reached: 2, missing: [] },
    rows: [observation, { ...observation, width: 1280, status: "pass" }],
  }
  const passed: Row = { ...observation, status: "pass", actual: "Fits" }
  const repeat: Run = { ...prior, id: "again", rows: [passed, { ...observation, width: 1280 }] }
  const result = compare(prior, repeat).recheck!
  assert.equal(result.matched, 2)
  assert.deepEqual(
    result.items.map((item) => [item.width, item.change]),
    [
      [1280, "newFailure"],
      [320, "nowPassing"],
    ],
  )
  const outcomes = (r: Run) => compare(prior, r).recheck?.items.map((i) => i.change)
  const stopped: Run = {
    ...repeat,
    verdict: "inconclusive",
    rows: [passed, { ...passed, width: 1280 }],
    plan: { ...p, models: { reviewer: { model: "test/local", thinking: "low" } } },
    activity: [{ role: "reviewer", tool: "role", description: "Checking evidence", at: Date.now() }],
    events: [{ kind: "warning", text: "Run interrupted. The result is incomplete.", at: Date.now() }],
  }
  assert.deepEqual(outcomes(stopped), ["unverified"])
  const comparison = compare(prior, stopped)
  assert.equal(comparison.tokenDelta, undefined)
  assert.equal(comparison.after.interruption?.pending, "reviewer")
  assert.deepEqual(comparison.after.issues, ["interrupted"])
  assert.match(overview(stopped).fallback, /during review. All 2 recorded checks passed/)
  assert.match(report(stopped), /Model usage may be incomplete/)
  assert.match(overview({ ...stopped, stopReason: "timeout" }).fallback, /ran out of time during review/)
  assert.match(
    overview({ ...stopped, plan: { ...stopped.plan, effect: "commit" } }).fallback,
    /whether the submission went through/,
  )
  assert.deepEqual(outcomes({ ...repeat, rows: prior.rows }), ["stillFailing"])
  for (const rows of [
    [],
    [{ ...passed, expected: "A different expectation" }],
    [{ ...observation, status: "review" as const }],
    [{ ...observation, status: "inconclusive" as const }],
    [{ ...passed, width: 1280 }],
  ]) {
    assert.deepEqual(outcomes({ ...repeat, rows }), ["unverified"])
  }
  assert.deepEqual(outcomes({ ...repeat, rows: [passed], verdict: "cancelled" }), ["unverified"])
  assert.deepEqual(outcomes({ ...repeat, rows: [passed], dataUsed: ["different"] }), ["unverified"])
  assert.deepEqual(outcomes({ ...repeat, rows: [passed], dataRevision: "different" }), ["unverified"])
  assert.deepEqual(outcomes({ ...repeat, dataRevision: "different" }), ["unverified", "firstFailure"])
  assert.deepEqual(
    outcomes({ ...repeat, rows: [{ ...observation }, { ...passed, width: 1280, status: "review" }] }),
    ["stillFailing", "outcomeChanged"],
  )
  assert.deepEqual(outcomes({ ...repeat, rows: [{ ...observation, width: 640 }] }), [
    "unverified",
    "firstFailure",
  ])
  assert.equal(outcomes({ ...repeat, plan: { ...p, goal: "Other requirement" } }), undefined)
  const wording: Row = {
    ...observation,
    status: "review",
    wordingReview: { conclusion: "contradicts", explanation: "English label" },
  }
  const review = compare(
    { ...prior, rows: [wording] },
    {
      ...repeat,
      rows: [{ ...wording, wordingReview: { conclusion: "supports", explanation: "French label" } }],
    },
  )
  assert.equal(review.recheck?.items[0]?.change, "reviewChanged")
})

test("Run again links the before and after evidence and uses optional values only by reference", async (t) => {
  let fixed = false
  const site = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
    res.end(
      `<!doctype html><html lang="en"><title>Filter</title><main><h1>Filter</h1><label>Keyword <input id="query"></label><p id="result">State ${fixed ? "Ready" : "Pending"}</p></main></html>`,
    )
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const address = site.address()
  assert(address && typeof address !== "string")
  saveConfig(
    configSchema.parse({
      environments: { site: { url: "http://127.0.0.1:" + address.port, widths: [390] } },
    }),
  )
  const target = "site"
  saveData({ target, info: { title: "Search phrase", note: "Use when filtering." }, value: "ValueCanary" })
  saveData({ target, info: { title: "Unrelated tab" }, value: "Ready" })
  saveData({ target, info: { title: "Private option", access: "restricted" }, value: "RestrictedCanary" })
  const req = {
    target,
    goal: "Filtering preserves the keyword and shows Ready.",
    usePi: false,
    recording: {
      actions: [
        { op: "fill", selector: "#query", from: "search-phrase" },
        { op: "checkpoint", selector: "#query", state: "value", from: "search-phrase", id: "value" },
        { op: "checkpoint", selector: "main > p#result", state: "contains", text: "Ready", id: "status" },
      ],
      checkpoints: [
        { id: "value", title: "Search term", expected: "The value stays in place." },
        { id: "status", title: "Filter state", expected: "Ready" },
      ],
    },
  }
  const p = await plan(req)
  assert.deepEqual(p.availableData, ["search-phrase", "unrelated-tab"])
  assert.equal(p.fixture, undefined)
  await assert.rejects(plan({ ...req, environmentData: false }), /recording needs/)
  await assert.rejects(plan({ ...req, availableData: ["private-option"] }), /recording needs/)
  assert.deepEqual(
    (await plan({ ...req, availableData: ["private-option", "search-phrase"] })).availableData,
    ["search-phrase"],
  )
  assert.equal(
    (await plan({ ...req, fixture: "search-phrase", environmentData: false })).availableData,
    undefined,
  )
  assert.equal((await plan({ target, goal: "Check the page", checks: ["render"] })).availableData, undefined)
  const first = await start(p).done
  assert.equal(first.verdict, "fail")
  assert.deepEqual(first.dataUsed, ["search-phrase"])
  assert.match(first.rows.find((o) => o.id === "status")!.actual, /State Pending/)
  assert.doesNotMatch(JSON.stringify(first), /RestrictedCanary|ValueCanary/)
  // New information should not interfere with a recheck of the same original plan.
  saveData({ target, info: { title: "Extra note", note: "An unrelated detail." } })
  assert.deepEqual(replay(first.id).availableData, p.availableData)
  const saved = await plan(frozen(p))
  assert.deepEqual(saved.availableData, p.availableData)
  assert.equal(saved.revision, p.revision)
  assert.deepEqual((await plan(req)).availableData, [...p.availableData!, "extra-note"])
  fixed = true
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  page.setDefaultTimeout(7500)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#runs/" + first.id)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await button("Run again").click()
  await button("Run test").click()
  await page.waitForURL((u) => u.hash.startsWith("#runs/") && !u.hash.includes(first.id))
  const after = page.url().split("#runs/")[1]!
  const comparison = page.locator(".comparison")
  await comparison.locator("summary").filter({ hasText: "1 now passing" }).click()
  const next = getRun(after)
  assert.equal(next.verdict, "pass")
  assert.equal(next.previous, first.id)
  assert.deepEqual(next.dataUsed, ["search-phrase"])
  assert.equal(next.dataRevision, first.dataRevision)
  assert.doesNotMatch(JSON.stringify(next), /ValueCanary|RestrictedCanary/)
  assert.deepEqual(
    changeSummary(next)?.recheck?.items.map((i) => i.change),
    ["nowPassing"],
  )
  const brief = handoff(next)
  assert.equal(brief.recheck?.against, first.id)
  assert.equal(brief.recheck?.items[0]?.afterRef, "recording/status@390")
  assert.deepEqual(brief.run.dataUsed, ["search-phrase"])
  assert.match(markdown(brief), /Now passing/)
  const diff = await comparison.innerText()
  assert.match(diff, /State Ready/)
  assert.doesNotMatch(diff, /#result|\[fixture|main > p|ValueCanary/)
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 820 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
  }
  await comparison.getByRole("link", { name: /Before · Failed/ }).click()
  await page.waitForURL((u) => u.hash.includes(first.id + "/recording%2Fstatus%40390"))
  const checked = page.locator(".finding-title:focus")
  await checked.waitFor()
  assert.equal(await checked.getAttribute("aria-expanded"), "true")
  await page.goBack()
  await comparison.locator("summary").click()
  await comparison.getByRole("link", { name: /Now · Passed/ }).click()
  await page.waitForURL((u) => u.hash.includes(after + "/recording%2Fstatus%40390"))
  await checked.waitFor()
  assert.equal(await checked.getAttribute("aria-expanded"), "true")
  assert.deepEqual(errors, [])
})
