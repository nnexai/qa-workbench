import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, type RequestListener } from "node:http"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs"
import { config, init, adapterDir, configDir, runPath, saveConfig } from "../src/local.ts"
import { configSchema, type Run } from "../src/model.ts"
import { frozen, plan, resolve } from "../src/plan.ts"
import { readSource } from "../src/source-registry.ts"
import { compareDocument } from "../src/document-checks.ts"
import { downloadSchema, readSchema } from "../src/evidence-spec.ts"
import { active, start, replay, promote, cancel } from "../src/run.ts"
import { changeSummary } from "../src/insights.ts"
import { handoff, markdown } from "../src/handoff.ts"
import { saveData } from "../src/setup.ts"
import { responseGoal } from "../src/request.ts"

init()
const target = "trial"
const csv = join(configDir, "private-survey.csv")
const json = join(configDir, "private-data.json")
const moduleFile = join(adapterDir, "probe.mjs")
function set(env: unknown) {
  saveConfig(configSchema.parse({ environments: { [target]: env } }))
}
function runFiles(r: Run) {
  return [
    "run.json",
    "summary.json",
    "report.html",
    "findings.json",
    "brief.md",
    "metrics.json",
    "events.jsonl",
  ]
    .map((f) => readFileSync(join(runPath(r.id), f), "utf8"))
    .join("\n")
}

test("source-only tests read CSV and JSON once, require no Chrome, and remeasure rather than replaying a value", async (t) => {
  const previous = process.env.CHROME
  process.env.CHROME = "/no-chrome-here"
  t.after(() => {
    if (previous === undefined) delete process.env.CHROME
    else process.env.CHROME = previous
  })
  writeFileSync(csv, 'label,count\r\n"Sun, Moon",01\r\n"North\nshore",02\r\n')
  const state = (n: number) =>
    writeFileSync(
      json,
      JSON.stringify({ result: n, "a/b": { "x~y": null }, secret: "PrivateCanary", other: "LocalCanary" }),
    )
  state(0)
  set({
    sources: {
      table: { title: "Report", kind: "file", file: csv, format: "csv", showValues: true },
      state: { title: "Status", kind: "file", file: json, format: "json", showValues: true },
    },
  })
  saveData({ target, info: { title: "Expected marker" }, value: "LocalCanary" })
  const req = {
    target,
    goal: "Check the values in both reports.",
    widths: [320, 1280],
    probes: [
      { id: "count", title: "Data rows", read: { source: "table", op: "count", value: 2 } },
      {
        id: "label",
        title: "Quoted field",
        read: { source: "table", op: "equals", path: "/0/label", value: "Sun, Moon" },
      },
      {
        id: "number",
        title: "Padded quantity",
        read: { source: "table", op: "equals", path: "/1/count", value: "02" },
      },
      {
        id: "result",
        title: "At least one result",
        read: { source: "state", op: "at-least", path: "/result", value: 1 },
      },
      {
        id: "null",
        title: "JSON pointer escaping",
        read: { source: "state", op: "equals", path: "/a~1b/x~0y", value: null },
      },
      {
        id: "private",
        title: "Hidden secret",
        read: { source: "state", op: "equals", path: "/secret", value: "Expected" },
      },
      {
        id: "saved",
        title: "Saved test data",
        read: { source: "state", op: "equals", path: "/other", from: "expected-marker" },
      },
    ],
  }
  const p = await plan(req)
  assert.deepEqual(p.widths, [])
  assert.equal(p.checks.length, 1)
  assert.equal(p.checks[0]?.scope, "run")
  assert.equal((await plan(frozen(p))).revision, p.revision)
  assert.doesNotMatch(
    JSON.stringify([p, resolve(target).env]),
    /private-data|private-survey|PrivateCanary|LocalCanary/,
  )
  const r = await start(p).done
  assert.equal(r.verdict, "fail")
  assert.deepEqual(r.coverage, { required: 7, reached: 7, missing: [] })
  assert.equal(r.browser, undefined)
  assert.deepEqual(r.dataUsed, ["expected-marker"])
  assert(r.rows.every((o) => o.width === undefined && o.proof?.snapshot && o.source === "source"))
  assert.equal(new Set(r.rows.map((o) => o.proof?.snapshot)).size, 2)
  assert.equal(r.trace?.filter((s) => s.kind === "check").length, 2)
  assert(!r.rows.some((o) => o.status !== "pass" && o.id !== "result" && o.id !== "private"))
  assert.match(r.rows.find((o) => o.id === "result")!.actual, /\b0\b/)
  const brief = handoff(r)
  assert.equal(brief.criteria?.find((c) => c.id === "result")?.results[0]?.ref, "sources/result@run")
  assert.match(markdown(brief), /Once per run/)
  assert.doesNotMatch(
    runFiles(r),
    /private-data|private-survey|PrivateCanary|LocalCanary|@undefined|undefined ?px|\b0 ?px/,
  )
  state(1)
  const next = await start(replay(r.id), { previous: r.id }).done
  assert.equal(next.rows.find((o) => o.id === "result")!.status, "pass")
  assert.notEqual(next.rows[0]?.proof?.snapshot, r.rows[0]?.proof?.snapshot)
  assert.deepEqual(
    changeSummary(next)?.recheck?.items.map((i) => i.change),
    ["stillFailing", "nowPassing"],
  )
  assert.doesNotMatch(markdown(handoff(next)), /undefined|0 px/)
  const cfg = config()
  cfg.environments[target]!.sources!.extra = { kind: "file", title: "Other", format: "json", file: json }
  saveConfig(cfg)
  assert.equal(replay(r.id).revision, p.revision)
  cfg.environments[target]!.sources!.state!.showValues = false
  saveConfig(cfg)
  assert.throws(() => replay(r.id), /changed/)
})

test("bad input cannot manufacture a pass or disclose local file contents", async () => {
  const link = join(configDir, "indirect.json")
  writeFileSync(json, '{"nested":true,"id":"DoNotShareThis"}')
  symlinkSync(json, link)
  writeFileSync(csv, "name,name\nPrivateCanary,other\n")
  const big = join(configDir, "large.txt")
  writeFileSync(big, Buffer.alloc(1048577))
  set({
    sources: {
      indirect: { kind: "file", file: link, title: "Indirect", format: "json" },
      duplicate: { kind: "file", file: csv, title: "Bad header", format: "csv" },
      missing: { kind: "file", file: join(configDir, "does-not-exist"), title: "Missing", format: "json" },
      known: { kind: "file", file: json, title: "Known", format: "json" },
      large: { kind: "file", file: big, title: "Large", format: "text" },
    },
  })
  const base = { target, goal: "Verify inputs." }
  const bad = [
    { source: "unknown", op: "exists" },
    { source: "known", op: "equals" },
    { source: "large", op: "exists", path: "/field" },
    { source: "known", op: "status", value: 200 },
    { source: "known", op: "content-type", value: "application/json" },
    { source: "known", op: "max-ms", value: 200 },
    { source: "known", op: "max-bytes", value: 500 },
    { source: "known", op: "equals", path: "/constructor", value: 1 },
    { source: "known", op: "contains", value: "" },
    { source: "known", op: "equals", path: "id", value: true },
    { source: "known", op: "missing" },
    { source: "known", op: "count", value: -1 },
    { source: "known", op: "equals", from: "missing" },
    { source: "known", op: "equals", value: 3, after: "invalid" },
    { source: "known", op: "equals", value: 3, file: "outside" },
  ]
  for (const read of bad)
    await assert.rejects(plan({ ...base, probes: [{ id: "bad", title: "Invalid", read }] }))
  const p = await plan({
    ...base,
    probes: [
      ...["indirect", "duplicate", "missing", "large"].map((source) => ({
        id: source,
        title: source,
        read: { source, op: "exists" },
      })),
      {
        id: "nested",
        title: "Wrong parent",
        read: { source: "known", path: "/nested/field", op: "missing" },
      },
      {
        id: "private",
        title: "Private",
        read: { source: "known", path: "/id", op: "contains", value: "DoNot" },
      },
      {
        id: "optional",
        title: "Absent optional field",
        read: { source: "known", path: "/field", op: "missing" },
      },
    ],
  })
  const r = await start(p).done
  assert.equal(r.verdict, "inconclusive")
  assert.equal(r.coverage.missing.length, 5)
  assert(r.coverage.missing.every((ref) => ref.endsWith(" @ run")))
  assert.equal(r.rows.find((o) => o.id === "private")?.status, "pass")
  assert.equal(r.rows.find((o) => o.id === "optional")?.status, "pass")
  assert.equal(r.rows.find((o) => o.id === "private")?.proof?.hidden, true)
  assert.doesNotMatch(
    runFiles(r),
    /DoNotShareThis|PrivateCanary|does-not-exist|source.*indirect\.json|undefined ?px/,
  )
  rmSync(link)
})

test("installed tools return bounded data, receive no prompt or inherited secrets, and are pinned to previewed code", async (t) => {
  const sentinel = "QA_TEST_SECRET_CANARY"
  process.env[sentinel] = "MustStayLocal"
  t.after(() => {
    delete process.env[sentinel]
  })
  const register = {
    target,
    goal: "Check output.",
    probes: [
      { id: "result", title: "Output", read: { source: "helper", path: "/ok", op: "equals", value: true } },
      {
        id: "clean",
        title: "Secret",
        read: { source: "helper", path: "/inherited", op: "equals", value: false },
      },
    ],
  }
  const source = { kind: "adapter" as const, module: "probe.mjs", title: "Local tool", showValues: true }
  set({ sources: { helper: source } })
  writeFileSync(
    moduleFile,
    "console.log(JSON.stringify({ok:true,inherited:!!process.env.QA_TEST_SECRET_CANARY}))",
  )
  const p = await plan(register)
  const r = await start(p).done
  assert.equal(r.verdict, "pass")
  assert.equal(r.rows[0]?.proof?.snapshot, r.rows[1]?.proof?.snapshot)
  assert.doesNotMatch(runFiles(r), /MustStayLocal|probe\.mjs/)
  for (const code of [
    'throw new Error("NotForReports")',
    'console.log("not JSON")',
    'console.log("X".repeat(1100000))',
  ]) {
    writeFileSync(moduleFile, code)
    assert.throws(() => replay(r.id), /changed/)
    const next = await start(await plan(register)).done
    assert.equal(next.verdict, "inconclusive")
    assert.equal(next.coverage.reached, 0)
    assert.doesNotMatch(runFiles(next), /NotForReports|not JSON/)
  }
  writeFileSync(moduleFile, "setInterval(()=>{},1000)")
  const slow = await plan(register)
  const abort = new AbortController()
  const pending = readSource(
    config().environments[target]!,
    source,
    abort.signal,
    slow.checks[0]!.adapters!.helper,
  )
  abort.abort()
  await assert.rejects(pending)
  assert.equal(active(), undefined)
})

async function listen(t: TestContext, handle: RequestListener) {
  const site = createServer(handle)
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const loc = site.address()
  assert(loc && typeof loc !== "string")
  return "http://127.0.0.1:" + loc.port
}

async function host(t: TestContext) {
  const calls: string[] = []
  const cookies: string[] = []
  let enabled = true
  let stored = "List"
  const url = await listen(t, (req, res) => {
    const url = req.url!
    calls.push(url)
    res.setHeader("Cache-Control", "no-store")
    if (url === "/") {
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "sample=BrowserOnly" })
      res.end(`<!doctype html><html lang="en"><title>Preferences</title><main><h1>Preferences</h1>
      <p id="state">${enabled ? "Saved" : "Try again"}</p><p id="other">Info</p></main></html>`)
      return
    }
    cookies.push(req.headers.cookie || "")
    if (url === "/moving") {
      res.writeHead(302, { location: "/other" })
      res.end()
      return
    }
    if (url === "/big") {
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("x".repeat(1048578))
      return
    }
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ view: stored, hidden: "UnusedMarkerCanary" }))
  })
  set({
    url,
    widths: [320, 1280],
    sources: {
      saved: { kind: "http", path: "/saved", title: "Stored preferences", showValues: true },
      second: { kind: "http", path: "/second", title: "Independent" },
      moving: { kind: "http", path: "/moving", title: "Redirection" },
      big: { kind: "http", path: "/big", title: "Oversize" },
    },
  })
  return {
    url,
    calls,
    cookies,
    fix: () => {
      stored = "Grid"
    },
    block: () => {
      enabled = false
    },
  }
}

test("a server contradiction fails even when both viewports pass, and a blocked branch leaves independent work intact", async (t) => {
  const h = await host(t)
  const req = {
    target,
    goal: "Saved preference",
    recording: {
      actions: [{ op: "checkpoint", selector: "#state", state: "text", text: "Saved", id: "saved" }],
      checkpoints: [{ id: "saved", title: "Confirmation", expected: "Saved" }],
    },
    probes: [
      {
        id: "persisted",
        title: "Saved on server",
        read: { source: "saved", path: "/view", op: "equals", value: "Grid", after: "saved" },
      },
      {
        id: "http",
        title: "Successful response",
        read: { source: "saved", op: "status", value: 200, after: "saved" },
      },
      { id: "independent", title: "Other service", read: { source: "second", op: "status", value: 200 } },
    ],
  }
  const p = await plan(req)
  assert.equal((await plan(frozen(p))).revision, p.revision)
  const r = await start(p).done
  assert.equal(r.verdict, "fail")
  assert.equal(r.rows.filter((o) => o.id === "saved" && o.status === "pass").length, 2)
  assert.equal(r.rows.filter((o) => o.id === "persisted" && o.status === "fail").length, 1)
  assert.match(r.rows.find((o) => o.id === "persisted")!.actual, /List/)
  assert.deepEqual(r.coverage, { required: 5, reached: 5, missing: [] })
  assert.equal(h.calls.filter((c) => c === "/saved").length, 1)
  assert(h.cookies.every((c) => !c))
  assert.doesNotMatch(runFiles(r), /BrowserOnly|UnusedMarkerCanary|@undefined|undefined ?px/)
  assert.equal(handoff(r).criteria?.[0]?.results.length, 2)
  assert.equal(handoff(r).criteria?.[1]?.results.length, 1)
  h.fix()
  const again = await start(replay(r.id), { previous: r.id }).done
  assert.equal(again.verdict, "pass")
  assert.equal(h.calls.filter((c) => c === "/saved").length, 2)
  const changed = changeSummary(again)?.recheck
  assert.equal(changed?.items[0]?.change, "nowPassing")
  assert.equal(changed?.items[0]?.afterRef, "sources/persisted@run")
  assert.equal(changed?.items[0]?.width, undefined)
  h.block()
  const blocked = await start(replay(r.id), { previous: r.id }).done
  assert.equal(blocked.verdict, "fail")
  assert.equal(blocked.rows.find((o) => o.id === "persisted")?.proof?.blockedBy, "saved")
  assert.equal(blocked.rows.find((o) => o.id === "independent")?.status, "pass")
  assert.equal(blocked.coverage.missing.length, 2)
  assert.equal(h.calls.filter((c) => c === "/saved").length, 2)
  assert.equal(h.calls.filter((c) => c === "/second").length, 3)
  assert.equal(
    changeSummary(blocked)?.recheck?.items.find((i) => i.beforeRef === "sources/persisted@run")?.change,
    "unverified",
  )
})

test("HTTP assertions are pinned to registered paths or the exact entry, without redirects or authorization", async (t) => {
  const h = await host(t)
  for (const path of [
    "https://example.invalid/",
    "//elsewhere",
    "/path?query=key",
    "/a/../b",
    "/%2e%2e/c",
    "/a\\b",
  ])
    assert.throws(() =>
      configSchema.parse({
        environments: {
          site: { url: h.url, sources: { endpoint: { title: "Invalid", kind: "http", path } } },
        },
      }),
    )
  const p = await plan({
    target: h.url + "/saved",
    goal: "Check status and selection.",
    probes: [
      { id: "status", title: "Returns 200", read: { source: "entry", op: "status", value: 200 } },
      {
        id: "name",
        title: "Initial view",
        read: { source: "entry", path: "/view", op: "equals", value: "List" },
      },
    ],
  })
  assert.deepEqual(h.calls, [])
  const r = await start(p).done
  assert.equal(r.verdict, "pass")
  assert.deepEqual(h.calls, ["/saved"])
  assert.equal(r.rows[1]?.proof?.hidden, true)
  const next = await plan({
    target,
    goal: "Redirect check",
    probes: [
      { id: "redirect", title: "Returns 302", read: { source: "moving", op: "status", value: 302 } },
      { id: "missing", title: "Missing key", read: { source: "moving", op: "missing", path: "/absent" } },
      { id: "oversized", title: "Bounded", read: { source: "big", op: "contains", value: "x" } },
    ],
  })
  const observed = await start(next).done
  assert.equal(observed.verdict, "inconclusive")
  assert.deepEqual(h.calls, ["/saved", "/moving", "/big"])
  assert.equal(observed.rows[0]?.status, "pass")
  assert.match(observed.rows[1]!.actual, /302/)
  assert.match(observed.rows[2]!.actual, /limit/)
  assert(!observed.browser)
})

test("a response-only request uses one exact guest GET, including replay, with no browser fallback", async (t) => {
  const h = await host(t)
  const req = { target: h.url + "/saved", responseOnly: true, goal: responseGoal }
  const p = await plan(req, config(), undefined, { survey: true })
  assert.deepEqual(p.widths, [])
  assert.deepEqual(p.models, {})
  assert.equal(p.screenshots, false)
  assert.equal(p.effect, "inspect")
  assert.equal(p.checks.length, 1)
  assert.deepEqual(h.calls, [])
  const r = await start(p).done
  assert.equal(r.verdict, "pass")
  assert.equal(r.browser, undefined)
  assert.match(r.rows[0]!.actual, /HTTP 200/)
  assert.equal((await start(await plan(frozen(p))).done).verdict, "pass")
  const moved = await start(await plan({ ...req, target: h.url + "/moving" })).done
  assert.equal(moved.verdict, "fail")
  assert.match(moved.rows[0]!.actual, /HTTP 302/)
  assert.deepEqual(h.calls, ["/saved", "/saved", "/moving"])
  assert.deepEqual(h.cookies, ["", "", ""])
  assert.doesNotMatch(runFiles(r), /UnusedMarkerCanary/)
  await assert.rejects(plan({ ...req, goal: "Expect an active view", usePi: false }), /explicit comparisons/)
  await assert.rejects(plan({ ...req, target: "sample" }), /saved website/)
  await assert.rejects(
    plan({
      ...req,
      target,
      probes: [{ id: "wrong", title: "Other", read: { source: "saved", op: "exists" } }],
    }),
    /entry source/,
  )
  await assert.rejects(plan(req, config(), undefined, { allowCommit: true }), /guest GET/)
  for (const incompatible of [
    { account: "owner" },
    { checks: ["smoke"] },
    { widths: [320] },
    { scripts: true },
    { screenshots: true },
    { readPaths: ["/other"] },
  ])
    await assert.rejects(plan({ ...req, ...incompatible }), /guest GET/)
  assert.equal(h.calls.length, 3)
})

test("type checks distinguish null, arrays and numeric strings, including masked witnesses in lists", () => {
  const ctx = { clean: (s: string) => s, resolveField: () => undefined }
  const samples: [unknown, string, string][] = [
    ["12", "string", "number"],
    [5.5, "number", "integer"],
    [0, "integer", "boolean"],
    [false, "boolean", "string"],
    [null, "null", "object"],
    [{}, "object", "array"],
    [[], "array", "object"],
  ]
  for (const [data, correct, wrong] of samples) {
    const type = (value: string) => compareDocument({ data }, { path: "/data", op: "type", value }, ctx)
    assert.equal(type(correct).ok, true)
    assert.equal(type(wrong).ok, false)
  }
  const items = [{ id: 1 }, {}, { id: "ValueCanary" }]
  const check = (mode: "all" | "any" | "none", value: string) =>
    compareDocument({ items }, { path: "/items", items: { mode, path: "/id" }, op: "type", value }, ctx)
  const wrong = check("all", "number")
  assert.equal(wrong.ok, false)
  assert.equal(wrong.items?.matched, 1)
  assert.equal(wrong.items?.example, 3)
  assert.equal(wrong.items?.firstUnreadable, 2)
  assert.equal(wrong.hidden, true)
  assert.match(wrong.actual, /Item 3 had type string/)
  assert.doesNotMatch(JSON.stringify(wrong), /ValueCanary/)
  assert.equal(check("any", "integer").ok, true)
  assert.equal(check("none", "string").ok, false)
  assert.equal(check("none", "null").ok, undefined)
})

test("HTTP assertions take exact media types and whole response budgets only", () => {
  const valid = (read: object) => readSchema.safeParse({ source: "entry", ...read }).success
  for (const value of ["float", "String", null, 2]) assert(!valid({ op: "type", value }))
  for (const value of ["text", "application/*", "*/json", "text/plain; charset=UTF-8", "a/b/c"])
    assert(!valid({ op: "content-type", value }))
  for (const op of ["max-ms", "max-bytes"]) {
    for (const value of [1.5, -1, "300", Number.MAX_SAFE_INTEGER + 1]) assert(!valid({ op, value }))
  }
  for (const op of ["content-type", "max-ms", "max-bytes"]) {
    const read = { op, value: op === "content-type" ? "application/json" : 10 }
    assert(valid(read))
    assert(!valid({ ...read, path: "/data" }))
    assert(!valid({ ...read, items: { mode: "all" } }))
    assert(!downloadSchema.safeParse({ ...read, format: "json" }).success)
  }
})

test("one guest GET measures the final byte, decoded size, media type and nested response contract", async (t) => {
  const body = JSON.stringify({ items: [{ id: 1 }, { id: 2 }], note: "BodyCanary" + "é".repeat(500) })
  const bytes = Buffer.byteLength(body)
  const zipped = gzipSync(body)
  const requests: (string | undefined)[][] = []
  const url = await listen(t, (req, res) => {
    requests.push([req.method, req.url, req.headers.cookie, req.headers.authorization])
    res.writeHead(200, {
      "Content-Type": 'Application/Problem+JSON; charset=utf-8; profile="HeaderCanary,other"',
      "Content-Encoding": "gzip",
      "Content-Length": zipped.length,
    })
    res.write(zipped.subarray(0, 10))
    setTimeout(() => res.end(zipped.subarray(10)), 100)
  })
  const probe = (id: string, op: string, value: string | number) => ({
    id,
    title: id,
    read: { source: "entry", op, value },
  })
  const request = {
    target: url + "/feed",
    goal: "Verify the public feed",
    responseOnly: true,
    usePi: false,
    probes: [
      probe("status", "status", 200),
      probe("media", "content-type", "application/problem+json"),
      probe("time", "max-ms", 8000),
      probe("size", "max-bytes", bytes),
      probe("root", "type", "object"),
      {
        id: "ids",
        title: "Numeric identifiers",
        read: {
          source: "entry",
          path: "/items",
          items: { mode: "all", path: "/id" },
          op: "type",
          value: "integer",
        },
      },
    ],
  }
  const p = await plan(request)
  assert.deepEqual(requests, [])
  const run = await start(p).done
  assert.equal(run.verdict, "pass", JSON.stringify(run.rows))
  assert.equal(run.browser, undefined)
  assert.deepEqual(requests, [["GET", "/feed", undefined, undefined]])
  const proof = run.rows[0]!.proof!
  assert(proof.snapshot && proof.ms! >= 90)
  assert.equal(proof.bytes, bytes)
  assert.equal(run.rows.at(-1)?.proof?.items?.matched, 2)
  for (const { observations } of handoff(run).passed) {
    const read = observations[0]!.proof!
    assert.equal(read.status, 200)
    assert.equal(read.snapshot, proof.snapshot)
    assert.equal(read.ms, proof.ms)
    assert.equal(read.bytes, bytes)
  }
  const controls = [
    probe("wrong-media", "content-type", "application/json"),
    probe("too-slow", "max-ms", 20),
    probe("too-large", "max-bytes", bytes - 1),
    probe("wrong-type", "type", "array"),
  ]
  const failed = await start(await plan({ ...request, probes: controls })).done
  assert.equal(failed.verdict, "fail")
  assert.deepEqual(
    failed.rows.map((r) => r.status),
    ["fail", "fail", "fail", "fail"],
  )
  assert.equal(requests.length, 2)
  assert.equal(failed.rows[0]?.proof?.hidden, true)
  assert.doesNotMatch(runFiles(run) + runFiles(failed), /BodyCanary|HeaderCanary/)
})

test("ambiguous JSON and incomplete transfers cannot prove a contract or a size budget", async (t) => {
  const calls: string[] = []
  const url = await listen(t, (req, res) => {
    calls.push(req.url!)
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/cut") {
      res.write('{"value":"PartialCanary')
      setImmediate(() => res.destroy())
    } else if (req.url === "/unknown")
      res.writeHead(200, { "Content-Encoding": "unknown" }).end("PrivateCanary")
    else if (req.url === "/empty") res.writeHead(204).end()
    else if (req.url === "/duplicate") res.end('{"value":"DuplicateCanary","v\\u0061lue":2}')
    else res.end('{"value":2')
  })
  const names = ["duplicate", "malformed", "cut", "unknown", "empty"]
  set({
    url,
    sources: Object.fromEntries(names.map((name) => [name, { kind: "http", path: "/" + name, title: name }])),
  })
  const p = await plan({
    target,
    goal: "Measure complete responses",
    probes: [
      ...names.slice(0, 2).map((source) => ({
        id: source,
        title: source,
        read: { source, path: "/value", op: "type", value: "integer" },
      })),
      { id: "received", title: "Received", read: { source: "duplicate", op: "status", value: 200 } },
      { id: "partial", title: "Partial size", read: { source: "cut", op: "max-bytes", value: 200 } },
      { id: "elapsed", title: "Partial time", read: { source: "cut", op: "max-ms", value: 8000 } },
      { id: "unknown", title: "Encoded", read: { source: "unknown", op: "max-bytes", value: 1024 } },
      { id: "empty", title: "Empty", read: { source: "empty", op: "max-bytes", value: 0 } },
    ],
  })
  const run = await start(p).done
  assert.equal(run.verdict, "inconclusive")
  assert.equal(run.coverage.reached, 2)
  assert.equal(run.rows[2]?.status, "pass")
  assert.match(run.rows[0]!.actual, /repeated a field/)
  assert.equal(run.rows.at(-1)?.proof?.bytes, 0)
  for (const row of run.rows.slice(3, -1)) {
    assert.equal(row.status, "inconclusive")
    assert.equal(row.proof?.snapshot, undefined)
    assert.equal(row.proof?.bytes, undefined)
    assert.equal(row.proof?.ms, undefined)
  }
  assert.deepEqual(
    calls,
    names.map((name) => "/" + name),
  )
  assert.doesNotMatch(runFiles(run), /PartialCanary|DuplicateCanary|PrivateCanary/)
})

test("stopping a streamed HTTP read leaves no partial evidence or retry", { timeout: 15000 }, async (t) => {
  let calls = 0
  const url = await listen(t, (_, res) => {
    calls++
    res.write("PartialCanary")
    cancel(task.id)
  })
  const task = start(
    await plan({
      target: url,
      goal: "Check response size",
      probes: [{ id: "size", title: "Size", read: { source: "entry", op: "max-bytes", value: 1024 } }],
    }),
  )
  const run = await task.done
  assert.equal(run.verdict, "cancelled")
  assert.equal(run.coverage.reached, 0)
  assert.equal(active(), undefined)
  assert.equal(calls, 1)
  assert.doesNotMatch(runFiles(run), /PartialCanary/)
})

test("completed source-only agent cases become fast deterministic regressions, incomplete data never qualifies", async () => {
  saveConfig(
    configSchema.parse({
      models: { executor: { model: "tests/unused" } },
      environments: {
        [target]: {
          allowModels: true,
          sources: { result: { kind: "file", file: json, format: "json", title: "Result" } },
        },
      },
    }),
  )
  writeFileSync(json, JSON.stringify({ number: 0 }))
  const p = await plan({
    target,
    goal: "Expect one record.",
    usePi: true,
    agentPlan: {
      strategy: "Check the number from the export.",
      steps: ["Read the export."],
      checkpoints: [
        {
          id: "items",
          title: "One record",
          expected: "The export contains one record.",
          read: { source: "result", op: "equals", path: "/number", value: 1 },
        },
      ],
    },
  })
  const observed = await start(p).done
  assert.equal(observed.verdict, "fail")
  await assert.rejects(promote(observed.id, "wrong-width", { width: 390 }), /no browser width/)
  await assert.rejects(promote(observed.id, "wrong-mode", { agent: true }), /browser run/)
  const saved = await promote(observed.id, "fixed-count")
  assert.equal(saved.request.probes?.length, 1)
  assert(!saved.request.usePi && !saved.request.agentPlan && !saved.request.recording)
  writeFileSync(json, JSON.stringify({ number: 1 }))
  const verified = await start(await plan(saved.request), { previous: observed.id }).done
  assert.equal(verified.verdict, "pass")
  assert.deepEqual(verified.plan.models, {})
  assert.equal(verified.browser, undefined)
  assert.equal(changeSummary(verified)?.recheck?.items[0]?.change, "nowPassing")
  rmSync(json)
  const missing = await start(p).done
  assert.equal(missing.verdict, "inconclusive")
  await assert.rejects(promote(missing.id, "not-measured"), /Verify all independent/)
})
