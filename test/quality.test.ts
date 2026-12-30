import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { init, runPath, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { measures } from "../src/metrics.ts"
import { handoff, markdown, handoffSchema } from "../src/handoff.ts"
import { report } from "../src/report.ts"
import { coverage } from "../src/results.ts"
import { journeyOverview } from "../src/overview.ts"
init()

test("a recording checks an intermediate screen independently of the requested outcome", async (t) => {
  const app = createServer((req, res) => {
    if (req.url?.startsWith("/unavailable")) {
      res.writeHead(503).end("private-response")
      return
    }
    res.setHeader("Content-type", "text/html")
    res.end(`<!doctype html><html lang="en"><title>Editor</title>
      <button id="open">Edit</button>
      <section hidden id="edit">
        <button id="finish">Save</button>
        <div id="ready" hidden>Ready</div>
        <div style="width: 900px"><button><span aria-hidden="true">×</span></button></div>
      </section>
      <p id="status">Ready</p>
      <script>
        const panel = document.getElementById("edit")
        document.getElementById("open").onclick = async () => {
          panel.hidden = false
          await fetch("/unavailable?key=private-query")
          document.getElementById("ready").hidden = false
          throw new Error("private-exception")
        }
        document.getElementById("finish").onclick = () => {
          panel.hidden = true
          document.getElementById("status").innerText = "Saved"
        }
      </script>`)
  })
  app.listen(0, "127.0.0.1")
  await once(app, "listening")
  t.after(() => {
    app.close()
  })
  const addr = app.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  saveConfig(configSchema.parse({ environments: { editor: { url, screenshots: true, widths: [390] } } }))
  async function check(text: string, edit: boolean) {
    const p = await plan({
      target: "editor",
      goal: "Check editor status",
      usePi: false,
      recording: {
        actions: [
          ...(edit
            ? [
                { op: "click", selector: "#open" },
                { op: "wait", selector: "#ready" },
                { op: "click", selector: "#finish" },
              ]
            : []),
          { op: "checkpoint", id: "names", state: "text", selector: "#status", text },
        ],
        checkpoints: [
          { id: "names", title: "Editor status", expected: text, requirement: "Check editor status" },
        ],
      },
    })
    return start(p).done
  }
  const r = await check("Saved", true)
  assert.deepEqual(r.coverage, { reached: 1, required: 1, missing: [] })
  assert.equal(r.verdict, "review")
  const stats = measures(r)
  assert.equal(stats.behavior, "pass")
  assert.equal(stats.usage.calls, 0)
  assert.equal(stats.actions, 4)
  assert(stats.quality && stats.quality.samples >= 2)
  assert.equal(stats.quality.missed, 0)
  assert.equal(journeyOverview(r)?.passed, 1)
  assert.equal(journeyOverview(r)?.headline, "3 quality findings to review")
  const issues = r.rows.filter((row) => row.quality)
  assert.deepEqual(
    issues.map((row) => row.id),
    ["layout", "names", "health"],
  )
  assert(issues.every((row) => row.check === "quality" && row.status === "review"))
  assert.equal(issues[1]?.regions?.length, 1)
  assert.equal(issues[0]?.regions, undefined)
  assert.equal(issues[2]?.regions, undefined)
  assert.equal(r.rows.find((row) => row.check === "recording")?.regions?.length, 1)
  assert.match(issues[1]!.actual, /1 button/)
  assert.match(issues[1]!.actual, /After “Click/)
  assert(issues[0]?.evidence && issues[0]?.evidence === issues[1]?.evidence)
  assert.notEqual(issues[0]?.evidence, r.rows.find((row) => row.check === "recording")?.evidence)
  assert.match(issues[2]!.actual, /1 uncaught exception/)
  assert.match(issues[2]!.actual, /GET returned HTTP 503 at step 1 .*Click/)
  assert.deepEqual(issues[2]!.network, [
    { method: "GET", resource: "data", status: 503, origin: "entry", step: 1 },
  ])
  assert.doesNotMatch(JSON.stringify(r), /private-(response|query|exception)/)
  const b = handoffSchema.parse(JSON.parse(readFileSync(join(runPath(r.id), "findings.json"), "utf8")))
  assert.deepEqual(b, handoff(r))
  assert.deepEqual(
    b.findings.find((g) => g.key === "quality/health")?.observations[0]?.network,
    issues[2]!.network,
  )
  assert.deepEqual(
    b.findings.find((g) => g.key === "quality/names")?.observations[0]?.evidence?.regions,
    issues[1]?.regions,
  )
  assert.equal(b.quality?.behavior, "pass")
  assert.equal(b.browserTimings?.[0]?.width, 390)
  assert.deepEqual(b.browserTimings, stats.browserTimings)
  assert.match(markdown(b), /Browser timings in this test/)
  assert.deepEqual(
    b.quality?.refs,
    b.findings.flatMap((f) => f.observations.map((o) => o.ref)),
  )
  assert.equal(b.criteria?.length, 1)
  assert.match(markdown(b), /Requested behavior · \*\*Passed\*\*/)
  assert.match(report(r), /3 quality findings to review/)
  assert.equal(report(r).split("Check editor status”").length - 1, 1)
  const failed = await check("Unexpected", true)
  assert.equal(failed.verdict, "fail")
  assert.equal(measures(failed).behavior, "fail")
  assert.equal(journeyOverview(failed)?.passed, 0)
  assert.equal(handoff(failed).quality?.refs.length, 3)
  const clean = await check("Ready", false)
  assert.equal(clean.verdict, "pass")
  assert.equal(journeyOverview(clean)?.headline, "No quality issues flagged")
  assert.deepEqual(handoff(clean).quality?.refs, [])
  const missed = await check("Unexpected", false)
  assert.equal(journeyOverview(missed)?.headline, "No additional quality findings")
})

test("a stable intercepted click area points at both controls on the same screenshot", async () => {
  const result = await start(
    await plan({
      target: "sample",
      goal: "Inspect the title field",
      widths: [390],
      usePi: false,
      recording: {
        actions: [{ op: "checkpoint", selector: "#title", id: "draft", state: "visible" }],
        checkpoints: [{ id: "draft", title: "Draft title", expected: "The title field is visible." }],
      },
    }),
  ).done
  const finding = result.rows.find((r) => r.check === "quality" && r.id === "overlap")
  assert(finding?.evidence)
  assert.equal(finding.regions?.length, 2)
  assert.match(finding.actual, /intercepted \d+ of \d+ pointer samples/)
  assert.equal(result.verdict, "review")
})

test("overlap evidence distinguishes an inset shortcut from a covered center without clicking", async (t) => {
  let mode = "inset"
  let clicks = 0
  const site = createServer((req, res) => {
    if (req.url === "/clicked") clicks++
    res.setHeader("Content-type", "text/html")
    const left = mode === "clipped" ? 150 : mode === "center" || mode === "pinpoint" ? 120 : 220
    const small = mode === "pinpoint" || mode === "corner"
    const nested = mode === "menu" ? '<span role="menuitem" tabindex="0">PrivateMenuItem</span>' : ""
    res.end(`<!doctype html><html lang="en"><title>Equipment</title>
      <style>[role=button],button {position:absolute;top:40px;height:80px;width:300px;left:${mode === "clipped" ? -110 : 10}px}
      span {position:absolute;left:110px;top:20px;width:80px;height:40px}
      button {left:${left}px;width:85px;${small ? "top:68px;height:24px" : "height:46px"}}</style>
      <h1>Equipment</h1><div role="button">PrivateBoardLabel${nested}</div><button>PrivateDriveLabel</button>
      <script>document.addEventListener("click",()=>fetch("/clicked"))</script>`)
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const addr = site.address()
  assert(addr && typeof addr !== "string")
  saveConfig(configSchema.parse({ environments: { equipment: { url: "http://127.0.0.1:" + addr.port + "/", screenshots: true } } }))
  const p = await plan({
    target: "equipment", goal: "The heading is present", widths: [390], usePi: false,
    recording: {
      actions: [{ op: "checkpoint", selector: "h1", id: "heading", state: "visible" }],
      checkpoints: [{ id: "heading", title: "Heading", expected: "The heading is visible." }],
    },
  })
  for (mode of ["inset", "center", "clipped", "corner", "menu", "pinpoint"]) {
    const result = await start(p).done
    const findings = handoff(result).findings
    assert.equal(clicks, 0)
    const observation = findings.find((f) => f.key === "quality/overlap")?.observations[0]
    if (mode === "corner") {
      // One edge sample can be a rounding effect.
      assert.equal(observation, undefined)
      continue
    }
    assert.equal(observation?.status, "review")
    assert.equal(observation.evidence?.regions?.length, 2)
    assert.doesNotMatch(JSON.stringify(observation), /PrivateBoardLabel|PrivateDriveLabel|PrivateMenuItem/)
    assert.match(observation.advice!, /intentional/)
    if (mode === "inset") {
      assert.match(observation.actual, /right edge.*center remained reachable/)
      assert.match(observation.advice!, /\(274, 52\).*\(274, 80\).*390 × 800/)
    } else if (mode === "center" || mode === "pinpoint") {
      assert.match(observation.actual, /center was covered/)
      assert.match(observation.advice!, /\(160, 80\)/)
      if (mode === "pinpoint") assert.match(observation.actual, /1 of 9 pointer samples/)
    } else assert.doesNotMatch(observation.actual, /center/)
    if (mode === "menu") {
      const child = findings.find((f) => f.key === "quality/nested-action")?.observations[0]
      assert.match(child!.actual, /center of a button targets a menu item/)
      assert.doesNotMatch(JSON.stringify(child), /PrivateMenuItem/)
    }
  }
})

test("a planned total needs complete arithmetic evidence and exposes the operands in the handoff", async (t) => {
  let wrong = true
  const site = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    res.end(`<!doctype html><html lang="en"><title>Materials</title><ul>
    <li>Red <span>€0.10</span></li><li>Green <span>€0.20</span></li>
    </ul><p>Total <strong>${wrong ? "€0.31" : "€0.30"}</strong></p></html>`)
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const server = site.address()
  assert(server && typeof server !== "string")
  saveConfig(
    configSchema.parse({
      environments: { materials: { url: "http://127.0.0.1:" + server.port, screenshots: true } },
    }),
  )
  const check = {
    id: "total",
    title: "Total",
    expected: "The total equals the sum.",
    condition: "price-sum" as const,
  }
  const action = {
    op: "checkpoint" as const,
    id: "total",
    selector: "strong",
    state: "price-sum" as const,
    linePrices: "li span",
  }
  const request = (a: object) => ({
    target: "materials",
    screenshots: true,
    widths: [390],
    goal: "Compare the material costs with the total.",
    recording: { actions: [a], checkpoints: [check] },
  })
  await assert.rejects(
    plan(request({ ...action, state: "price", linePrices: undefined })),
    /total and its line prices/,
  )
  await assert.rejects(plan(request({ ...action, linePrices: [3, 5] })), /recording/)
  const p = await plan(request(action))
  const original = await start(p).done
  assert.equal(original.verdict, "fail")
  assert.equal(original.coverage.reached, 1)
  const doc = handoff(original)
  assert(handoffSchema.safeParse(doc).success)
  assert.deepEqual(doc.findings.find((f) => f.key === "recording/total")?.observations[0]?.sumProof, {
    lines: ["0.10", "0.20"],
    sum: "0.30",
    displayed: "0.31",
    currency: "EUR",
  })
  assert.match(markdown(doc), /0\.10 \+ 0\.20 = 0\.30 EUR/)
  const missing = structuredClone(original)
  const row = missing.rows.find((r) => r.id === "total")!
  row.status = "pass"
  assert.equal(coverage(missing).reached, 0, "a wrong total cannot be asserted as a pass")
  row.sumProof!.sum = "0.31"
  assert.equal(coverage(missing).reached, 0, "the displayed total cannot serve as its own calculation")
  delete row.sumProof
  assert.equal(coverage(missing).reached, 0)
  wrong = false
  const fixed = await start(p).done
  assert.equal(fixed.coverage.reached, 1)
  assert.equal(fixed.rows.find((r) => r.id === "total")?.status, "pass")
  assert.equal(fixed.rows.find((r) => r.id === "total")?.regions?.length, 3)
})
