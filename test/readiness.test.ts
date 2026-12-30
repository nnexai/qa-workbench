import "./support.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { previewDeployment } from "../src/batch.ts"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { authDir, cases, config, init, loadCase, removeCase, saveConfig, write, dataDir } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { applyReplacement, diagnose, overview, testReplacement } from "../src/readiness.ts"
import { start } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { finishRecord, startRecord } from "../src/verify/records.ts"
import { accessible, fits } from "./web-checks.ts"
import { shop } from "./readiness-fixture.ts"

init()
const old = '[data-testid="product-list"]'
const grid = '[data-testid="product-grid"]'
const visible = (value: string) => [{ title: value + " is visible", role: "heading", name: value }]

async function save(name: string, request: object) {
  const p = await plan({ target: "store", usePi: false, environmentData: false, ...request })
  storeTest([name, frozen(p), p.revision])
  return loadCase(name)
}
async function setup(t: TestContext, options: object = {}) {
  // Every fixture has a fresh origin, so the last shop's cases would all
  // be stale here and inflate the scope of its successor.
  for (const test of cases()) removeCase(test.name)
  const site = await shop(t)
  saveConfig(configSchema.parse({
    environments: {
      store: { url: site.url, ready: old, widths: [390, 1280], masks: [".private-area"], accounts: { member: "member.json" },
        accountReady: "#member", ...options },
      other: { url: site.url, ready: "#other" },
    },
  }))
  writeFileSync(join(authDir, "member.json"), '{"cookies":[],"origins":[]}')
  return site
}

test("a stale selector is compared at every width, replaced once and leaves test definitions intact", { timeout: 90000 }, async (t) => {
  const site = await setup(t)
  const lamps = await save("lamps", { goal: "Show the lamps heading", assertions: visible("Lamps") })
  const api = await save("service", {
    goal: "Return a status", responseOnly: true,
    probes: [{ id: "status", title: "HTTP status", read: { source: "entry", op: "status", value: 200 } }],
  })
  const member = await save("member-lamps", { goal: "Show the lamps heading to a member", assertions: visible("Lamps"), account: "member" })
  const tablet = await save("tablet-lamps", { goal: "Show lamps on a tablet", assertions: visible("Lamps"), widths: [700] })
  storeTest(["outdated", { target: "store", goal: "Old", checks: ["layout"] }, "unknown"])
  const outdated = loadCase("outdated")
  assert.deepEqual(site.calls, [])
  assert.deepEqual(await overview("store"), {
    name: "store", host: new URL(site.url).host, selector: old, widths: [390, 1280], browserTests: 4, apiTests: 1,
  })
  assert.deepEqual(site.calls, [])

  const found = await diagnose({ name: "store" })
  assert.equal(found.outcome, "repair")
  assert.deepEqual(found.widths.map((w) => [w.width, w.state]), [[390, "missing"], [700, "missing"], [1280, "missing"]])
  assert(site.calls.every((c) => c === "GET /" || c === "GET /data" || c === "GET /favicon.ico"), site.calls.join())
  const names = found.suggestions.map((s) => s.selector)
  assert.equal(names[0], grid, names.join())
  assert.deepEqual(found.suggestions[0]!.views.map((v) => v.width), [390, 700, 1280])
  // Desktop-only, transient, repeated, generated, private and record-specific names stay out.
  assert.doesNotMatch(JSON.stringify(found), /filter-panel|mobile-cart|loader|stock|product-item|product-card|48213|1x2y3z|token|member|hidden|root|jane|canary|site-/i)
  assert(found.partial > 0)

  const proof = await testReplacement({ id: found.id, selector: grid })
  assert.deepEqual(proof.warnings, [])
  const impact = Object.fromEntries(proof.tests.map((x) => [x.name, x]))
  assert.deepEqual([impact.lamps!.keep, impact.lamps!.covered], [true, true])
  assert.match(impact.service!.note, /API test/)
  assert.deepEqual([impact["member-lamps"]!.keep, impact["member-lamps"]!.covered], [true, false])
  assert.equal(impact["tablet-lamps"]!.covered, true)
  assert.equal(impact.outdated!.keep, false)
  await assert.rejects(applyReplacement({ id: proof.id, tests: ["outdated"] }), /listed in this review/)
  const other = config().environments.other
  const result = await applyReplacement({ id: proof.id, tests: ["lamps", "service", "tablet-lamps"] })
  assert.deepEqual(result.updated, ["lamps", "service", "tablet-lamps"])
  assert.equal(result.ready, 3)
  assert.deepEqual(result.review.map((r) => r.name).sort(), ["member-lamps", "outdated"])
  assert.equal(config().environments.store!.ready, grid)
  assert.deepEqual(config().environments.other, other)
  for (const before of [lamps, api, tablet]) {
    const after = loadCase(before.name)
    assert.deepEqual(after.request, before.request)
    assert.notEqual(after.revision, before.revision)
  }
  assert.deepEqual(loadCase("member-lamps"), member)
  assert.deepEqual(loadCase("outdated"), outdated)
  await assert.rejects(applyReplacement({ id: proof.id, tests: [] }), /expired/)
  // The updated definition runs for real, with its original expectation.
  const run = await start(await plan(loadCase("lamps").request), { saved: "lamps", collections: [] }).done
  assert.equal(run.verdict, "pass", JSON.stringify(run.rows))
  assert.equal((await diagnose({ name: "store" })).outcome, "healthy")
})

test("weak, hidden, transient, private and ambiguous replacements are refused after a live test", { timeout: 90000 }, async (t) => {
  await setup(t)
  const found = await diagnose({ name: "store" })
  const reject = (selector: string, reason: RegExp) =>
    assert.rejects(testReplacement({ id: found.id, selector }), reason, selector)
  for (const generic of ["body", "main", "*"]) await reject(generic, /ID, class or attribute/)
  await reject(old, /already the current/)
  await reject("[data-testid=", /valid CSS/)
  await reject("text=Lamps >> .x", /valid CSS|missing/)
  await reject("html:not(.x)", /whole page/)
  await reject("#root", /empty container/)
  await reject('[data-testid="filter-panel"]', /hidden at 390 px/)
  await reject('[data-testid="page-loader"]', /did not stay|loading/)
  await reject('[data-testid="stock-notice"]', /loading, error/)
  await reject('[data-testid="member-notes"]', /masked/)
  await reject(".product-card", /matches 2 elements/)
  assert.equal(config().environments.store!.ready, old)
  const header = await testReplacement({ id: found.id, selector: '[data-testid="site-header"]' })
  assert.match(header.warnings.join(), /first HTML.*page frame/)
})

test("unavailable pages never offer a replacement", { timeout: 120000 }, async (t) => {
  const site = await setup(t, { widths: [390] })
  for (const [mode, reason] of [
    ["down", /HTTP 503/],
    ["api", /data, not a web page/],
    ["login", /sign-in page/],
    ["blank", /blank/],
    ["away", /outside its configured site|could not be reached/],
  ] as const) {
    site.mode = mode
    const found = await diagnose({ name: "store" })
    assert.equal(found.outcome, "unavailable", mode)
    assert.match(found.issue!, reason)
    assert.deepEqual(found.suggestions, [])
    await assert.rejects(testReplacement({ id: found.id, selector: "#any" }), /failed its diagnosis/)
  }
})

test("healthy, plain, failing and unconfigured pages get an honest diagnosis", { timeout: 90000 }, async (t) => {
  const site = await setup(t, { widths: [390] })
  site.mode = "old"
  const healthy = await diagnose({ name: "store" })
  assert.equal(healthy.outcome, "healthy")
  await assert.rejects(testReplacement({ id: healthy.id, selector: grid }), /failed its diagnosis/)
  site.mode = "bare"
  const bare = await diagnose({ name: "store" })
  assert.equal(bare.outcome, "repair")
  assert.deepEqual(bare.suggestions, [])
  site.mode = "error"
  const broken = await diagnose({ name: "store" })
  assert.match(broken.notes.join(), /1 script error/)
  assert.doesNotMatch(JSON.stringify(broken), /ScriptCanary/)
  const cfg = config()
  cfg.environments.store!.ready = "[data-testid="
  saveConfig(cfg)
  site.mode = "shop"
  const invalid = await diagnose({ name: "store" })
  assert.equal(invalid.widths[0]!.state, "invalid")
  assert(invalid.suggestions.some((s) => s.selector === grid))
  delete cfg.environments.store!.ready
  saveConfig(cfg)
  assert.equal((await overview("store")).selector, undefined)
  await assert.rejects(diagnose({ name: "store" }), /no ready selector/)
  for (const name of ["sample", "missing", "constructor"])
    await assert.rejects(diagnose({ name }), /configured website|Reserved name/)
  const stop = new AbortController()
  cfg.environments.store!.ready = old
  saveConfig(cfg)
  const pending = diagnose({ name: "store" }, stop.signal)
  await assert.rejects(diagnose({ name: "store" }), /in progress/)
  stop.abort()
  await assert.rejects(pending, /stopped/)
})

test("approval refuses changed settings, changed tests, a disappeared element and an active run", { timeout: 90000 }, async (t) => {
  const site = await setup(t, { widths: [390] })
  await save("lamps", { goal: "Show the lamps heading", assertions: visible("Lamps") })
  const found = await diagnose({ name: "store" })
  const proof = await testReplacement({ id: found.id, selector: grid })
  const saved = config()
  const edited = config()
  edited.environments.store!.screenshots = true
  saveConfig(edited)
  await assert.rejects(applyReplacement({ id: proof.id, tests: ["lamps"] }), /changed/)
  assert.deepEqual(config(), edited)
  saveConfig(saved)

  const second = await testReplacement({ id: found.id, selector: grid })
  await save("lamps", { goal: "Show the shop heading", assertions: visible("Shop") })
  const changed = loadCase("lamps")
  await assert.rejects(applyReplacement({ id: second.id, tests: ["lamps"] }), /changed/)
  assert.deepEqual(loadCase("lamps"), changed)
  assert.deepEqual(config(), saved)

  const again = await diagnose({ name: "store" })
  const third = await testReplacement({ id: again.id, selector: grid })
  const lock = join(dataDir, "active.json")
  write(lock, { id: "running", pid: process.pid })
  await assert.rejects(applyReplacement({ id: third.id, tests: [] }), /Tests are running/)
  assert.deepEqual(config(), saved)
  rmSync(lock)
  const job = { id: randomUUID(), stamp: "queued", started: new Date().toISOString(), title: "Queued" }
  startRecord({ ...job, targets: [{ kind: "environment", id: "store", title: "store", phase: "pending" }] })
  await assert.rejects(applyReplacement({ id: third.id, tests: [] }), /Tests are running/)
  finishRecord(job.id, undefined, "Stopped")
  site.mode = "bare"
  await assert.rejects(testReplacement({ id: again.id, selector: grid }), /missing at 390 px/)
  // Approving the selector alone leaves the test held for its own review.
  const alone = await applyReplacement({ id: third.id, tests: [] })
  assert.deepEqual([alone.updated, alone.ready], [[], 0])
  assert.match(alone.review[0]!.reason, /setup has changed/)
  assert.equal((await previewDeployment("store")).tests[0]!.status, "review")
})

test("the deployment page leads from a held test to an approved repair on a small screen", { timeout: 120000 }, async (t) => {
  const site = await setup(t)
  await save("lamps", { goal: "Show the lamps heading", assertions: visible("Lamps") })
  await save("member-lamps", { goal: "Show lamps to a member", assertions: visible("Lamps"), account: "member" })
  const held = await start(await plan(loadCase("lamps").request), { saved: "lamps", collections: [] }).done
  assert.equal(held.verdict, "inconclusive")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.setDefaultTimeout(25000)
  const button = (name: string | RegExp) => page.getByRole("button", { name })
  const shot = (name: string) => process.env.READINESS_SHOTS
    ? page.screenshot({ path: join(process.env.READINESS_SHOTS, name + ".png"), fullPage: true }) : undefined
  await page.goto(ui.url + "/#runs/deployment/store")
  await page.getByText(/1 browser test could not finish/).waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  site.calls.length = 0
  await page.getByRole("link", { name: "Check page readiness" }).click()
  await button("Diagnose page").waitFor()
  await accessible(page)
  assert.deepEqual(site.calls, [])

  await button("Diagnose page").click()
  await page.getByRole("status").getByText(/Opening the page at 390/).waitFor()
  await button("Cancel").click()
  await button("Diagnose page").waitFor()
  await page.waitForTimeout(1500)
  await button("Diagnose page").focus()
  await page.keyboard.press("Enter")
  const heading = page.getByRole("heading", { name: "The selector is out of date" })
  await heading.waitFor()
  assert(await heading.evaluate((e) => e === document.activeElement))
  const first = page.getByRole("radio", { name: "Section · " + grid })
  assert(await first.isChecked())
  await accessible(page)
  await fits(page)
  await shot("diagnosis-wide")
  await page.setViewportSize({ width: 320, height: 825 })
  await shot("diagnosis-small")
  await page.getByRole("radio", { name: "Use another selector" }).check()
  await page.getByLabel("CSS selector").fill('[data-testid="filter-panel"]')
  await button("Test replacement").click()
  await page.getByRole("alert").getByText(/hidden at 390 px/).waitFor()
  assert.equal(await button(/Replace selector/).count(), 0)
  await first.check()
  assert.equal(await page.getByRole("alert").count(), 0)
  await button("Test replacement").click()
  const approve = button("Replace selector and update 1 test")
  await approve.waitFor()
  assert(await page.getByRole("complementary", { name: "Review the change" }).evaluate((e) => e === document.activeElement))
  assert(!(await page.getByRole("checkbox", { name: "member-lamps" }).isChecked()))
  await accessible(page)
  await fits(page)
  await shot("review-wide")
  await page.setViewportSize({ width: 320, height: 825 })
  await shot("review-small")
  await page.getByRole("checkbox", { name: "member-lamps" }).check()
  await page.getByText(/cannot pass by mistake/).waitFor()
  await button("Replace selector and update 2 tests").waitFor()
  await page.getByRole("checkbox", { name: "member-lamps" }).uncheck()
  assert.equal(config().environments.store!.ready, old)
  await approve.click()
  const done = page.getByRole("heading", { name: "Selector replaced" })
  await done.waitFor()
  assert(await done.evaluate((e) => e === document.activeElement))
  assert.equal(config().environments.store!.ready, grid)
  await button("Preview test member-lamps").waitFor()
  await accessible(page)
  await shot("done-small")
  await fits(page)
  await page.getByRole("link", { name: "Continue to deployment check" }).click()
  await page.getByText("1 of 2 ready").waitFor()
  await page.goto(ui.url + "/#runs/ready/sample")
  await page.getByRole("alert").getByText(/saved website/).waitFor()
  assert.deepEqual(errors, [])
})

test("an API-only site keeps the repair out of the way and never opens on load", async (t) => {
  const site = await setup(t)
  await save("service", {
    goal: "Return a status", responseOnly: true,
    probes: [{ id: "status", title: "HTTP status", read: { source: "entry", op: "status", value: 200 } }],
  })
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 825 } })
  page.setDefaultTimeout(9000)
  await page.goto(ui.url + "/#runs/deployment/store")
  await page.getByText("1 of 1 ready").waitFor()
  assert.equal(await page.getByRole("link", { name: "Check page readiness" }).count(), 0)
  await page.goto(ui.url + "/#runs/ready/store")
  await page.getByText(/Every saved test here is an API test/).waitFor()
  const cfg = config()
  delete cfg.environments.store!.ready
  saveConfig(cfg)
  await page.reload()
  await page.getByText(/nothing to repair/).waitFor()
  assert.equal(await page.getByRole("button", { name: "Diagnose page" }).count(), 0)
  assert.deepEqual(site.calls, [])
})
