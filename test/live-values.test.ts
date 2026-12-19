import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { init } from "../src/local.ts"
import { agentPlanSchema, recordingSchema } from "../src/model.ts"
import { type LiveRule } from "../src/actions.ts"
import { plan, resolve, frozen } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { launch } from "../src/browser.ts"
import { LiveReadings } from "../src/live-values.ts"
import { Observation } from "../src/observation.ts"
import { compare, measures } from "../src/metrics.ts"
import { coverage } from "../src/results.ts"
import { handoff } from "../src/handoff.ts"
import { serve } from "../src/server.ts"
init()

function point(id: string, live: LiveRule) {
  return { id, title: "Check " + id, expected: "Compare the requested state", live }
}
const baseline = point("before", { op: "read-integer" })
const later = point("after", { op: "integer-change", against: "before", delta: 1 })
const checkpoints = [
  baseline,
  point("list", { op: "read-count" }),
  point("title", { op: "read-text" }),
  point("notice", { op: "read-text" }),
  later,
  point("extra", { op: "count-change", against: "list", delta: 1 }),
  point("kept", { op: "same-text", against: "title" }),
  point("updated", { op: "changed-text", against: "notice" }),
]
const live = (id: string, selector: string) => ({ op: "live" as const, id, selector })
const recording = {
  actions: [
    live("before", "#size"),
    live("list", "li"),
    live("title", "h1"),
    live("notice", "#notice"),
    { op: "click", selector: "button" },
    live("after", "#size"),
    live("extra", "li"),
    live("kept", "h1"),
    live("updated", "#notice"),
  ],
  checkpoints,
}
test("a relative comparison requires the right earlier reading and an explicit live measurement", async () => {
  const accepts = (points: unknown[]) =>
    agentPlanSchema.safeParse({ checkpoints: points, strategy: "Read and compare", steps: ["Add one item"] })
      .success
  assert(accepts(checkpoints))
  assert(accepts([baseline, later]))
  for (const points of [
    [later, baseline],
    [point("before", { op: "read-text" }), later],
    [baseline, point("after", { op: "integer-change", against: "before" })],
    [point("before", { op: "read-integer", delta: 3 }), later],
    [baseline, { ...later, condition: "reversed-responses" }],
    [baseline, { ...later, read: { op: "exists", source: "entry" } }],
    [baseline, point("after", { op: "integer-change", against: "before", delta: 0.1 })],
  ])
    assert(!accepts(points))
  assert(recordingSchema.safeParse(recording).success)
  await assert.rejects(
    plan({
      target: "https://mock.invalid/",
      goal: "Count",
      recording: {
        ...recording,
        actions: [
          { op: "checkpoint", id: "before", selector: "#size", state: "visible" },
          ...recording.actions.slice(1),
        ],
      },
    }),
    /live action/,
  )
})

test("fresh readings survive changing data, catch independent regressions and link evidence at the same width", async (t) => {
  let calls = 0
  let broken = true
  const site = createServer((request, res) => {
    if (request.url !== "/") {
      res.writeHead(204).end()
      return
    }
    const n = ++calls + 4
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    res.end(`<!doctype html><html lang="en"><title>List</title>
      <style>body{font:18px system-ui}button{padding:10px}</style>
      <main>
        <h1>List ${n}</h1>
        <output id="size">Entries: ${n}</output>
        <ul>${Array.from({ length: n }, (_, i) => "<li>Item " + (i + 1) + "</li>").join("")}<li hidden>Ignored</li></ul>
        <button>Add</button><p id="notice">Ready</p>
      </main>
      <script>document.querySelector("button").onclick=()=>{
        document.querySelector("#size").textContent="Entries: ${n + (broken ? 2 : 1)}"
        document.querySelector("ul").append(Object.assign(document.createElement("li"),{textContent:"Extra"}))
        document.querySelector("h1").textContent="List  ${broken ? "changed" : n}"
        document.querySelector("#notice").textContent="Saved"
      }</script></html>`)
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  const p = await plan({
    target: "http://127.0.0.1:" + addr.port,
    goal: "Add one and keep the title",
    widths: [320, 1152],
    screenshots: true,
    recording,
  })
  const original = await start(p).done
  assert.equal(original.verdict, "fail")
  assert.equal(original.coverage.reached, 16)
  assert.deepEqual(
    original.rows
      .filter((o) => o.status === "fail")
      .map((o) => o.id)
      .sort(),
    ["after", "after", "kept", "kept"],
  )
  const small = original.rows.find((o) => o.id === "after" && o.width === 320)!
  assert.match(small.actual, /went from 5 to 7/)
  assert(small.regions?.length)
  assert.equal(small.live?.against, "before")
  const packet = handoff(original)
  assert(
    packet.findings.some((g) => g.observations.some((o) => o.live?.against === "before" && o.width === 320)),
  )
  assert.equal(
    coverage({ ...original, rows: original.rows.map((o) => (o === small ? { ...o, live: undefined } : o)) })
      .reached,
    15,
  )
  assert.equal(
    coverage({ ...original, rows: original.rows.filter((o) => o.id !== "before" || o.width !== 320) })
      .reached,
    14,
  )
  broken = false
  const again = await start(replay(original.id), { previous: original.id }).done
  assert.equal(again.verdict, "pass")
  assert.equal(measures(again).usage.calls, 0)
  assert.equal(calls, 4)
  assert.match(again.rows.find((o) => o.id === "after" && o.width === 320)!.actual, /went from 7 to 8/)
  assert.deepEqual(
    compare(original, again).recheck?.items.map((c) => c.change),
    Array(4).fill("nowPassing"),
  )
  assert.equal((await plan(frozen(p))).request.recording?.checkpoints[4]?.live?.against, "before")
  const wrong = {
    ...again,
    rows: again.rows.map((o) => (o.id === "after" ? { ...o, live: { ...o.live!, delta: 2 } } : o)),
  }
  assert.equal(compare(original, wrong).recheck?.items.filter((c) => c.change === "unverified").length, 2)
  const app = await serve(0)
  const browser = await launch()
  t.after(async () => {
    await browser.close()
    await app.close()
  })
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } })
  page.setDefaultTimeout(5800)
  await page.goto(app.url + "/#runs/" + original.id + "/" + encodeURIComponent("recording/after@1152"))
  const link = page.getByRole("link", { name: /Check before.*1152 px/ })
  await link.click()
  await page.locator(".finding.expanded").getByText("The starting number was 6.", { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  assert.equal(calls, 4)
})

test("do not guess a number, compare a blank list with itself, or carry a baseline into a new session", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const env = resolve("https://example.invalid/")
  env.profile.masks = [".masked"]
  const view = new Observation(page, env, (s) => s)
  await page.setContent(
    '<p id="n" style="min-height:1em">13</p><p class="masked">Hidden</p><p id="s">Original</p><input value="8">',
  )
  const values = new LiveReadings()
  const check = (id: string, selector: string, rule: LiveRule) =>
    values.check(view, live(id, selector), rule, (s) => s)
  await check("before", "#n", baseline.live)
  await assert.rejects(
    check("premature", "p#n", { op: "integer-change", against: "before", delta: 0 }),
    /without an intervening action/,
  )
  values.advanced()
  assert.equal(
    (await check("same", "#n", { op: "integer-change", against: "before", delta: 0 })).status,
    "pass",
  )
  await page.locator("#n").evaluate((n) => (n.textContent = "−5"))
  assert.equal(
    (await check("negative", "#n", { op: "integer-change", against: "before", delta: -18 })).status,
    "pass",
  )
  for (const ambiguous of [
    "€8",
    "1.99",
    "1,002",
    "12 of 14",
    "10:43",
    "1e4",
    "",
    "8-10",
    "9007199254740999",
  ]) {
    await page.locator("#n").evaluate((n, v) => (n.textContent = v), ambiguous)
    await assert.rejects(check("not-n", "#n", baseline.live), /whole number/)
  }
  await assert.rejects(check("raw", ".masked", { op: "read-text" }), /masked/)
  await assert.rejects(
    values.check(view, live("hidden", "#s"), { op: "read-text" }, (s) => s.replace("Original", "[private]")),
    /protected data/,
  )
  await assert.rejects(check("input", "input", { op: "read-text" }), /masked/)
  await assert.rejects(check("value", 'p:has-text("Original")', { op: "read-text" }), /stable locator/)
  await assert.rejects(check("whole", "body", { op: "read-text" }), /single/)
  await check("none", "ul li", { op: "read-count" })
  await assert.rejects(
    check("still-none", "ul li", { op: "count-change", against: "none", delta: 0 }),
    /never matched/,
  )
  await assert.rejects(
    new LiveReadings().check(view, live("after", "#n"), later.live, (s) => s),
    /baseline first/,
  )
})
