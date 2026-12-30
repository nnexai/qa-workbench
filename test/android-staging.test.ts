import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { connect } from "node:net"
import { createServer, request, Server, type IncomingHttpHeaders, type RequestListener } from "node:http"
import { test, type TestContext } from "node:test"
import { join } from "node:path"
import { existsSync, rmSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { cleanupPlan, oweCleanup, pendingCleanups, retryCleanup } from "../src/android/staging-cleanup.ts"
import { bindStaging, checkStaging } from "../src/android/staging.ts"
import { stagedJourney, type DeviceGateway } from "../src/android/staging-run.ts"
import { completeTraffic, firstDevicePort, stageProblem, stagingProof } from "../src/android/staging-spec.ts"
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

test("the issuer can return the exact device callback the app supplied", async (t) => {
  const callback = "http://127.0.0.1:18766/callback"
  const accepted = callback + "?code=synthetic-code&state=synthetic-state"
  let destination = accepted
  const issuer = await service(t, (_req, res) => {
    res.writeHead(303, { Location: destination })
    res.end()
  })
  const app = await service(t, (_req, res) => res.end("returned"))
  site(app.origin, { resources: [issuer.origin] })
  const pin = select([
    { method: "GET", path: "/authorize", origin: issuer.origin, query: ["redirect_uri"] },
    { method: "GET", path: "/callback", query: ["code", "state"] },
  ])
  const consent = (gate: DeviceGateway) => visit(gate, "/authorize?redirect_uri=" + encodeURIComponent(callback), { port: 1 })
  const ok = await stagedJourney(pin, false, async (gate) => {
    const res = await consent(gate)
    assert.equal(res.status, 303)
    assert.equal(res.headers.location, accepted)
    assert.equal(app.calls.length, 0)
    const target = new URL(res.headers.location)
    assert.equal((await visit(gate, target.pathname + target.search)).text, "returned")
    return passed
  }, busy)
  assert.equal(ok.error, undefined)
  assert.ok(completeTraffic(ok.staging))
  assert.doesNotMatch(JSON.stringify(ok), /synthetic-code|synthetic-state/)
  for (destination of [accepted.replace("18766", "18768"), accepted.replace("callback", "other"),
    accepted + "&extra=1", accepted + "&code=second", accepted + "#fragment"]) {
    const blocked = await stagedJourney(pin, false, async (gate) => {
      assert.equal((await consent(gate)).status, 502)
      return passed
    }, busy)
    assert.equal(blocked.error, undefined)
    assert.equal(blocked.staging.problem?.kind, "redirect")
    assert.ok(!completeTraffic(blocked.staging))
  }
  assert.equal(app.calls.length, 1)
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

const secret = "synthetic-private-value"

test("the first obstacle is one fixed kind with only a reviewed route and status", async (t) => {
  let reached = () => {}
  const { origin, calls } = await service(t, (req, res) => {
    const at = req.url!.split("?")[0]
    if (at === "/hang") {
      setTimeout(() => res.end(), 200)
      return reached()
    }
    if (at === "/reset") return req.socket.destroy()
    if (at === "/large") return res.end(Buffer.alloc(2 * 1024 * 1024 + 1))
    if (at === "/denied") res.statusCode = 401
    if (at === "/away") res.writeHead(302, { Location: "https://other.example/" + secret })
    if (at === "/loose") res.writeHead(303, { Location: "/catalog?" + secret + "=1" })
    if (at === "/invalid") res.writeHead(302, { Location: "http://[" + secret })
    if (at === "/zipped") res.setHeader("Content-Encoding", "gzip")
    res.end(secret)
  })
  site(origin, { readPaths: ["/lookup", "/form"] })
  const paths = ["/hang", "/reset", "/large", "/denied", "/away", "/loose", "/invalid", "/zipped"]
  const pin = select([
    { ...get, query: ["id"] }, { path: "/lookup", method: "POST", body: "json", fields: ["label"], limit: 9 },
    { path: "/form", method: "POST", body: "form", fields: ["label"], bearer: true },
    ...paths.map((path) => ({ path, method: "GET", required: false })),
  ])
  const at = (path: string) => pin.policy.routes.findIndex((r) => r.path === path)
  const run = async (use: (gate: DeviceGateway) => Promise<unknown>) => {
    const { staging } = await stagedJourney(pin, false, async (gate) => { await use(gate); return passed }, busy)
    const proof = stagingProof.parse(JSON.parse(JSON.stringify(staging)))
    assert.deepEqual(proof, staging)
    assert.doesNotMatch(JSON.stringify(proof) + stageProblem(proof), /synthetic|other\.example|Basic/)
    return proof
  }
  const post = { method: "POST", body: order.body }
  const form = { "Content-Type": "application/x-www-form-urlencoded" }
  const refused: [string, Parameters<typeof visit>[2], object, RegExp][] = [
    ["/" + secret, {}, { kind: "route" }, /method and path that are not listed/],
    ["/catalog", post, { kind: "route" }, /not listed/],
    ["/catalog?" + secret + "=1", {}, { kind: "query", route: 0 }, /GET \/catalog had a query key/],
    ["/catalog", { headers: { Authorization: "Bearer " + secret } }, { kind: "authorization", route: 0 }, /does not allow one\. Set bearer/],
    ["/form", { ...post, headers: { ...form, Authorization: "Basic " + secret } }, { kind: "authorization", route: 2 }, /not a valid Bearer/],
    ["/lookup", { ...post, headers: form }, { kind: "body", route: 1 }, /flat JSON fields/],
    ["/lookup", { ...post, body: "{" + secret }, { kind: "body", route: 1 }, /flat JSON/],
    ["/lookup", { ...post, body: '{"' + secret + '":1}' }, { kind: "body", route: 1 }, /flat JSON/],
    ["/lookup", { ...post, body: "x".repeat(65537) }, { kind: "body", route: 1 }, /64 KiB/],
    ["/form", { ...post, headers: form, body: secret + "=1" }, { kind: "body", route: 2 }, /exact form fields/],
    ["/catalog", { headers: { "Transfer-Encoding": "chunked" }, body: secret }, { kind: "request" }, /without chunked/],
    ["/catalog", { headers: { Host: "localhost:18766" } }, { kind: "request" }, /127\.0\.0\.1/],
  ]
  for (const [path, options, problem, text] of refused) {
    const proof = await run(async (gate) => assert.equal((await visit(gate, path, options)).status, 403))
    assert.deepEqual(proof.problem, problem, path)
    assert.deepEqual([proof.blocked, proof.errors], [1, 0])
    assert.match(stageProblem(proof)!, text)
  }
  assert.equal(calls.length, 0)

  const failed: [string, object, RegExp][] = [
    ["/reset", { kind: "transport" }, /no complete response/],
    ["/large", { kind: "response" }, /2 MiB/],
    ["/zipped", { kind: "response" }, /uncompressed/],
    ["/denied", { kind: "status", status: 401 }, /HTTP 401\..*not cookies/],
    ["/away", { kind: "redirect", status: 302 }, /redirect \(HTTP 302\)/],
    ["/loose", { kind: "redirect", status: 303 }, /query keys need a route/],
    ["/invalid", { kind: "redirect", status: 302 }, /redirect/],
  ]
  for (const [path, problem, text] of failed) {
    const proof = await run(async (gate) => assert.equal((await visit(gate, path)).status, 502))
    assert.deepEqual(proof.problem, { ...problem, route: at(path) }, path)
    assert.deepEqual([proof.blocked, proof.errors], [0, 1])
    assert.match(stageProblem(proof)!, text)
  }

  // A TLS or other non-HTTP client never gets as far as a request.
  const raw = await run((gate) => new Promise<void>((resolve) => {
    const socket = connect(join(gate.directory, "0"))
    socket.on("error", () => {}).on("close", () => resolve())
    socket.write(secret + "\r\n\r\n")
  }))
  assert.deepEqual([raw.problem, raw.blocked], [{ kind: "request" }, 1])

  const changed = await run(async (gate) => {
    site(origin)
    assert.equal((await visit(gate, "/catalog")).status, 502)
  })
  assert.deepEqual(changed.problem, { kind: "permissions", route: 0 })
  site(origin, { readPaths: ["/lookup", "/form"] })

  // Dropped connections from closing the gateway are not the app's problem.
  const closing = await run((gate) => new Promise<void>((resolve) => {
    reached = resolve
    visit(gate, "/hang").catch(() => {})
  }))
  assert.equal(closing.errors, 1)
  assert.equal("problem" in closing, false)
})

test("a later obstacle never replaces the first, and a clean run records none", async (t) => {
  const { origin } = await service(t, (_req, res) => res.end("ok"))
  site(origin)
  const pin = select()
  const limited = (await stagedJourney(pin, false, async (gate) => {
    for (const path of ["/catalog", "/catalog", "/other", "/catalog?x=1"]) await visit(gate, path)
    return passed
  }, busy)).staging!
  assert.deepEqual(limited.problem, { kind: "limit", route: 0 })
  assert.equal(limited.blocked, 3)
  assert.match(stageProblem(limited)!, /GET \/catalog was requested more often than its limit of 1/)

  const flood = (await stagedJourney(select([{ ...get, limit: 64 }, { ...get, path: "/more", limit: 64 }, { ...get, path: "/last" }]),
    false, async (gate) => {
      for (let i = 0; i < 129; i++) await visit(gate, i < 64 ? "/catalog" : i < 128 ? "/more" : "/last")
      return passed
    }, busy)).staging!
  assert.deepEqual([flood.problem, flood.blocked], [{ kind: "limit" }, 1])
  assert.match(stageProblem(flood)!, /128 requests per run/)

  const clean = (await stagedJourney(pin, false, async (gate) => { await visit(gate, "/catalog"); return passed }, busy)).staging!
  assert.equal(completeTraffic(clean), true)
  assert.equal("problem" in clean, false)
  assert.equal(stageProblem(clean), undefined)
  // Skipping a required request is not an obstacle at the gateway.
  const idle = (await stagedJourney(pin, false, async () => passed, busy)).staging!
  assert.equal("problem" in idle, false)

  // Older proofs parse unchanged. Anything beyond the fixed shape is refused.
  assert.deepEqual(stagingProof.parse(clean), clean)
  const { problem: _, ...older } = limited
  assert.deepEqual(stagingProof.parse(older), older)
  for (const problem of [
    { kind: "limit", route: 1 }, { kind: "limit", path: "/other" }, { kind: "other" }, { kind: "status", status: 1000 },
  ]) assert.equal(stagingProof.safeParse({ ...limited, problem }).success, false)
  assert.equal(stagingProof.safeParse({ ...clean, problem: { kind: "route" } }).success, false)
})

test("a spare WebView connection that times out before sending any bytes is not a request", async (t) => {
  const { origin } = await service(t, (_req, res) => res.end("ok"))
  site(origin)
  for (const partial of [false, true]) {
    const listeners = t.mock.method(Server.prototype, "listen")
    const attempt = await stagedJourney(select(), false, async (gate) => {
      // Use real Unix connections. Trigger the header timeout now instead of
      // depending on the position of Node's 30-second connection sweep.
      const server = listeners.mock.calls[0]!.this as Server
      listeners.mock.restore()
      const ready = once(server, "connection")
      const spare = connect(join(gate.directory, "0"))
      const [socket] = await ready
      if (partial) {
        const read = once(socket, "data")
        spare.write("GET ")
        await read
      }
      const close = once(spare, "close")
      server.emit("clientError", Object.assign(new Error("timeout"), { code: "ERR_HTTP_REQUEST_TIMEOUT" }), socket)
      await close
      assert.equal((await visit(gate, "/catalog")).status, 200)
      return passed
    }, busy)
    assert.equal(attempt.error, undefined)
    assert.equal(attempt.staging.blocked, partial ? 1 : 0)
    assert.equal(completeTraffic(attempt.staging), !partial)
  }
})

test("a phone that leaves before the response is told apart from a failed site", async (t) => {
  let arrived = () => {}, answer = () => {}
  const { origin } = await service(t, (_req, res) => { answer = () => res.end("ok"); arrived() })
  site(origin)
  const { staging } = await stagedJourney(select(), false, async (gate) => {
    const call = request({ socketPath: join(gate.directory, "0"), path: "/catalog", agent: false,
      headers: { Host: "127.0.0.1:" + firstDevicePort } })
    call.on("error", () => {})
    await new Promise<void>((resolve) => { arrived = resolve; call.end() })
    call.destroy()
    await new Promise((resolve) => setTimeout(resolve, 50))
    answer()
    await new Promise((resolve) => setTimeout(resolve, 100))
    return passed
  }, busy)
  assert.deepEqual([staging!.problem, staging!.errors], [{ kind: "disconnected", route: 0 }, 1])
  assert.match(stageProblem(staging!)!, /closed by the phone/)
})

test("an expected status is one exact 2xx or 4xx, and its absence leaves a policy unchanged", () => {
  site("https://demo.example")
  for (const expectStatus of [200, 299, 400, 409, 499])
    assert.equal(select([{ ...get, expectStatus }]).policy.routes[0]!.expectStatus, expectStatus)
  for (const expectStatus of [100, 199, 300, 302, 399, 500, 503, 409.5, "409", [409], null])
    assert.throws(() => select([{ ...get, expectStatus }]), /Invalid Android staging policy/)
  const plain = select()
  assert.equal("expectStatus" in plain.policy.routes[0]!, false)
  // The binding of a policy from before this field existed.
  assert.equal(JSON.stringify(plain.policy.routes[0]),
    '{"method":"GET","path":"/catalog","query":[],"body":"none","fields":[],"bearer":false,"required":true,"limit":1}')
  const pin = select([{ ...get, expectStatus: 409 }])
  assert.notEqual(pin.binding, plain.binding)
  assert.throws(() => checkStaging({ ...pin, policy: plain.policy }), /changed/)
})

test("an expected rejection reaches the app, completes the journey and still verifies and cleans up", async (t) => {
  let orders = 0
  const { origin, calls } = await service(t, (req, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/state") return res.end(JSON.stringify({ orders }))
    if (req.url === "/release") { orders = 0; return res.end("{}") }
    res.writeHead(req.url === "/orders" ? 409 : req.url === "/session" ? 401 : 403, {
      "Set-Cookie": "hidden=" + secret, "WWW-Authenticate": "Basic realm=" + secret, "X-Reason": secret,
      "Retry-After": "1", Location: "/catalog", "X-Content-Type-Options": "nosniff",
    })
    res.end(JSON.stringify({ reason: secret }))
  })
  site(origin)
  const pin = select([
    { ...change, expectStatus: 409 }, { path: "/session", method: "GET", bearer: true, expectStatus: 401 },
    { path: "/account", method: "GET", expectStatus: 403 },
  ], { verify: { ...verify, equals: 0 }, cleanup })
  await assert.rejects(stagedJourney(pin, false, async () => passed, busy), /approve/)
  const result = await stagedJourney(pin, true, async (gate) => {
    const headers = { Cookie: "hidden=" + secret }
    for (const [path, options, status] of [
      ["/orders", { ...order, headers }, 409],
      ["/session", { headers: { ...headers, Authorization: "Bearer " + secret } }, 401],
      ["/account", { headers }, 403],
    ] as const) {
      const answer = await visit(gate, path, options)
      assert.equal(answer.status, status)
      assert.deepEqual(JSON.parse(answer.text), { reason: secret })
      const { date: _, "content-length": _length, "transfer-encoding": _encoding, ...sent } = answer.headers
      assert.deepEqual(sent, {
        "cache-control": "no-store", connection: "close", "content-type": "application/json", "x-content-type-options": "nosniff",
      })
    }
    return passed
  }, busy)
  const proof = result.staging!
  assert.deepEqual(proof.traffic, Array(3).fill({ received: 1, delivered: 1 }))
  assert.deepEqual([proof.blocked, proof.errors, proof.problem], [0, 0, undefined])
  assert.equal(completeTraffic(proof), true)
  assert.deepEqual([proof.verification, proof.cleanup], ["matched", "verified"])
  assert.ok(calls.every(({ headers }) => headers.cookie === undefined))
  assert.deepEqual(calls.map(({ headers }) => headers.authorization), [undefined, "Bearer " + secret, ...Array(4).fill(undefined)])
  assert.deepEqual(stagingProof.parse(JSON.parse(JSON.stringify(proof))), proof)
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private-value/)
})

test("any other status on that route stops the pass and forwards nothing, including on a later call", async (t) => {
  let answers: number[] = []
  const { origin, calls } = await service(t, (req, res) => {
    if (req.url === "/state" || req.url === "/release") {
      res.setHeader("Content-Type", "application/json")
      return res.end('{"orders":0}')
    }
    res.writeHead(answers.shift()!, { Location: "/next", "Content-Type": "text/plain" })
    res.end(secret)
  })
  site(origin)
  const next = { path: "/next", method: "GET", required: false }
  // The last row in each list differs from the expectation. A reviewed
  // redirect destination does not make a redirect acceptable here.
  for (const [expectStatus, statuses] of [
    [409, [200]], [409, [201]], [409, [410]], [409, [401]], [409, [500]], [409, [302]], [201, [200]], [200, [409]],
    [204, [303]], [409, [409, 200]],
  ] as const) {
    answers = [...statuses]
    calls.length = 0
    const wrong = statuses.at(-1)!
    const pin = select([{ ...change, expectStatus, limit: 2 }, next], { verify: { ...verify, equals: 0 }, cleanup })
    const { staging } = await stagedJourney(pin, true, async (gate) => {
      for (const status of statuses) {
        const answer = await visit(gate, "/orders", order)
        assert.equal(answer.status, status === expectStatus ? status : 502)
        assert.equal(answer.text, status === expectStatus ? secret : "")
        if (status !== expectStatus)
          assert.deepEqual([answer.headers.location, answer.headers["content-type"]], [undefined, undefined])
      }
      return passed
    }, busy)
    const proof = staging!
    assert.deepEqual(proof.problem, { kind: "status", route: 0, status: wrong })
    assert.deepEqual(proof.traffic[0], { received: statuses.length, delivered: statuses.length - 1 })
    assert.deepEqual([proof.errors, completeTraffic(proof), proof.verification, proof.cleanup], [1, false, "not run", "verified"])
    assert.ok(stageProblem(proof)!.includes("POST /orders returned HTTP " + wrong +
      ", but this route expects exactly HTTP " + expectStatus + " on every call."))
    assert.doesNotMatch(JSON.stringify(proof) + stageProblem(proof), /synthetic-private-value/)
    assert.deepEqual(calls.map(({ path }) => path), [...statuses.map(() => "/orders"), "/release", "/state"])
  }
})

test("an expected rejection keeps the response limits and does not change another route", async (t) => {
  const { origin } = await service(t, (req, res) => {
    if (req.url === "/zipped") res.setHeader("Content-Encoding", "gzip")
    res.statusCode = 409
    res.end(req.url === "/large" ? Buffer.alloc(2 * 1024 * 1024 + 1) : secret)
  })
  site(origin)
  const pin = select([
    { ...get, path: "/large", expectStatus: 409, required: false }, { ...get, path: "/zipped", expectStatus: 409, required: false }, get,
  ])
  for (const [path, problem] of [
    ["/large", { kind: "response", route: 0 }], ["/zipped", { kind: "response", route: 1 }],
    ["/catalog", { kind: "status", route: 2, status: 409 }],
  ] as const) {
    const { staging } = await stagedJourney(pin, false, async (gate) => {
      const answer = await visit(gate, path)
      assert.deepEqual([answer.status, answer.text], [502, ""])
      return passed
    }, busy)
    assert.deepEqual(staging!.problem, problem)
    assert.doesNotMatch(stageProblem(staging!)!, /expects exactly/)
  }
})
