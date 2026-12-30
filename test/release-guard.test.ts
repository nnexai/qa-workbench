import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, type IncomingMessage, type RequestListener } from "node:http"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import {
  prepareRelease,
  releasePlanSchema,
  releaseSampleSchema,
  releaseSchema,
  sampleRelease,
  type ReleasePlan,
} from "../src/verify/release-guard.ts"

init()
const target = "staging"
const canary = "PrivateCanary"
const request = { source: "build", path: "/build/id", expected: "4.12.2" }
const build = { kind: "http", title: "Build info", path: "/build.json" }

function set(url: string, sources: Record<string, unknown> = { build }) {
  saveConfig(configSchema.parse({ environments: { [target]: { url, sources } } }))
}
async function host(t: TestContext, handle: RequestListener) {
  const calls: IncomingMessage[] = []
  const site = createServer((req, res) => {
    calls.push(req)
    handle(req, res)
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const loc = site.address()
  assert(loc && typeof loc !== "string")
  return { url: "http://127.0.0.1:" + loc.port, calls }
}
async function sample(plan: ReleasePlan, signal?: AbortSignal) {
  const result = releaseSampleSchema.parse(await sampleRelease(target, plan, signal))
  assert.doesNotMatch(JSON.stringify(result), /PrivateCanary|127\.0\.0\.1|build\.json/)
  return result
}

test("release requests accept public ids and scalar pointers only", () => {
  for (const expected of ["4.12.2", "482", "a".repeat(40), "release/2026.12", "sha256:" + "b".repeat(64)])
    assert(releaseSchema.safeParse({ ...request, expected }).success, expected)
  for (const expected of ["", "4.12 2", "4.12.2\n", "https://example.com", "ghp_abcdef", "x".repeat(129), 482, null])
    assert(!releaseSchema.safeParse({ ...request, expected }).success, String(expected))
  for (const path of ["/build/id", "/a~1b/x~0y", "/0/id"])
    assert(releaseSchema.safeParse({ ...request, path }).success, path)
  for (const path of ["", "build/id", "#/build", "/a~2b", "/a~", "/a\nb", "/__proto__/id", "/" + "x".repeat(350)])
    assert(!releaseSchema.safeParse({ ...request, path }).success, path)
  assert(!releaseSchema.safeParse({ ...request, url: "https://example.com" }).success)
  assert(!releaseSchema.safeParse({ ...request, source: "https://example.com" }).success)
})

test("a preview is serializable and makes no request, then each sample reads once as a guest", async (t) => {
  let id: unknown = "4.12.2"
  const { url, calls } = await host(t, (_req, res) => {
    res.setHeader("Content-Type", "application/vnd.build+json; charset=utf-8")
    res.setHeader("Set-Cookie", "session=" + canary)
    res.end(JSON.stringify({ build: { id }, secret: canary }))
  })
  set(url)
  const plan = prepareRelease(target, request)
  assert.deepEqual(releasePlanSchema.parse(JSON.parse(JSON.stringify(plan))), plan)
  assert.deepEqual(Object.keys(plan).sort(), ["binding", "expected", "path", "source"])
  assert.deepEqual(prepareRelease(target, request), plan)
  assert.equal(calls.length, 0)

  const before = await sample(plan)
  assert.equal(before.status, "match")
  assert.equal(before.http, 200)
  assert.equal(typeof before.ms, "number")
  id = canary
  assert.equal((await sample(plan)).status, "mismatch")
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.method, "GET")
    assert.equal(call.url, "/build.json")
    assert.equal(call.headers.cookie, undefined)
    assert.equal(call.headers.authorization, undefined)
  }

  const numeric = prepareRelease(target, { ...request, expected: "482" })
  id = 482
  assert.equal((await sample(numeric)).status, "match")
  id = "0482"
  assert.equal((await sample(numeric)).status, "mismatch")
  for (const value of [482.5, 2 ** 53, true, null, [482], { id: 482 }, undefined]) {
    id = value
    assert.equal((await sample(numeric)).status, "unavailable", String(value))
  }
})

test("the target URL can be a release source unless it has a query", async (t) => {
  const { url, calls } = await host(t, (_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end('[{"a/b":7}]')
  })
  const entry = { source: "entry", path: "/0/a~1b", expected: "7" }
  set(url + "/status", {})
  assert.equal((await sample(prepareRelease(target, entry))).status, "match")
  assert.equal(calls[0]?.url, "/status")
  set(url + "/status?preview=" + canary, {})
  assert.throws(
    () => prepareRelease(target, entry),
    (e: Error) => /query string/.test(e.message) && !e.message.includes(canary),
  )
  assert.equal(calls.length, 1)
})

test("a preview rejects unregistered environments and unsuitable sources", () => {
  const url = "http://127.0.0.1:9"
  // The missing file and adapter also show that rejection precedes any read.
  set(url, {
    build,
    page: { ...build, format: "text" },
    file: { kind: "file", title: "File", file: "/missing/release.json", format: "json" },
    adapter: { kind: "adapter", title: "Adapter", module: "missing.mjs" },
  })
  for (const environment of ["unknown", "sample", "control", "workshop", url, "constructor"])
    assert.throws(() => prepareRelease(environment, request), /configured website environment/)
  assert.throws(() => prepareRelease(target, { ...request, source: "absent" }), /not configured/)
  assert.throws(() => prepareRelease(target, { ...request, source: "page" }), /returns JSON/)
  for (const source of ["file", "adapter"])
    assert.throws(() => prepareRelease(target, { ...request, source }), /HTTP source/)
  set("", { build: { kind: "file", title: "File", file: "/missing/release.json", format: "json" } })
  assert.throws(() => prepareRelease(target, request), /configured website environment/)
})

test("a stale or altered plan never reaches the network", async (t) => {
  const { url, calls } = await host(t, (_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end('{"build":{"id":"4.12.2"}}')
  })
  set(url)
  const plan = prepareRelease(target, request)
  const stale = async (value: ReleasePlan) => {
    const result = await sample(value)
    assert.equal(result.status, "unavailable")
    assert.match(result.reason, /Review a new plan/)
    assert.equal(result.http, undefined)
  }
  await stale({ ...plan, binding: "0".repeat(64) })
  await stale({ ...plan, path: "/other" })
  await stale({ ...plan, extra: canary } as ReleasePlan)
  set(url, { build: { ...build, path: "/other.json" } })
  await stale(plan)
  set(url.replace("127.0.0.1", "localhost"))
  await stale(plan)
  set(url, {})
  await stale(plan)
  saveConfig(
    configSchema.parse({ environments: { [target]: { url, sources: { build } }, other: { url, sources: { build } } } }),
  )
  assert.equal((await sampleRelease("other", plan)).status, "unavailable")
  assert.equal(calls.length, 0)
  assert.equal((await sample(plan)).status, "match")
})

test("unusable responses are unavailable and never expose their content", async (t) => {
  const good = '{"build":{"id":"4.12.2"}}'
  let reply = { status: 200, type: "application/json", body: good }
  const { url, calls } = await host(t, (_req, res) => {
    res.writeHead(reply.status, { "Content-Type": reply.type, Location: "/login?token=" + canary })
    res.end(reply.body)
  })
  // An explicit format must not make a login page or wrong media type acceptable.
  set(url, { build: { ...build, format: "json" } })
  const plan = prepareRelease(target, request)
  const cases: [Partial<typeof reply>, RegExp][] = [
    [{ type: "text/html", body: "<form>" + canary + "</form>" }, /JSON media type/],
    [{ type: "text/plain" }, /JSON media type/],
    [{ body: "<html>" + canary }, /valid JSON/],
    [{ body: '{"build":{"id":"' + canary + '","id":"4.12.2"}}' }, /unique field names/],
    [{ body: '{"build":{}}' }, /field was absent/],
    [{ status: 302 }, /redirected/],
    [{ status: 201 }, /HTTP 200/],
    [{ status: 503, body: canary }, /HTTP 200/],
    [{ body: JSON.stringify(canary.repeat(100_000)) }, /size limits/],
  ]
  for (const [index, [change, reason]] of cases.entries()) {
    reply = { status: 200, type: "application/json", body: good, ...change }
    const result = await sample(plan)
    assert.equal(result.status, "unavailable")
    assert.match(result.reason, reason)
    if (change.status) assert.equal(result.http, change.status)
    // A followed redirect would add a second request.
    assert.equal(calls.length, index + 1)
  }
})

test("connection failures and stops return a clean sample", async (t) => {
  const controller = new AbortController()
  let hang = false
  const { url, calls } = await host(t, (req) => {
    if (hang) controller.abort(new Error(canary))
    else req.socket.destroy()
  })
  set(url)
  const plan = prepareRelease(target, request)
  assert.match((await sample(plan)).reason, /could not be read/)
  hang = true
  const stopped = await sample(plan, controller.signal)
  assert.equal(stopped.status, "unavailable")
  assert.match(stopped.reason, /was stopped/)
  const count = calls.length
  assert.match((await sample(plan, controller.signal)).reason, /was stopped/)
  assert.equal(calls.length, count)
})
