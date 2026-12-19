import "./support.ts"
import { test, type TestContext } from "node:test"
import { once } from "node:events"
import { createServer } from "node:http"
import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { launch } from "../src/browser.ts"
import { init, runPath, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan, frozen } from "../src/plan.ts"
import { changeSummary } from "../src/insights.ts"
import { start, replay } from "../src/run.ts"
import { handoff, markdown } from "../src/handoff.ts"
import { reverseReplies } from "../src/response-order.ts"
import { outcome } from "../src/results.ts"

init()
type Mode =
  "stale" | "fixed" | "cancel" | "ambiguous" | "no-match" | "error" | "other-path" | "write" | "select"
const id = "latest"
const criterion = {
  id,
  title: "Latest choice remains",
  expected: "The newer result stays visible.",
  condition: "reversed-responses",
}
const probe = {
  op: "overlap",
  id,
  label: "Choice",
  first: "blue",
  second: "red",
  result: { selector: "output", state: "text", text: "Result red" },
}
function requirement(target: string, action: object = probe) {
  return {
    target,
    widths: [390],
    goal: "The latest choice wins even if the earlier response arrives late.",
    screenshots: true,
    recording: { actions: [action], checkpoints: [criterion] },
  }
}

async function fixture(t: TestContext) {
  const lab = { mode: "stale" as Mode, reads: [] as string[], writes: 0 }
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1")
    if (req.method !== "GET") lab.writes++
    res.setHeader("cache-control", "no-store")
    if (url.pathname === "/favicon.ico") {
      res.statusCode = 204
      return res.end()
    }
    if (url.pathname !== "/") {
      const value = url.searchParams.get("query") ?? ""
      lab.reads.push(value)
      if (lab.mode === "error" && value === "blue") res.statusCode = 503
      return res.end(value)
    }
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><html lang="en"><title>Read</title>
      <main><h1>Preview</h1><label>Choice ${
        lab.mode === "select"
          ? "<select><option>none</option><option>blue</option><option>red</option></select>"
          : '<input type="search">'
      }</label><output>Result red</output><script>
      const mode=${JSON.stringify(lab.mode)}
      let latest=0,cancel
      document.querySelector("input,select").oninput=async e=>{
        const current=++latest,v=e.target.value
        if(mode==="cancel")cancel?.abort()
        cancel=new AbortController()
        if(mode==="write")fetch("/change",{method:"POST"}).catch(()=>{})
        if(mode==="no-match")return
        const base=mode==="other-path"&&v==="red"?"/other":"/state"
        const query="?query="+encodeURIComponent(v)+"&unused=PrivateQueryCanary"
        if(mode==="ambiguous")fetch("/mirror"+query).catch(()=>{})
        try{
          const text=await (await fetch(base+query,{signal:cancel.signal})).text()
          if(mode==="stale"||current===latest)document.querySelector("output").textContent="Result "+text
        }catch{}
      }
      </script></main></html>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert(addr && typeof addr !== "string")
  return { lab, target: "http://127.0.0.1:" + addr.port }
}

test("a real guest race catches a stale update that two sequential checks miss, then rechecks the corrected handler", async (t) => {
  const { lab, target } = await fixture(t)
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(target)
  for (const value of ["blue", "red"]) {
    await page.getByLabel("Choice").fill(value)
    await page.getByText("Result " + value).waitFor()
  }
  assert.equal(await page.locator("output").textContent(), "Result red")
  lab.reads = []
  const p = await plan(requirement(target))
  const before = await start(p).done
  const finding = before.rows.find((r) => r.id === id)!
  assert.equal(before.verdict, "fail")
  assert.equal(finding.status, "fail")
  assert.equal(finding.order?.outcome, "reordered")
  assert.equal(finding.order?.newerMatched, true)
  assert.equal(
    outcome({ ...before, rows: [{ ...finding, status: "pass", order: undefined }] }),
    "inconclusive",
  )
  assert.equal(
    outcome({
      ...before,
      rows: [{ ...finding, status: "pass", order: { ...finding.order!, secondStatus: 500 } }],
    }),
    "inconclusive",
  )
  assert.equal(finding.order?.firstStatus, 200)
  assert.equal(finding.order?.secondStatus, 200)
  assert(finding.order?.heldMs && finding.order.heldMs > 0)
  assert.deepEqual(lab.reads, ["blue", "red"])
  assert.match(finding.actual, /Result blue/)
  assert(finding.evidence && finding.regions?.length)
  const exported = handoff(before)
  assert.equal(exported.findings[0]?.observations[0]?.order?.outcome, "reordered")
  assert.match(markdown(exported), /Result blue/)
  for (const asset of ["run.json", "findings.json", "brief.md", "events.jsonl"]) {
    assert.doesNotMatch(readFileSync(join(runPath(before.id), asset), "utf8"), /PrivateQueryCanary/)
  }
  lab.mode = "fixed"
  const after = await start(replay(before.id), { previous: before.id }).done
  assert.equal(after.rows.find((r) => r.id === id)?.order?.outcome, "reordered")
  assert.equal(after.verdict, "pass")
  assert.equal(changeSummary(after)?.recheck?.items[0]?.change, "nowPassing")
  assert.deepEqual(lab.reads, ["blue", "red", "blue", "red"])
  lab.mode = "select"
  const selected = await plan(requirement(target, { ...probe, method: "select" }))
  assert.equal((await start(await plan(frozen(selected))).done).verdict, "pass")
})

test(
  "ambiguous, different, cancelled, failed and absent reads never prove the order, even when the expected text is present",
  { timeout: 35000 },
  async (t) => {
    const { lab, target } = await fixture(t)
    const p = await plan({ ...requirement(target), screenshots: false })
    for (const [mode, expected] of [
      ["ambiguous", "ambiguous"],
      ["cancel", "cancelled"],
      ["error", "interrupted"],
      ["no-match", "no-first"],
      ["other-path", "no-second"],
    ] as const) {
      lab.mode = mode
      const run = await start(p).done
      const observed = run.rows.find((r) => r.id === id)
      assert.equal(observed?.order?.outcome, expected, JSON.stringify([mode, observed]))
      assert.equal(observed.status, "inconclusive")
      assert.equal(run.coverage.reached, 0)
      assert.notEqual(run.verdict, "pass")
    }
  },
)

test("timing checks cannot authorize writes, silently downgrade to a simple assertion, or use the input itself as proof", async (t) => {
  const { lab, target } = await fixture(t)
  saveConfig(configSchema.parse({ environments: { site: { url: target, agentWritePaths: ["/change"] } } }))
  lab.mode = "write"
  const run = await start(await plan({ ...requirement("site"), screenshots: false })).done
  assert.equal(lab.writes, 0)
  assert.equal(run.rows.find((r) => r.id === id)?.order?.outcome, "interrupted")
  assert.notEqual(run.verdict, "pass")
  await assert.rejects(
    plan(requirement(target, { op: "checkpoint", id, selector: "output", state: "visible" })),
    /overlap/,
  )
  await assert.rejects(plan(requirement("sample")), /guest browser/)
  const same = await start(
    await plan(requirement(target, { ...probe, result: { label: "Choice", state: "value", text: "red" } })),
  ).done
  assert.equal(same.verdict, "inconclusive")
  assert.match(same.rows[0]!.actual, /separate result/)
})

test("cancelling while a reply is held restores normal networking without replaying the request", async (t) => {
  const { lab, target } = await fixture(t)
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.goto(target)
  const stop = new AbortController()
  const field = page.getByLabel("Choice")
  await assert.rejects(
    reverseReplies(
      page,
      "blue",
      "red",
      async (value) => {
        if (value === "red") {
          stop.abort()
          return
        }
        await field.fill(value)
      },
      stop.signal,
    ),
    (e) => (e as Error).name === "AbortError",
  )
  await delay(50)
  await field.fill("green")
  await page.getByText("Result green").waitFor({ timeout: 2400 })
  assert.deepEqual(lab.reads, ["blue", "green"])
})
