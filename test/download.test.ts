import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { join } from "node:path"
import { readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { setTimeout as delay } from "node:timers/promises"
import { init, runPath, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { guard } from "../src/measure.ts"
import { start, replay } from "../src/run.ts"
import { launch, newTraffic } from "../src/browser.ts"
import { handoff, markdown } from "../src/handoff.ts"
import { reviewPacket } from "../src/lab.ts"
import { changeSummary } from "../src/insights.ts"
import { receiveDownload } from "../src/download.ts"
import { outcome } from "../src/results.ts"

init()
const checks = [
  {
    id: "rows",
    title: "Count",
    expected: "Two rows in the exported list.",
    download: { format: "csv", op: "count", value: 2 },
  },
  {
    id: "visible",
    title: "Visibility",
    expected: "All rows public.",
    download: { format: "csv", op: "equals", value: "public", items: { mode: "all", path: "/visibility" } },
  },
]
function testFile(
  target: string,
  control = "#export",
  checkpoints: object[] = checks,
  actions: object[] = [{ op: "download", id: "rows", selector: control }],
) {
  return {
    target,
    widths: [390],
    goal: "Export the visible list as a CSV.",
    screenshots: true,
    recording: { actions, checkpoints },
  }
}
async function fixture(t: TestContext) {
  const data = {
    payload: "name,visibility\nNorth,public\nHiddenBodyCanary,PrivateCanary\n",
    reads: 0,
    writes: 0,
  }
  const server = createServer((req, res) => {
    if (req.method !== "GET") data.writes++
    if (req.url?.startsWith("/export")) {
      data.reads++
      res.setHeader("Content-Disposition", "attachment; filename=FilenameCanary.csv")
      res.setHeader("Content-Type", "text/csv")
      return res.end(data.payload)
    }
    if (req.url !== "/") {
      res.statusCode = 204
      return res.end()
    }
    res.setHeader("Content-Type", "text/html")
    return res.end(`<!doctype html><html lang="en"><title>Output</title><h1>List</h1>
   <a id="export" href="/export" download>Export table</a>
   <button id="generate">Download selected</button>
   <button id="blocked">Prepare</button>
   <button id="sensitive">Delete all</button>
   <button id="twice">Both</button>
   <script>
    function local(){
      const link=document.createElement("a")
      link.href=URL.createObjectURL(new Blob(['{"items":[{"ready":true}],"extra":"DataCanary"}'],{type:"application/json"}))
      link.download="BrowserCanary.json"
      link.click()
      URL.revokeObjectURL(link.href)
    }
    generate.onclick=local
    blocked.onclick=async()=>{try{await fetch("/save",{method:"POST"})}catch{}local()}
    twice.onclick=()=>{local();local()}
   </script></html>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address === "object")
  return { data, target: "http://127.0.0.1:" + address.port }
}
test("a guest export is one real download per width, shares bounded measurements and rechecks the corrected data", async (t) => {
  const { data, target } = await fixture(t)
  const p = await plan({ ...testFile(target), widths: [390, 1280] })
  const first = await start(p).done
  assert.equal(data.reads, 2)
  assert.equal(first.verdict, "fail")
  assert.deepEqual(first.coverage, { required: 4, reached: 4, missing: [] })
  const [count, scope, desktop] = first.rows
  assert.equal(count!.status, "pass")
  assert.equal(scope!.status, "fail")
  assert.equal(scope!.downloadProof!.items?.example, 2)
  assert.equal(scope!.downloadProof!.hidden, true)
  assert.equal(count!.downloadProof!.snapshot, scope!.downloadProof!.snapshot)
  assert.notEqual(count!.downloadProof!.snapshot, desktop!.downloadProof!.snapshot)
  assert(count!.evidence && count!.regions?.length)
  assert.equal(scope!.evidence, count!.evidence)
  assert.equal(handoff(first).findings[0]!.observations[0]!.download?.format, "csv")
  const report = JSON.stringify(reviewPacket(first.id))
  assert(!report.includes(count!.downloadProof!.snapshot!))
  for (const file of [
    "run.json",
    "summary.json",
    "report.html",
    "events.jsonl",
    "findings.json",
    "brief.md",
  ]) {
    const content = readFileSync(join(runPath(first.id), file), "utf8")
    assert(!/Canary|qa-export-/i.test(content + report + markdown(handoff(first))), file)
  }
  data.payload = "name,visibility\nSouth,public\nNorth,public\n"
  const after = await start(replay(first.id), { previous: first.id }).done
  assert.equal(data.reads, 4)
  assert.equal(after.verdict, "pass")
  assert.equal(changeSummary(after)?.recheck?.items.filter((x) => x.change === "nowPassing").length, 2)
  assert.equal(
    outcome({ ...after, rows: after.rows.map((r) => ({ ...r, downloadProof: undefined })) }),
    "inconclusive",
  )
})
test("separate browser-generated and attachment downloads use separate snapshots and never enable ordinary downloads", async (t) => {
  const { data, target } = await fixture(t)
  const local = {
    id: "local",
    title: "Ready",
    expected: "All entries ready.",
    download: {
      format: "json",
      group: "selected",
      path: "/items",
      op: "equals",
      value: true,
      items: { mode: "all", path: "/ready" },
    },
  }
  const req = testFile(
    target,
    "",
    [...checks, local],
    [
      { op: "download", id: "visible", selector: "#export" },
      { op: "download", id: "local", selector: "#generate" },
    ],
  )
  const run = await start(await plan(req)).done
  const row = run.rows.find((r) => r.id === "local")!
  assert.equal(row.status, "pass")
  assert.equal(row.downloadProof!.group, "selected")
  assert.equal(data.reads, 1)
  assert(!JSON.stringify(run).includes("Canary"))
  assert.notEqual(row.downloadProof!.snapshot, run.rows[0]!.downloadProof!.snapshot)
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ acceptDownloads: false })
  await page.goto(target)
  await assert.rejects(guard(page.locator("#export")), /sensitive/)
  await assert.rejects(guard(page.locator("#sensitive"), { download: true }), /sensitive/)
  const container = mkdtempSync(join(tmpdir(), "download-test-"))
  const previous = process.env.TMPDIR
  process.env.TMPDIR = container
  try {
    const traffic = newTraffic()
    const stop = new AbortController()
    await assert.rejects(
      receiveDownload(
        page,
        traffic,
        "json",
        async () => {
          stop.abort()
        },
        stop.signal,
      ),
      (err) => (err as Error).name === "AbortError",
    )
    assert(!traffic.readOnlyChallenge)
    assert.deepEqual(readdirSync(container), [])
    const good = await receiveDownload(
      page,
      traffic,
      "json",
      () => page.click("#generate"),
      new AbortController().signal,
    )
    assert.equal(good.outcome, "captured")
    assert.deepEqual(readdirSync(container), [])
    const [unrequested] = await Promise.all([
      page.waitForEvent("download", { timeout: 3000 }),
      page.click("#generate"),
    ])
    assert(await unrequested.failure())
    await delay(50)
    assert.deepEqual(readdirSync(container), [])
  } finally {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    rmSync(container, { recursive: true, force: true })
  }
})
test("invalid and oversized exports, blocked writes, ambiguous captures and disallowed workflows supply no proof", async (t) => {
  const { data, target } = await fixture(t)
  saveConfig(
    configSchema.parse({
      environments: { site: { url: target, allowModels: true, agentWritePaths: ["/save"] } },
    }),
  )
  for (const [text, control, reason] of [
    ["name,name\nA,B\n", "#export", "invalid"],
    ["a".repeat(1_048_577), "#export", "oversize"],
    ["", "#blocked", "blocked"],
    ["", "#twice", "ambiguous"],
  ] as const) {
    data.payload = text
    const run = await start(await plan(testFile("site", control))).done
    assert.notEqual(run.verdict, "pass")
    assert.equal(run.coverage.reached, 0)
    assert.equal(
      run.rows.find((r) => r.downloadProof)?.downloadProof?.outcome,
      reason,
      JSON.stringify(run.rows.map((r) => r.actual)),
    )
  }
  assert.equal(data.writes, 0)
  await assert.rejects(plan(testFile("sample")), /guest browser/)
  await assert.rejects(
    plan(
      testFile(target, "", checks, [
        { op: "checkpoint", id: "rows", role: "heading", state: "visible" },
        { op: "checkpoint", id: "visible", role: "heading", state: "visible" },
      ]),
    ),
    /download action/,
  )
  await assert.rejects(
    plan(
      testFile(target, "#export", [{ ...checks[0]!, download: { format: "csv", op: "status", value: 200 } }]),
    ),
    /no HTTP status/,
  )
  await assert.rejects(
    plan(
      testFile(target, "#export", [
        checks[0]!,
        { ...checks[1]!, download: { format: "json", op: "exists" } },
      ]),
    ),
    /one format/,
  )
  const source = await start(await plan(testFile(target, "#sensitive"))).done
  assert.equal(source.verdict, "inconclusive")
  assert.match(source.rows[0]!.actual, /sensitive/)
})
