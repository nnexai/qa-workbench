import { temp } from "./support.ts"
import { cli, deploy } from "./stability-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { planSeries, type Request } from "../src/stability/scope.ts"
import { measureSeries, savedSeries } from "../src/stability/series.ts"
import { summarize } from "../src/stability/summary.ts"
import { execute } from "../src/verify/jobs.ts"
import { forget, latestRecords, record } from "../src/verify/records.ts"
import { activity } from "../src/work/activity.ts"
import { workDir } from "../src/work/artifacts.ts"

const up = { body: { ready: true } }
const down = { status: 503, body: { ready: false } }
const shop = (button: string) => ({
  html: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Shop</title>
<main><h1>Orders</h1>${button}</main></html>`,
})
const place = (id: string) => {
  const found = activity().find((r) => r.id === id)
  return found && "series" in found ? found.series : undefined
}
const measure = async (request: Request, runs: number) =>
  (await measureSeries(request, runs, (await planSeries(request, runs)).stamp)).attempts.map((a) => a.id!)
function ledger(sql: string, ...values: (string | number)[]) {
  const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
  try {
    db.exec("PRAGMA busy_timeout=5000")
    return db.prepare(sql).run(...values).changes
  } finally {
    db.close()
  }
}
function held(t: TestContext) {
  let open = () => {}
  const hold = new Promise<void>((resolve) => (open = resolve))
  t.after(() => open())
  return hold
}
// End the command once its nth request is waiting for an answer.
const endAt = (calls: string[], n: number, signal: NodeJS.Signals) => {
  let armed = false
  return (_: string, stop: (signal?: NodeJS.Signals) => void) => {
    if (armed) return
    armed = true
    const timer = setInterval(() => {
      if (calls.length < n) return
      clearInterval(timer)
      stop(signal)
    }, 20)
  }
}

test("Results leads from any report of a series back to its comparison after a restart", { timeout: 120000 }, async (t) => {
  const { calls, api, page: save } = await deploy(t, "shop", {
    "/health": [up, down, up],
    "/": [shop("<button>Checkout</button>"), shop(""), shop("<button>Checkout</button>")],
  })
  await api("shop-health")
  await save("shop-checkout", 'Acceptance criteria\n- heading "Orders"\n- button "Checkout"')
  // One series from the command line, one of a browser test and one ordinary
  // report of exactly the same scope as the first.
  const health = { environment: "shop", tests: ["shop-health"] }
  const { stamp } = await planSeries(health, 3)
  const done = await cli(["--environment", "shop", "--tests", "shop-health", "--runs", "3", "--expect", stamp])
  assert.equal(done.code, 1, done.stderr)
  const first: string[] = done.json().measurements.map((m: { id: string }) => m.id)
  const second = await measure({ environment: "shop", tests: ["shop-checkout"], title: "Checkout page" }, 2)
  const { result } = await execute({ input: { format: "qa.verify/v1", ...health } })
  first.forEach((id, i) => assert.deepEqual(place(id), { number: i + 1, runs: 3, reports: first }))
  second.forEach((id, i) => assert.deepEqual(place(id), { number: i + 1, runs: 2, reports: second }))
  assert.equal(place(result.id), undefined)
  // The place stays out of the report itself and of everything exported from it.
  assert.doesNotMatch(JSON.stringify([record(first[0]!), latestRecords()]), /series/i)

  const total = calls.length
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } })
  page.setDefaultTimeout(12000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(ui.url + "/#runs")
  const row = (id: string) => page.locator(".result", { has: page.locator('.result-link[href$="' + id + '"]') })
  await row(first[1]!).waitFor()
  assert.equal(await page.locator(".result-series").count(), 5)
  assert.equal(await row(result.id).locator(".result-series").count(), 0)
  assert.equal(await row(first[1]!).locator(".result-link").getAttribute("href"), "#runs/report/" + first[1])
  assert.equal(await row(first[1]!).locator(".result-series").innerText(), "Stability · 2 of 3")
  assert.equal(await row(second[0]!).locator(".result-series").innerText(), "Stability · 1 of 2")

  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  await row(first[1]!).getByRole("button", { name: /^1 run in / }).click()
  for (const width of [1320, 812, 320]) {
    await page.setViewportSize({ width, height: 825 })
    await accessible(page)
    // Nothing in a row covers or squeezes anything else.
    const boxes = await row(first[1]!).evaluate((e) =>
      [e, ...e.querySelectorAll(":scope > .result-link > *, .result-series, .result-actions > *, .result-runs")].map((e) => {
        const { left, right, top, bottom } = e.getBoundingClientRect()
        return { name: e.className, left, right, top, bottom }
      }),
    )
    const [outer, ...inner] = boxes
    for (const [i, a] of inner.entries()) {
      assert(a.left >= outer!.left && a.right <= outer!.right && a.bottom <= outer!.bottom, width + " " + a.name)
      for (const b of inner.slice(i + 1))
        assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, width + " " + a.name + " / " + b.name)
    }
    if (process.env.QA_SHOTS) await page.screenshot({ path: join(process.env.QA_SHOTS, "return-" + width + ".png") })
  }

  // Keyboard users reach it right after the report and come back to the same row.
  await row(first[1]!).locator(".result-link").focus()
  await page.keyboard.press("Tab")
  assert.match((await page.evaluate(() => document.activeElement!.getAttribute("aria-label")))!, /^Stability · 2 of 3 · /)
  await page.keyboard.press("Enter")
  await page.getByRole("heading", { name: "Unstable" }).waitFor()
  assert.deepEqual(
    await page.getByRole("list", { name: "Results of shop-health in order" }).getByRole("listitem").allInnerTexts(),
    ["1 Passed", "2 Failed", "3 Passed"],
  )
  assert.equal(new URL(page.url()).hash, "#runs/stability/results/" + first.join(",") + "/3")
  await page.goBack()
  await row(first[1]!).waitFor()
  assert(await row(first[1]!).locator(".result-link").evaluate((e) => e === document.activeElement))
  await row(second[1]!).locator(".result-series").click()
  await page.getByRole("heading", { name: "Checkout page" }).waitFor()
  await page.getByText("2 of 2 runs finished").waitFor()

  // An address kept while the series was still running opens all of it.
  await page.goto(ui.url + "/#runs/stability/results/" + first[0] + "/3")
  await page.waitForURL((url) => url.hash.includes(first.join(",")))
  await page.getByText("3 of 3 runs finished").waitFor()
  // Nobody outside a series can claim a place in one.
  const refused = await page.evaluate(async (input) => {
    const headers = { "Content-Type": "application/json", "X-QA-Key": document.querySelector<HTMLMetaElement>('meta[name="qa-key"]')!.content }
    const body = JSON.stringify({ input, expect: "0".repeat(64), series: { series: "x", number: 1, runs: 3 } })
    return (await fetch("/api/verify/start", { method: "POST", headers, body })).status
  }, { format: "qa.verify/v1", ...health })
  assert.equal(refused, 400)
  assert.equal(calls.length, total)
  assert.deepEqual(errors, [])
})

test("a removed report leaves a gap at its place and never a clean result", async (t) => {
  const { api } = await deploy(t, "gaps", { "/health": [up] })
  await api("gaps-health")
  const request = { environment: "gaps" }
  const ids = await measure(request, 3)
  assert.equal((await summarize(savedSeries(ids, 3))).finding, "stable")
  forget(ids[1]!)
  assert.deepEqual(place(ids[2]!), { number: 3, runs: 3, reports: ids })
  // The gap is found again even from an address that leaves it out.
  for (const named of [ids, [ids[2]!, ids[0]!]]) {
    const s = await summarize(savedSeries(named, 3))
    assert.deepEqual(s.measurements.map((m) => [m.number, m.id, m.state]), [
      [1, ids[0], "finished"], [2, ids[1], "unavailable"], [3, ids[2], "finished"],
    ])
    assert.deepEqual([s.finding, s.verdict, s.finished, s.planned], ["unconfirmed", "inconclusive", 2, 3])
  }
  const again = await cli(["--results", ids[2]!, "--runs", "3"])
  assert.equal(again.code, 2)
  assert.deepEqual(again.json().measurements.map((m: { id: string }) => m.id), ids)
  // Reports from two series, or another number of runs, stay a manual comparison.
  const other = await measure(request, 2)
  assert.deepEqual(savedSeries([other[0]!, ids[0]!], 3).attempts.map((a) => a.id), [ids[0], other[0], undefined])
  assert.deepEqual(savedSeries([ids[2]!, ids[0]!]).attempts.map((a) => a.id), [ids[0], ids[2]])
  for (const id of [ids[0]!, ids[2]!]) forget(id)
  assert.throws(() => savedSeries(ids, 3), /None of these reports has a saved result/)
})

test("stopped and killed series keep the planned number, even before a first result", { timeout: 60000 }, async (t) => {
  const { calls, api } = await deploy(t, "ended", { "/health": [up, { ...up, hold: held(t) }] })
  await api("ended-health")
  const start = async (runs: number, n: number, signal: NodeJS.Signals) => {
    const { stamp } = await planSeries({ environment: "ended" }, runs)
    const known = new Set(latestRecords().map((r) => r.id))
    await cli(["--environment", "ended", "--runs", String(runs), "--expect", stamp], endAt(calls, n, signal))
    return latestRecords().map((r) => r.id).filter((id) => !known.has(id)).reverse()
  }
  const stopped = await start(4, 2, "SIGINT")
  assert.equal(stopped.length, 2)
  assert.deepEqual(stopped.map((id) => [place(id)!.number, place(id)!.runs]), [[1, 4], [2, 4]])
  const partial = await summarize(savedSeries(place(stopped[1]!)!.reports, 4))
  assert.deepEqual(partial.tests[0]!.results.map((r) => r.status), ["pass", "cancelled", "missing", "missing"])
  assert.equal(partial.finding, "unconfirmed")

  const [killed, ...none] = await start(3, 3, "SIGKILL")
  assert.deepEqual(none, [])
  assert.equal(activity().find((r) => r.id === killed)?.status, "interrupted")
  assert.deepEqual(place(killed!), { number: 1, runs: 3, reports: [killed] })
  const s = await summarize(savedSeries([killed!], 3))
  assert.deepEqual(s.measurements.map((m) => m.state), ["interrupted", "not-run", "not-run"])
  assert.deepEqual([s.finding, s.verdict, s.finished, s.ready], ["unconfirmed", "inconclusive", 0, false])
  assert.match(s.measurements[1]!.issues.join(), /No report was recorded for this measurement/)
})

test("a damaged or absent association hides the link and leaves every report alone", async (t) => {
  const { api } = await deploy(t, "broken", { "/health": [up, down, up] })
  await api("broken-health")
  const ids = await measure({ environment: "broken" }, 3)
  const intact = await measure({ environment: "broken" }, 2)
  const set = "UPDATE series_report SET "
  for (const [damage, repair] of [
    [set + "runs=9 WHERE report=?", set + "runs=3 WHERE report=?"],
    [set + "runs=2 WHERE report=?", set + "runs=3 WHERE report=?"],
    [set + "number=7 WHERE report=?", set + "number=2 WHERE report=?"],
    [set + "number='second' WHERE report=?", set + "number=2 WHERE report=?"],
  ] as const) {
    assert.equal(ledger(damage, ids[1]!), 1)
    assert.deepEqual(ids.map(place), [undefined, undefined, undefined], damage)
    assert.equal(place(intact[0]!)?.runs, 2)
    // Naming all of them still compares them as before.
    assert.equal((await summarize(savedSeries(ids, 3))).finding, "unstable")
    ledger(repair, ids[1]!)
    assert.equal(place(ids[1]!)?.number, 2)
  }
  // An altered report is a gap. Its place in the series is still known.
  ledger("UPDATE verification SET result=replace(result,'fail','pass') WHERE id=?", ids[1]!)
  assert.equal(place(ids[1]!)?.number, 2)
  const altered = await summarize(savedSeries(ids, 3))
  assert.deepEqual(altered.measurements.map((m) => m.state), ["finished", "unavailable", "finished"])
  assert.equal(altered.finding, "unconfirmed")

  // A workspace from before this table existed opens and gains no links.
  ledger("DROP TABLE series_report")
  const old = await cli(["--results", intact.join(","), "--runs", "2"])
  assert.equal(old.code, 0, old.stderr + temp)
  assert.deepEqual([...ids, ...intact].map(place), Array(5).fill(undefined))
})
