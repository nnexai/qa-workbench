import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { actionSchema, liveRuleSchema } from "../src/actions.ts"
import { launch } from "../src/browser.ts"
import { handoff } from "../src/handoff.ts"
import { init } from "../src/local.ts"
import { LiveReadings } from "../src/live-values.ts"
import { measure } from "../src/measure.ts"
import { Observation } from "../src/observation.ts"
import { containsPhrase } from "../src/phrases.ts"
import { plan, resolve } from "../src/plan.ts"
import { Prices } from "../src/prices.ts"
import { coverage } from "../src/results.ts"
import { start, replay } from "../src/run.ts"

init()
test("a number embedded in a longer amount or count is not evidence for the requested phrase", () => {
  for (const [actual, expected] of [
    ["12 items", "2 items"],
    ["20 total", "2"],
    ["Due €240", "€24"],
    ["Balance €24.70", "€24"],
    ["€24,000", "€24"],
    ["Balance €24,10", "€24"],
    ["0.2 items", "2 items"],
    ["1 200 units", "200 units"],
    ["1,200 units", "200 units"],
    ["−2 points", "2 points"],
    ["Price −24", "24"],
    ["−€24", "€24"],
    ["A12", "A1"],
    ["٢٤٠", "٢٤"],
  ] as const)
    assert.equal(containsPhrase(actual, expected), false, actual)
  for (const [actual, expected] of [
    ["€24.00", "€24"],
    ["€24,00", "€24"],
    ["12 items. 2 items left.", "2 items"],
    ["Total €240. Deposit €24.", "€24"],
    ["Total due €24, today", "€24"],
    ["−2 posted", "−2"],
    ["Batch 12", "12"],
    ["Fourth entry", "entry"],
    ["Results: 2", "2"],
    ["2.50", "2.50"],
  ] as const)
    assert.equal(containsPhrase(actual, expected), true, actual)
})

test("an explicit negative input comparison is private, requires a value and cannot read passwords", async (t) => {
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage()
  await page.route("https://reading.invalid/**", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: '<input id="second" value="DawnCanary"><input id="secret" type="password"><p id="count">12 items · €240</p>',
    }),
  )
  await page.goto("https://reading.invalid/")
  const clean = (s: string) => s
  const view = new Observation(page, resolve("https://reading.invalid/"), clean)
  const check = (selector: string, from = "other") =>
    measure(
      { op: "checkpoint", id: "distinct", selector, state: "different-value", from },
      view,
      { other: "DuskCanary", same: "DawnCanary", empty: "" },
      clean,
      new Prices(),
    )
  const different = await check("#second")
  const same = await check("#second", "same")
  assert.equal(different.status, "pass")
  assert.equal(same.status, "fail")
  assert.doesNotMatch(JSON.stringify([different, same]), /Canary/)
  await assert.rejects(check("#second", "empty"), /nonempty/)
  await assert.rejects(check("#secret"), /Private fields|protected|private/)
  await page.locator("#second").fill(" ")
  assert.equal((await check("#second")).status, "fail")
  for (const text of ["2 items", "€24"]) {
    for (const selector of [undefined, "#count"]) {
      const reading = await measure(
        { op: "checkpoint", id: "amount", selector, state: "contains", text },
        view,
        {},
        clean,
        new Prices(),
      )
      assert.equal(reading.status, "fail")
      assert.match(reading.actual, /12 items/)
    }
  }
})

test("a live part selects a bounded public field, without parsing a partial number or guessing a missing index", async (t) => {
  for (const invalid of [
    { op: "same-text", against: "before", equals: 1 },
    { op: "read-count", equals: -1 },
    { op: "read-integer", equals: 0.1 },
  ])
    assert(!liveRuleSchema.safeParse(invalid).success)
  const target = { op: "live" as const, id: "first", selector: "#line" }
  for (const separator of [".", ",", ":", "0", " ", "-", "€", ".*"])
    assert(!actionSchema.safeParse({ ...target, part: { index: 0, separator } }).success)
  const b = await launch()
  t.after(() => b.close())
  const page = await b.newPage()
  await page.setContent('<div id="line">2 items · delivery · 11:00</div>')
  const clean = (s: string) => s
  const view = new Observation(page, resolve("sample"), clean)
  const live = new LiveReadings()
  const first = { ...target, part: { separator: "·" as const, index: 0 } }
  await assert.rejects(live.check(view, target, { op: "read-integer" }, clean), /whole number/)
  await assert.rejects(live.check(view, first, { op: "read-count" }, clean), /complete set/)
  await assert.rejects(
    live.check(view, first, { op: "read-text" }, (s) => s.replace("delivery", "masked")),
    /protected/,
  )
  assert.equal((await live.check(view, first, { op: "read-integer", equals: 2 }, clean)).status, "pass")
  const scoped = { ...first, id: "time", part: { ...first.part, index: 2 } }
  assert.match((await live.check(view, scoped, { op: "read-text" }, clean)).actual, /11:00/)
  for (const line of ["2 items", "2 items · · 11:00", "2·5", "2,70 · delivery", "11:00 · 2 items"]) {
    await page.locator("#line").evaluate((el, text) => (el.textContent = text), line)
    await assert.rejects(live.check(view, first, { op: "read-integer" }, clean))
  }
})

test("recorded relative checks verify both the required initial number and its preservation on replay", async (t) => {
  let n = 2
  const app = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    res.end(
      '<!doctype html><html lang="en"><title>Orders</title><main><h1>Orders</h1><p id="line">' +
        n +
        " orders | Pending | 11:00</p><button onclick=\"document.querySelector('#line').textContent=this.previousElementSibling.textContent.replace('Pending','Ready')\">Update</button></main></html>",
    )
  })
  app.listen(0, "127.0.0.1")
  await once(app, "listening")
  t.after(() => {
    app.closeAllConnections()
    app.close()
  })
  const address = app.address()
  assert(address && typeof address !== "string")
  const read = (id: string) => ({ op: "live", selector: "#line", id, part: { separator: "|", index: 0 } })
  const p = await plan({
    target: "http://127.0.0.1:" + address.port,
    goal: "Keep both orders after the status changes.",
    widths: [390],
    recording: {
      checkpoints: [
        {
          id: "before",
          title: "Initial quantity",
          expected: "Two orders",
          live: { op: "read-integer", equals: 2 },
        },
        {
          id: "after",
          title: "Updated quantity",
          expected: "Same number",
          live: { op: "integer-change", against: "before", delta: 0 },
        },
      ],
      actions: [read("before"), { op: "click", role: "button", name: "Update" }, read("after")],
    },
  })
  const first = await start(p).done
  assert.equal(first.verdict, "pass")
  assert.equal(first.coverage.reached, 2)
  n = 12
  const next = await start(replay(first.id), { previous: first.id }).done
  assert.equal(next.verdict, "fail")
  assert.equal(next.coverage.reached, 2, JSON.stringify(next.rows.map((r) => [r.id, r.status, r.actual])))
  assert.equal(next.rows.find((row) => row.id === "after")?.status, "pass")
  assert.match(next.rows.find((row) => row.id === "before")!.actual, /12.*Expected 2/)
  assert.equal(handoff(next).findings[0]!.observations[0]!.live?.equals, 2)
  const altered = {
    ...next,
    rows: next.rows.map((row) =>
      row.id === "before" ? { ...row, live: { ...row.live!, equals: 12 } } : row,
    ),
  }
  assert.equal(coverage(altered).reached, 0)
})
