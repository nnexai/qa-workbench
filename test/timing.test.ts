import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { launch } from "../src/browser.ts"
import { watchTiming } from "../src/timing.ts"
import { timingConcerns } from "../src/quality.ts"
import { browserTimings } from "../src/metrics.ts"

test("lab signals remain private to the runner, catch large shifts and slow input, and survive page replacement", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
  const client = await page.context().newCDPSession(page)
  const values = await watchTiming(client)
  await page.goto(
    "data:text/html," +
      encodeURIComponent(`<!doctype html><title>Timing</title><main style="width:95%;height:520px;background:orange">
    <h1>Reading list</h1><p>Choose an article from your reading list.</p>
    <button onclick="const end=performance.now()+560; while(performance.now()<end){};this.textContent='Saved'">Save</button></main>`),
  )
  const wait = async (test: () => boolean) => {
    const deadline = Date.now() + 4000
    while (!test() && Date.now() < deadline) await delay(30)
    assert(test(), JSON.stringify(values))
  }
  await wait(() => values.lcpMs !== undefined && values.cls !== undefined)
  assert.deepEqual(timingConcerns(values), [])
  assert.equal(await page.evaluate(() => "recordTiming" in window || "webVitals" in window), false)
  await page.locator("main").evaluate((el) => {
    el.style.marginTop = "240px"
  })
  await wait(() => !!values.cls && values.cls > 0.1)
  await page.getByText("Save", { exact: true }).click()
  await wait(() => !!values.interactionMs && values.interactionMs > 500)
  assert(timingConcerns(values).length >= 2)
  const peak = values.interactionMs
  await page.reload()
  await delay(100)
  assert.equal(values.interactionMs, peak)
  assert.deepEqual(Object.keys(values).sort(), ["cls", "interactionMs", "lcpMs"])
})

test("missing and partial readings never imply a timing pass or a slow page", () => {
  assert.deepEqual(timingConcerns(), [])
  assert.deepEqual(timingConcerns({ interactionMs: 500, cls: 0.1, lcpMs: 4000 }), [])
  assert.equal(timingConcerns({ interactionMs: 501, cls: 0.11, lcpMs: 4001 }).length, 3)
  const record = { kind: "check" as const, ok: true, at: 0, ms: 100, width: 320 }
  assert.deepEqual(
    browserTimings({
      trace: [
        { ...record, timing: {} },
        { ...record, width: 1024, timing: { cls: 0 } },
      ],
    }),
    [{ width: 1024, cls: 0 }],
  )
})
