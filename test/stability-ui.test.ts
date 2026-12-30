import { cli, deploy } from "./stability-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import type { Page } from "playwright-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { active, start as startRun } from "../src/run.ts"
import { plan } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { planSeries } from "../src/stability/scope.ts"
import { measureSeries } from "../src/stability/series.ts"
import { summarize } from "../src/stability/summary.ts"
import { execute } from "../src/verify/jobs.ts"
import { forget, latestRecords } from "../src/verify/records.ts"

const up = { body: { ready: true } }
const down = { status: 503, body: { ready: false } }
const shop = (button: string) => ({
  html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Shop</title>
<main><h1>Orders</h1>${button}</main></html>`,
})

async function app(t: TestContext) {
  const ui = await serve(0)
  let closed = false
  const close = async () => {
    if (!closed) await ui.close()
    closed = true
  }
  t.after(close)
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 }, acceptDownloads: true })
  page.setDefaultTimeout(12000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  return { page, base: ui.url, browser, errors, close }
}
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const link = (page: Page, name: string | RegExp) => page.getByRole("link", { name, exact: true })
async function layout(page: Page, name: string) {
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await accessible(page)
  if (process.env.QA_SHOTS) await page.screenshot({ path: join(process.env.QA_SHOTS, name + "-1320.png"), fullPage: true })
  await page.setViewportSize({ width: 320, height: 760 })
  if (process.env.QA_SHOTS) await page.screenshot({ path: join(process.env.QA_SHOTS, name + "-320.png"), fullPage: true })
  // Content grows the page. It never scrolls inside a card.
  const nested = await page.evaluate(() =>
    [...document.querySelectorAll("main *")]
      .filter((e) => !(e instanceof HTMLTextAreaElement) && e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))
      .map((e) => e.className),
  )
  assert.deepEqual(nested, [])
}
const steps = (page: Page, name: string) =>
  page.getByRole("list", { name: "Results of " + name + " in order" }).getByRole("listitem").allInnerTexts()
const command = /\bqa [a-z]+ |--[a-z]/
const hash = (page: Page) => new URL(page.url()).hash
function gate(t: TestContext) {
  let open = () => {}
  const hold = new Promise<void>((resolve) => (open = resolve))
  t.after(() => open())
  return { hold, open: () => open() }
}
async function until(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await done()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail("The expected state was not reached.")
}

test("a failed deployment subset is measured again from its report and compared run by run", { timeout: 120000 }, async (t) => {
  const { calls, page: save, api } = await deploy(t, "shop", {
    // The first two visits belong to the original report.
    "/": [shop(""), shop("<button>Checkout</button>"), shop("<button>Checkout</button>"), shop("<button>Checkout</button>"), shop(""), shop("<button>Checkout</button>")],
    "/health": [up],
  })
  await save("shop-checkout", 'Acceptance criteria\n- heading "Orders"\n- button "Checkout"', [390, 1280])
  await api("shop-health")
  await api("shop-unrelated")
  const { page, base, errors } = await app(t)
  await page.goto(base + "/#runs/deployment/shop")
  await page.getByRole("checkbox", { name: "shop-unrelated" }).uncheck()
  await link(page, "Measure stability").waitFor()
  await button(page, "Run checks").click()
  await page.getByText("to see whether this result repeats").waitFor({ timeout: 40000 })
  await layout(page, "report")
  const original = hash(page).split("/").at(-1)!
  const before = calls.length

  await link(page, "Measure stability").click()
  await page.getByRole("heading", { name: "2 tests on shop" }).waitFor()
  assert(await page.getByRole("heading", { name: "Measure stability" }).evaluate((h) => h === document.activeElement))
  assert(await button(page, "3").evaluate((b) => b.getAttribute("aria-pressed") === "true"))
  await page.getByText("6 test runs, one after another").waitFor()
  await button(page, "2").click()
  await page.getByText("4 test runs, one after another").waitFor()
  await page.getByText(/64% of the time/).waitFor()
  assert.equal(await page.getByText("shop-unrelated").count(), 0)
  await page.getByText("390 / 1280 px").waitFor()
  await layout(page, "setup")
  assert.equal(calls.length, before)
  assert.equal(latestRecords().length, 1)

  await button(page, "Start 2 runs").dblclick()
  await page.getByRole("heading", { name: /Run \d of 2 in progress/ }).waitFor()
  await page.getByRole("heading", { name: "Unstable" }).waitFor({ timeout: 60000 })
  assert.equal(latestRecords().length, 3)
  assert.deepEqual(calls.slice(before).sort(), ["/", "/", "/", "/", "/health", "/health"])
  assert.deepEqual(await steps(page, "shop-checkout"), ["1 Passed", "2 Failed"])
  assert.deepEqual(await steps(page, "shop-health"), ["1 Passed", "2 Passed"])
  await page.getByText(/Series ended · Unstable/).waitFor({ state: "attached" })
  await page.getByText(/Checkout.*· 390 px · Differs/).waitFor()
  await page.getByText("1 other report of exactly these tests on this site. 1 failed.").waitFor()
  await layout(page, "unstable")
  // Advice points at the app and not at the command line.
  const main = await page.getByRole("main").innerText()
  assert.doesNotMatch(main, command)
  assert.match(main, /Compare two differing runs · run 1 and run 2/)

  const ids = hash(page).split("/")[3]!.split(",")
  assert.equal(ids.length, 2)
  assert.deepEqual(latestRecords().map((r) => r.id).reverse(), [original, ...ids])
  const series = page.url()
  await page.getByRole("link", { name: /^Report 2 ·/ }).click()
  await page.getByText("1 of 2 saved tests passed").first().waitFor()
  await page.goBack()
  await link(page, "Open run 2 Failed of shop-checkout").click()
  await page.waitForURL(/#runs\/[0-9a-f-]{36}$/)
  await page.goBack()
  await link(page, "2 Failed").click()
  await page.waitForURL(/#runs\/[0-9a-f-]{36}\/.+/)
  await page.goto(series)

  const downloading = page.waitForEvent("download")
  await link(page, "Download summary").click()
  const html = readFileSync(await (await downloading).path(), "utf8")
  assert(ids.every((id) => html.includes(id)))

  // The original failure can be put beside the new results.
  await link(page, "Compare all 3 together").click()
  await page.getByText("3 of 3 runs finished").waitFor()
  assert.deepEqual(await steps(page, "shop-checkout"), ["1 Failed", "2 Passed", "3 Failed"])
  await link(page, "Measure again").click()
  await button(page, "Start 3 runs").waitFor()
  assert.equal(await page.getByText("shop-unrelated").count(), 0)
  assert.equal(calls.length, before + 6)
  // The command line reads the same evidence the same way.
  const again = await cli(["--results", ids.join(","), "--runs", "2"])
  assert.equal(again.code, 1)
  assert.equal(again.json().finding, "unstable")
  assert.deepEqual(errors, [])
})

test("leaving and returning follows one series, and stopping keeps partial results without a pass", { timeout: 90000 }, async (t) => {
  const { hold, open } = gate(t)
  const { calls, api } = await deploy(t, "held", { "/health": [up, { ...up, hold }, up] })
  await api("held-health")
  const { page, base, browser, errors } = await app(t)
  await page.goto(base + "/#runs/stability/plan/held?tests=held-health&runs=4")
  await button(page, "Start 4 runs").click()
  await page.getByRole("heading", { name: "Run 2 of 4 in progress" }).waitFor()
  await until(() => calls.length === 2)
  assert.deepEqual(await steps(page, "held-health"), ["1 Passed", "2 Running", "3 Waiting", "4 Waiting"])
  assert.equal(await page.getByText("Stable in this series").count(), 0)
  await link(page, "held-health").waitFor()
  await layout(page, "running")

  // Another tab cannot start a second series. It is sent to the running one.
  const second = await browser.newPage()
  await second.goto(base + "/#runs/stability/plan/held?runs=2")
  await second.getByText(/A series for held is still running/).waitFor()
  assert(await button(second, "Start 2 runs").isDisabled())
  const refused = await page.evaluate(async () => {
    const headers = { "Content-Type": "application/json", "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content }
    const post = (path: string, body: unknown) =>
      fetch("/api/stability/" + path, { method: "POST", headers, body: JSON.stringify(body) }).then(async (r) => [r.status, (await r.json()) as any] as const)
    const request = { environment: "held" }
    const [, preview] = await post("plan", { request, runs: 2 })
    return [
      await post("start", { request, runs: 2, expect: preview.stamp }),
      await post("start", { request, runs: 6, expect: preview.stamp }),
      await post("stop", { id: "00000000-0000-4000-8000-000000000000" }),
    ].map(([status, body]) => [status, body.error])
  })
  assert.deepEqual(refused.map(([status]) => status), [400, 400, 400])
  assert.match(refused[0]![1], /already running/)

  await page.goto(base + "/#runs")
  await second.getByRole("link", { name: "Open it" }).click()
  await second.getByRole("heading", { name: "Run 2 of 4 in progress" }).waitFor()
  await second.close()
  await page.goBack()
  await page.getByRole("heading", { name: "Run 2 of 4 in progress" }).waitFor()
  await button(page, "Stop series").click()
  await page.getByRole("heading", { name: "Unconfirmed" }).waitFor()
  assert.deepEqual(await steps(page, "held-health"), ["1 Passed", "2 Cancelled", "3 No result", "4 No result"])
  await page.getByText("1 passed, 3 without a result").waitFor()
  await page.getByText("The series was stopped. Keep these results and measure a complete series later.").waitFor()
  assert.equal(calls.length, 2)
  open()
  await layout(page, "stopped")
  await page.reload()
  await page.getByRole("heading", { name: "Unconfirmed" }).waitFor()
  assert.equal(calls.length, 2)
  assert.equal(active(), undefined)
  assert.deepEqual(errors, [])
})

test("quitting the app interrupts the series and its address reopens the partial result", { timeout: 90000 }, async (t) => {
  const { hold } = gate(t)
  const { calls, api } = await deploy(t, "quit", { "/health": [down, { ...up, hold }] })
  await api("quit-health")
  const first = await app(t)
  await first.page.goto(first.base + "/#runs/stability/plan/quit?tests=quit-health")
  await button(first.page, "Start 3 runs").click()
  await first.page.getByRole("heading", { name: "Run 2 of 3 in progress" }).waitFor()
  await until(() => calls.length === 2)
  const saved = first.page.url()
  await first.close()
  await first.page.getByRole("heading", { name: "Connection lost" }).waitFor()
  await layout(first.page, "lost")
  assert.equal(await button(first.page, "Stop series").count(), 0)
  assert.deepEqual(await steps(first.page, "quit-health"), ["1 Failed", "2 Unknown", "3 Unknown"])
  assert.equal(calls.length, 2)

  const next = await app(t)
  await next.page.goto(next.base + "/#runs/stability")
  await next.page.getByLabel("Report links or IDs").fill("see " + saved)
  await button(next.page, "Compare reports").click()
  await next.page.getByRole("heading", { name: "Unconfirmed" }).waitFor()
  // The planned number survives, so the missing run is not forgotten.
  assert.deepEqual(await steps(next.page, "quit-health"), ["1 Failed", "2 Cancelled", "3 No result"])
  await next.page.getByText("2 of 3 runs finished").first().waitFor()
  assert.equal(calls.length, 2)
  assert.deepEqual(next.errors, [])
})

test("blocked, changed and busy selections send nothing", { timeout: 90000 }, async (t) => {
  const { calls, api } = await deploy(t, "guarded", { "/health": [up] })
  const long = "guarded-" + "long-name-".repeat(3) + "health"
  await api(long)
  storeTest(["guarded-account", { target: "guarded", goal: "Open the account", usePi: false, account: "buyer" }, "unused"])
  const { page, base, errors } = await app(t)
  await page.goto(base + "/#runs/stability/plan/guarded")
  await page.getByText("Signed-in tests are not supported here. Choose guest tests.").waitFor()
  assert(await button(page, "Start 3 runs").isDisabled())
  await layout(page, "blocked")
  await link(page, "Change tests").click()
  await page.getByRole("checkbox", { name: "guarded-account" }).uncheck()
  await link(page, "Measure stability").click()
  await button(page, "Start 3 runs").waitFor()
  await page.getByText("3 test runs, one after another").waitFor()

  // The definition changes after the review.
  await api(long, false)
  await button(page, "Start 3 runs").click()
  await page.getByRole("alert").getByText(/changed. Refresh the selection/).waitFor()
  assert(await button(page, "Start 3 runs").isDisabled())
  await button(page, "Refresh selection").click()
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("aside .primary")!.disabled)

  // An ordinary run keeps the browser. The series does not queue behind it.
  const other = startRun(await plan({ target: "workshop", goal: 'heading "Printmaking workshop"', usePi: false }))
  await button(page, "Start 3 runs").click()
  await page.getByRole("alert").getByText(/Another test is running/).waitFor()
  await other.done
  assert.deepEqual(calls, [])
  assert.equal(latestRecords().filter((r) => r.targets[0]!.id === "guarded").length, 0)

  await page.goto(base + "/#runs/stability/plan/nowhere?tests=a")
  await page.getByText("Nothing can start until every selected test is ready.").waitFor()
  assert(await button(page, "Start 3 runs").isDisabled())
  assert.deepEqual(errors, [])
})

test("a rollout ends the series, and saved reports compare only within one exact scope", { timeout: 90000 }, async (t) => {
  const build = (version: string) => ({ body: { version } })
  const { calls, api } = await deploy(t, "drift", {
    "/health": [up], "/build": [build("rc-2"), build("rc-2"), build("rc-2"), build("rc-3")],
  })
  await api("drift-health")
  const { page, base, errors } = await app(t)
  await page.goto(base + "/#runs/deployment/drift")
  await page.getByLabel("Check the release ID").check()
  await page.getByLabel("Release endpoint").selectOption("build")
  await page.getByLabel("Expected release ID").fill("rc-2")
  await link(page, "Measure stability").click()
  await page.getByText("Confirms release rc-2 before and after every run.").waitFor()
  assert.deepEqual(calls, [])
  await button(page, "Start 3 runs").click()
  await page.getByRole("heading", { name: "Unconfirmed" }).waitFor({ timeout: 40000 })
  assert.deepEqual(calls, ["/build", "/health", "/build", "/build", "/health", "/build"])
  assert.deepEqual(await steps(page, "drift-health"), ["1 Passed", "2 Inconclusive", "3 No result"])
  await page.getByText(/The deployment reported a different release/).first().waitFor()
  await page.getByText(/A deployment check can wait for the rollout first/).waitFor()
  await layout(page, "drift")

  const [pinned] = hash(page).split("/")[3]!.split(",")
  const input = { format: "qa.verify/v1", environment: "drift" }
  const plain = [(await execute({ input })).result.id, (await execute({ input })).result.id]
  const total = calls.length
  await page.goto(base + "/#runs/stability")
  const box = page.getByLabel("Report links or IDs")
  await box.fill(plain[0]! + "\n" + plain[0]!)
  await button(page, "Compare reports").click()
  await page.getByRole("alert").getByText(/at least 2 different/).waitFor()
  await box.fill(plain[0]! + "\n" + base + "/#runs/report/" + pinned)
  await layout(page, "compare")
  await button(page, "Compare reports").click()
  await page.getByRole("alert").getByText(/different tests, sites or releases/).waitFor()
  await link(page, "Compare other reports").click()
  await box.fill(plain.map((id) => base + "/#runs/report/" + id).join("\n"))
  await button(page, "Compare reports").click()
  await page.getByRole("heading", { name: "Stable in this series" }).waitFor()
  assert.deepEqual(await steps(page, "drift-health"), ["1 Passed", "2 Passed"])
  await layout(page, "stable")

  // A test edited later takes the earlier passes with it.
  await api("drift-health", false)
  await button(page, "Recheck evidence").click()
  await page.getByRole("heading", { name: "Unconfirmed" }).waitFor()
  assert.deepEqual(await steps(page, "drift-health"), ["1 Inconclusive", "2 Inconclusive"])
  assert.equal(calls.length, total)
  assert.deepEqual(errors, [])
})

test("a steady failure reproduces, two simultaneous starts give one series and lost evidence is never green", { timeout: 60000 }, async (t) => {
  const { calls, api } = await deploy(t, "steady", { "/health": [down] })
  await api("steady-health")
  const { page, base, errors } = await app(t)
  await page.goto(base + "/#runs/stability")
  await page.getByLabel("Report links or IDs").waitFor()
  const starts = await page.evaluate(async () => {
    const headers = { "Content-Type": "application/json", "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content }
    const post = (path: string, body: unknown) =>
      fetch("/api/stability/" + path, { method: "POST", headers, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }))
    const choice = { request: { environment: "steady" }, runs: 2 }
    const { body } = await post("plan", choice)
    const unreviewed = await post("start", { ...choice, runs: 3, expect: body.stamp })
    const pair = await Promise.all([1, 2].map(() => post("start", { ...choice, expect: body.stamp })))
    return { unreviewed, pair }
  })
  assert.match(starts.unreviewed.body.error, /changed/)
  assert.deepEqual(starts.pair.map((r) => r.status).sort(), [200, 400])
  const id = starts.pair.find((r) => r.status === 200)!.body.ids[0]
  await page.goto(base + "/#runs/stability/results/" + id + "/2")
  await page.getByRole("heading", { name: "Fails consistently" }).waitFor()
  assert.equal(calls.length, 2)
  assert.deepEqual(await steps(page, "steady-health"), ["1 Failed", "2 Failed"])
  await page.getByText(/Another rerun will not settle it. Open run 1 and fix the product/).waitFor()
  assert.doesNotMatch(await page.getByRole("main").innerText(), command)
  await layout(page, "failing")

  const ids = hash(page).split("/")[3]!.split(",")
  forget(ids[1]!)
  await button(page, "Recheck evidence").click()
  await page.getByRole("heading", { name: "Unconfirmed" }).waitFor()
  assert.deepEqual(await steps(page, "steady-health"), ["1 Failed", "2 No result"])
  // Reports that all disappeared give an error and no finding.
  forget(ids[0]!)
  await page.goto(base + "/#runs/stability/results/" + ids[0] + "/3")
  await page.getByRole("alert").getByText(/None of these reports has a saved result/).waitFor()
  assert.equal(calls.length, 2)
  assert.deepEqual(errors, [])
})

test("a normal run that takes the browser during a series leaves a gap and is not disturbed", { timeout: 60000 }, async (t) => {
  const { calls, api } = await deploy(t, "shared", { "/health": [up] })
  await api("shared-health")
  const request = { environment: "shared" }
  const { stamp } = await planSeries(request, 2)
  const normal = await plan({ target: "workshop", goal: 'heading "Printmaking workshop"', usePi: false })
  let other: ReturnType<typeof startRun> | undefined
  const s = await summarize(await measureSeries(request, 2, stamp, {
    started: () => void (other ??= startRun(normal)),
  }))
  const result = await other!.done
  assert.equal(result.verdict, "pass")
  assert.equal(s.finding, "unconfirmed")
  assert.notEqual(s.verdict, "pass")
  assert.equal(s.tests[0]!.results[0]!.status, "missing")
  assert(calls.length < 2)
})
