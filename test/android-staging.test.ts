import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, request, type IncomingHttpHeaders, type RequestListener } from "node:http"
import { test, type TestContext } from "node:test"
import { join } from "node:path"
import { existsSync, rmSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { cleanupPlan, oweCleanup, pendingCleanups, retryCleanup } from "../src/android/staging-cleanup.ts"
import { bindStaging, checkStaging } from "../src/android/staging.ts"
import { stagedJourney, type DeviceGateway } from "../src/android/staging-run.ts"
import { completeTraffic, firstDevicePort } from "../src/android/staging-spec.ts"
import { config, dataDir, init, read, saveConfig, write } from "../src/local.ts"
import { configSchema } from "../src/model.ts"

init()
type Call = { path: string; method: string; headers: IncomingHttpHeaders }
async function service(t: TestContext, handle: RequestListener) {
  const calls: Call[] = []
  const server = createServer((req, res) => {
    calls.push({ path: req.url!, method: req.method!, headers: req.headers })
    handle(req, res)
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  return { origin: "http://127.0.0.1:" + addr.port, calls }
}

function site(url: string, extra = {}) {
  saveConfig(configSchema.parse({ environments: {
    test: { url, agentCommitPaths: ["/orders", "/release"], readPaths: ["/lookup"], ...extra },
  } }))
}
const get = { path: "/catalog", method: "GET" }
const change = { path: "/orders", method: "POST", body: "json", fields: ["label"] }
const verify = { path: "/state", pointer: "/orders", equals: 1 }
const cleanup = { path: "/release", verify: { ...verify, equals: 0 } }
function select(routes: unknown[] = [get], extra = {}) {
  return bindStaging({ environment: "test", staging: { format: "qa.android.staging/v1", routes, ...extra } })
}
const passed = { observations: [{ index: 0, title: "Complete", status: "pass" as const, reason: "Done." }] }
const busy = () => {}
const order = { method: "POST", body: '{"label":"synthetic-private-value"}' }

function visit(gate: DeviceGateway, path: string,
  { method = "GET", headers = {}, body, port = 0 }: { method?: string; headers?: Record<string, string>; body?: string; port?: number } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const call = request({
      socketPath: join(gate.directory, String(port)), method, path, agent: false,
      headers: { Host: "127.0.0.1:" + (firstDevicePort + port), "Content-Type": "application/json", ...headers },
    }, (res) => {
      let text = ""
      res.on("data", (chunk) => { text += chunk })
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text }))
      res.on("error", reject)
    })
    call.on("error", reject)
    call.end(body)
  })
}

test("Android staging binds literal paths, counts, destinations and privileges to one environment", () => {
  const url = "https://demo.example"
  site(url, { agentWritePaths: ["/actions/"], commitOrigins: ["https://auth.example"],
    resources: ["https://cdn.example"], readPaths: ["/lookup", "/orders"] })
  assert.equal(select().requiresCommit, false)
  const many = Array.from({ length: 32 }, (_, i) => "parameter" + i + "a".repeat(48))
  assert.throws(() => select(Array.from({ length: 40 }, (_, i) => ({
    path: "/screen/" + i, method: "GET", query: many,
  }))), /Invalid Android staging policy/)
  assert.equal(select([{ path: "/lookup", method: "POST" }]).requiresCommit, false)
  for (const route of [change, { ...change, path: "/actions/add" }, { ...change, origin: "https://auth.example" }]) {
    assert.throws(() => select([route]), /cleanup/)
    assert.equal(select([route], { cleanup }).requiresCommit, true)
  }
  assert.equal(select([{ ...get, origin: "https://cdn.example" }]).requiresCommit, false)
  assert.throws(() => select([{ ...change, origin: "https://cdn.example" }], { cleanup }))
  for (const path of ["/orders/other", "/orders?x", "/orders/../orders", "//orders", "/orders%2fother", "/actions"])
    assert.throws(() => select([{ ...change, path }], { cleanup }))
  assert.throws(() => select([get], { screenshots: true }), /screenshots/)
  assert.throws(() => select([get, get]), /once/)
  assert.throws(() => select([{ ...get, origin: "https://other.example" }]))
  const pin = select()
  site(url)
  assert.throws(() => checkStaging(pin), /changed/)
  site("http://demo.example")
  assert.throws(() => select(), /HTTPS/)
})

test("only reviewed requests reach staging and no request values appear in its receipt", async (t) => {
  const { calls, origin } = await service(t, (_req, res) => {
    res.setHeader("Set-Cookie", "hidden=value")
    res.end("data")
  })
  site(origin)
  let location = ""
  const result = await stagedJourney(select([{ ...get, query: ["id"] }]), false, async (gate) => {
    location = gate.directory
    assert.equal(gate.screenshots, false)
    const headers = { Cookie: "hidden=value", "X-QA-Run-Id": "supplied", "X-Other": "no" }
    for (const path of ["/catalog/other", "/catalog?next=123", "/catalog?id=1&id=2", "/../catalog"])
      assert.equal((await visit(gate, path)).status, 403)
    assert.equal((await visit(gate, "/catalog", order)).status, 403)
    const one = await visit(gate, "/catalog?id=synthetic-private-value", { headers })
    assert.equal(one.status, 200)
    assert.equal(one.text, "data")
    assert.equal(one.headers["set-cookie"], undefined)
    assert.equal((await visit(gate, "/catalog")).status, 403)
    return passed
  }, busy)
  const proof = result.staging!
  assert.equal(existsSync(location), false)
  assert.equal(proof.blocked, 6)
  assert.equal(completeTraffic(proof), false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.headers.cookie, undefined)
  assert.equal(calls[0]!.headers["x-other"], undefined)
  assert.equal(calls[0]!.headers["x-qa-run-id"], proof.run)
  assert.doesNotMatch(JSON.stringify(proof), /synthetic-private-value|hidden=value/)
})

test("a redirect stays on reviewed device ports and the next origin needs its own grant", async (t) => {
  const next = await service(t, (_req, res) => res.end("ok"))
  let remote = next.origin
  const siteA = await service(t, (_req, res) => {
    res.writeHead(302, { Location: remote + "/continue?state=synthetic-private-value" })
    res.end()
  })
  site(siteA.origin, { resources: [remote] })
  const pin = select([get, { origin: remote, method: "GET", path: "/continue", query: ["state"] }])
  const result = await stagedJourney(pin, false, async (gate) => {
    const { headers, status } = await visit(gate, "/catalog")
    assert.equal(status, 302)
    assert.equal(headers.location, "http://127.0.0.1:18767/continue?state=synthetic-private-value")
    assert.equal(next.calls.length, 0)
    assert.equal((await visit(gate, "/continue?state=synthetic-private-value", { port: 1 })).text, "ok")
    return passed
  }, busy)
  assert.equal(result.error, undefined)
  assert.equal(completeTraffic(result.staging!), true)
  assert.equal(next.calls[0]!.headers["x-qa-run-id"], undefined)
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private-value/)
  remote = "https://unregistered.example"
  const denied = await stagedJourney(pin, false, async (gate) => {
    assert.equal((await visit(gate, "/catalog")).status, 502)
    return passed
  }, busy)
  assert.equal(denied.error, undefined)
  assert.equal(denied.staging!.errors, 1)
  assert.equal(next.calls.length, 1)
})

test("reviewed writes verify the backend, then release on success, failed checks, cancellation and driver exceptions", async (t) => {
  let orders = 0
  const { calls, origin } = await service(t, (req, res) => {
    if (req.url === "/orders") orders++
    if (req.url === "/release") orders = 0
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ orders }))
  })
  site(origin)
  const pin = select([change], { verify, cleanup })
  await assert.rejects(stagedJourney(pin, false, async () => passed, busy), /approve/)
  assert.equal(calls.length, 0)
  for (const mode of ["success", "failure", "cancel", "exception"]) {
    calls.length = 0
    const ctrl = new AbortController()
    const result = await stagedJourney(pin, true, async (gate) => {
      assert.equal((await visit(gate, "/orders", order)).status, 200)
      if (mode === "cancel") ctrl.abort()
      if (mode === "exception") throw new Error("private diagnostic")
      if (mode === "failure") return { observations: [{ ...passed.observations[0]!, status: "fail" }] }
      return passed
    }, busy, ctrl.signal)
    const proof = result.staging!
    assert.equal(orders, 0)
    assert.equal(proof.cleanup, "verified")
    assert.equal(proof.verification, mode === "success" ? "matched" : "not run")
    assert.deepEqual(calls.map((r) => r.path), ["/orders", ...(mode === "success" ? ["/state"] : []), "/release", "/state"])
    assert.ok(calls.every(({ headers }) => headers["x-qa-run-id"] === proof.run))
    assert.doesNotMatch(JSON.stringify(result), /synthetic-private-value|private diagnostic/)
    assert.deepEqual(pendingCleanups().outstanding, [])
  }
})

test("an unconfirmed release survives for an explicit, stamped cleanup without repeating the app", async (t) => {
  let remaining = 1
  const { calls, origin } = await service(t, (_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ orders: remaining }))
  })
  site(origin)
  const pin = select([change], { cleanup })
  const result = await stagedJourney(pin, true, async (gate) => {
    await visit(gate, "/orders", order)
    return passed
  }, busy)
  const { run } = result.staging!
  assert.equal(result.staging!.cleanup, "unconfirmed")
  assert.deepEqual(pendingCleanups().outstanding, [{ run, environment: "test", busy: false }])
  const { stamp } = cleanupPlan(run)
  await assert.rejects(retryCleanup(run, "stale"), /Review/)
  const before = config()
  site("https://other.example")
  await assert.rejects(retryCleanup(run, stamp), /changed/)
  site(origin, { agentCommitPaths: ["/orders"] })
  await assert.rejects(retryCleanup(run, stamp), /changed/)
  // An unrelated read policy can change while a release is outstanding.
  site(origin, { readPaths: ["/changed"] })
  assert.throws(() => checkStaging(pin), /changed/)
  assert.equal(cleanupPlan(run).stamp, stamp)
  remaining = 0
  assert.equal((await retryCleanup(run, stamp)).cleanup, "verified")
  assert.deepEqual(calls.map(({ path }) => path), ["/orders", "/release", "/state", "/release", "/state"])
  assert.deepEqual(pendingCleanups().outstanding, [])
  assert.equal(result.staging!.cleanup, "unconfirmed")
  saveConfig(before)
})

test("a recycled process ID no longer owns a pending cleanup, and a live owner cannot be interrupted", () => {
  site("https://demo.example")
  const run = randomUUID()
  const pin = select([change], { cleanup })
  oweCleanup(pin, run)
  const path = join(dataDir, "android", "cleanup", run + ".json")
  try {
    const record = read(path)
    assert.throws(() => cleanupPlan(run), /still running/)
    write(path, { ...record, owner: undefined })
    assert.throws(() => cleanupPlan(run), /still running/)
    if (process.platform === "linux") {
      write(path, { ...record, owner: process.pid + "/1/" + randomUUID() })
      assert.equal(cleanupPlan(run).run, run)
    }
  } finally { rmSync(path) }
})

test("releasing an in-flight reservation still works after an unrelated permission is removed", async (t) => {
  const { origin, calls } = await service(t, (_req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end('{"orders":0}')
  })
  site(origin)
  const pin = select([change], { cleanup })
  const result = await stagedJourney(pin, true, async (gate) => {
    await visit(gate, "/orders", order)
    site(origin, { agentCommitPaths: ["/release"], readPaths: [] })
    assert.throws(() => checkStaging(pin), /changed/)
    return { observations: [], error: "APK stopped" }
  }, busy)
  assert.equal(result.staging!.cleanup, "verified")
  assert.deepEqual(calls.map(({ path }) => path), ["/orders", "/release", "/state"])
  assert.deepEqual(pendingCleanups().outstanding, [])
})
