import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer, type RequestListener } from "node:http"
import { test, type TestContext } from "node:test"
import { contractBinding, observeContract, suggestChecks } from "../src/contract.ts"
import { compareDocument } from "../src/document-checks.ts"
import { readSchema } from "../src/evidence-spec.ts"
import { config, configPath, init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { serve } from "../src/server.ts"

init()
const ctx = { clean: (s: string) => s, resolveField: () => undefined }
const lines = (doc: unknown) =>
  suggestChecks(doc).suggestions.map((s) => (s.list === undefined ? "" : s.list + "[]") + s.field + " " + s.expects)
function outcomes(from: unknown, later: unknown) {
  return suggestChecks(from).suggestions.flatMap((s) =>
    s.checks.map((c) => {
      try {
        return compareDocument(later, c, ctx).ok
      } catch {
        return undefined
      }
    }),
  )
}
const catalog = {
  items: [
    { id: 1, name: "ValueCanary", price: { amount: 5, currency: "EUR" }, note: null, tags: ["a"] },
    { id: 2, name: "Other", price: { amount: 5.5, currency: "EUR" }, note: "x", tags: [] },
  ],
  total: 2,
  next: null,
}

test("suggests types and presence, including nested fields and nulls", () => {
  const result = suggestChecks(catalog)
  assert.deepEqual(lines(catalog), [
    " Object",
    "/items List",
    "/total Number",
    "/next Present",
    "/items[] Object",
    "/items[]/id Number",
    "/items[]/name Text",
    "/items[]/price Object",
    "/items[]/note Present",
    "/items[]/tags List",
    "/items[]/price/amount Number",
    "/items[]/price/currency Text",
  ])
  const at = (field: string) => result.suggestions.find((s) => s.field === field)!
  assert.equal(at("/next").recommended, false)
  assert.match(at("/note").evidence, /Text in 1 item and null in 1/)
  assert.deepEqual(at("/note").checks.map((c) => c.op), ["exists"])
  assert.deepEqual(at("/id").checks.map((c) => c.op), ["exists", "type"])
  assert.match(result.notes.join(), /list sits inside list items/)
  assert.doesNotMatch(JSON.stringify(result), /ValueCanary|EUR|5\.5/)
  for (const s of result.suggestions) for (const c of s.checks) readSchema.parse({ source: "entry", ...c })
})

test("suggested rules pass on new values and fail on a changed structure", () => {
  assert(outcomes(catalog, catalog).every((ok) => ok === true))
  const next = structuredClone(catalog)
  next.items.push({ id: 9, name: "", price: { amount: 0, currency: "" }, note: null, tags: [] })
  assert(outcomes(catalog, next).every((ok) => ok === true))
  const broken: ((doc: any) => void)[] = [
    (d) => delete d.items[1].id,
    (d) => (d.items[1].id = "2"),
    (d) => (d.items[0].price = null),
    (d) => delete d.items[0].price.amount,
    (d) => (d.items[1] = null),
    (d) => (d.items = {}),
    (d) => delete d.total,
    (d) => delete d.next,
  ]
  for (const change of broken) {
    const doc = structuredClone(catalog)
    change(doc)
    assert(outcomes(catalog, doc).includes(false), change.toString())
  }
})

test("keeps lookup keys, generated names and private names out of every suggestion", () => {
  const person = { id: 1, name: "x" }
  const cases: unknown[] = [
    { status: "ok", total: 1, users: { alice: person, bob: person } },
    { status: "ok", total: 1, balances: { alice: 1, bob: 2 } },
    { status: "ok", total: 1, alice: 1, bob: 2 },
    { status: "ok", total: 1, alice: person, bob: person },
    { alice: [person], bob: [person] },
    { james: [person], alexis: [person] },
    { alice: { score: 1 } },
    { items: [{ id: 1, scores: { alice: 1, bob: 2 } }, { id: 2, scores: { alice: 1, bob: 2 } }] },
    { items: [{ alice: 1, bob: 2 }, { alice: 1, bob: 2 }] },
    { id: 1, name: "x", "alice@example.test": 1, "alice bob": 2, "alice/bob": 3 },
    { id: 1, name: "x", alice2024: true, "9f1c2d3e-0000-4000-8000-000000000001": 1, deadbeefcafe: "x" },
    { id: 1, name: "x", aliceToken: "a", alice_password: "b", apiKeyAlice: 1, "alice-email": "", aliceSSN: 1 },
  ]
  for (const doc of cases) {
    const result = suggestChecks(doc)
    assert.doesNotMatch(JSON.stringify(result), /alice|bob|james|alexis|9f1c|deadbeef/i, JSON.stringify(doc))
    assert(result.notes.length, JSON.stringify(doc))
  }
  const proto = JSON.parse('{"id":1,"name":"x","__proto__":{"id":1},"constructor":2}')
  assert.deepEqual(lines(proto), [" Object", "/id Number", "/name Text"])
})

test("does not guess from empty, optional, mixed or unsupported structure", () => {
  assert.deepEqual(lines(null), [])
  assert.deepEqual(lines("text"), [" Text"])
  assert.deepEqual(lines([]), [" List"])
  assert.match(suggestChecks([]).suggestions[0]!.evidence, /Empty list/)
  assert.deepEqual(lines([1, "a"]), [" List"])
  assert.match(suggestChecks([1, "a"]).notes.join(), /mixed/)
  assert.deepEqual(lines([{ id: 1 }, null]), [" List"])
  assert.deepEqual(lines([1, 2.5]), [" List", "[] Number"])
  assert.deepEqual(lines([{ id: 1, name: "a" }, { id: 2 }]), [" List", "[] Object", "[]/id Number"])
  assert.match(suggestChecks([{ id: 1, name: "a" }, { id: 2 }]).notes.join(), /may be optional/)
  assert.deepEqual(lines([{ id: 1 }, { id: "2" }]), [" List", "[] Object", "[]/id Present"])
  const single = suggestChecks({ items: [{ id: 1 }] }).suggestions.at(-1)!
  assert.equal(single.recommended, false)
  assert.match(single.evidence, /only item/)
  // The runner treats an overflowing number as unreadable.
  const huge = suggestChecks(JSON.parse('{"id":1,"total":1e999}'))
  assert.equal(huge.suggestions.length, 2)
  assert.match(huge.notes.join(), /cannot check/)
})

test("stays small on wide, deep and large documents", () => {
  let deep: unknown = 1
  for (let i = 0; i < 3000; i++) deep = { data: deep }
  assert.equal(suggestChecks(deep).suggestions.length, 5)
  assert.match(suggestChecks(deep).notes.join(), /too deeply/)
  const wide = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [
      String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + ((i / 26) | 0)) + "_count",
      i,
    ]),
  )
  const short = suggestChecks(wide)
  assert.equal(short.suggestions.length, 20)
  assert.match(short.notes.join(), /more fields than/)
  const many = Object.fromEntries(Array.from({ length: 30000 }, (_, i) => ["k" + i, i]))
  assert.deepEqual(lines(many), [" Object"])
  const start = performance.now()
  suggestChecks(Array.from({ length: 300000 }, () => ({})))
  suggestChecks(Array.from({ length: 40000 }, (_, id) => ({ id, name: "a" })))
  assert(performance.now() - start < 4000)
})

async function host(t: TestContext, name: string, handler: RequestListener, source = {}) {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    assert(!req.headers.cookie && !req.headers.authorization)
    handler(req, res)
  })
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  const url = "http://127.0.0.1:" + (site.address() as { port: number }).port + "/home"
  saveConfig(
    configSchema.parse({
      environments: {
        [name]: {
          url,
          sources: {
            feed: { kind: "http", title: "Feed", path: "/feed", ...source },
            disk: { kind: "file", title: "Disk", file: "/nonexistent/data.json", format: "json" },
          },
        },
      },
    }),
  )
  const choice = { target: name, source: "feed" }
  const read = (signal = AbortSignal.timeout(9000)) =>
    observeContract({ ...choice, ...contractBinding(choice) }, signal)
  return { calls, choice, read }
}
const reply =
  (body: string, status = 200, type = "application/json"): RequestListener =>
  (_, res) =>
    res.writeHead(status, { "Content-Type": type, Location: "/elsewhere" }).end(body)

test("reads one registered endpoint and rejects anything else without contact", async (t) => {
  const { calls, choice, read } = await host(t, "reader", reply(JSON.stringify(catalog)))
  const before = readFileSync(configPath, "utf8")
  const binding = contractBinding(choice)
  assert.deepEqual(calls, [])
  for (const wrong of [
    { source: "disk" },
    { source: "absent" },
    { source: "constructor" },
    { target: "absent" },
    { target: "sample" },
    { source: "http://127.0.0.1/" },
    { url: "http://127.0.0.1/" },
    { revision: "0".repeat(64) },
  ])
    await assert.rejects(observeContract({ ...choice, ...binding, ...wrong }, AbortSignal.timeout(9000)))
  assert.deepEqual(calls, [])
  const result = await read()
  assert.deepEqual(calls, ["GET /feed"])
  assert.equal(result.suggestions[0]!.checks[0]!.value, "application/json")
  assert.doesNotMatch(JSON.stringify(result), /ValueCanary|127\.0\.0\.1|\/feed/)
  assert.equal(readFileSync(configPath, "utf8"), before)
})

test("explains unusable responses without quoting them", async (t) => {
  let answer = reply("")
  const { calls, read } = await host(t, "unusable", (req, res) => answer(req, res))
  const cases: [RequestListener, RegExp][] = [
    [reply('{"id":"BodyCanary"}', 503), /HTTP 503/],
    [reply('{"id":"BodyCanary"}', 302), /HTTP 302/],
    [reply("BodyCanary", 200, "text/html"), /did not return JSON/],
    [reply("{BodyCanary"), /valid UTF-8 JSON/],
    [reply('{"BodyCanary":1,"BodyCanary":2}'), /repeated a field/],
    [reply('"' + "BodyCanary".repeat(110000) + '"'), /1 MiB/],
  ]
  for (const [handler, expected] of cases) {
    answer = handler
    await assert.rejects(read(), (e: Error) => expected.test(e.message) && !/BodyCanary/.test(e.message))
  }
  assert.equal(calls.length, cases.length)
  assert(calls.every((c) => c === "GET /feed"))
  answer = reply('{"id":1}', 200, "application/vnd.canary+json")
  const other = await read()
  assert(!other.suggestions.some((s) => s.id === "media-type"))
  assert.doesNotMatch(JSON.stringify(other), /canary/)
})

test("does not contact an endpoint registered as text", async (t) => {
  const { calls, read } = await host(t, "plain", reply("{}"), { format: "text" })
  await assert.rejects(read(), /JSON endpoint/)
  assert.deepEqual(calls, [])
})

test("discards a response when its endpoint changes or disappears during the read", async (t) => {
  let edit = () => {}
  const { read, choice, calls } = await host(t, "moving", (req, res) => {
    edit()
    reply(JSON.stringify(catalog))(req, res)
  })
  const change = (update: (env: ReturnType<typeof config>["environments"][string]) => void) => () => {
    const cfg = config()
    update(cfg.environments.moving!)
    saveConfig(cfg)
  }
  // An unrelated setting does not affect the endpoint identity.
  edit = change((env) => (env.description = "Edited"))
  await read()
  edit = change((env) => ((env.sources!.feed as { path: string }).path = "/other"))
  await assert.rejects(read(), /changed while/)
  edit = change((env) => delete env.sources!.feed)
  await assert.rejects(read(), /changed while/)
  assert.deepEqual(calls, ["GET /feed", "GET /feed", "GET /other"])
  assert.throws(() => contractBinding(choice), /registered HTTP endpoint/)
})

test("the local server guards the read and stops it when the page leaves", async (t) => {
  let closed: (() => void) | undefined
  const gone = new Promise<void>((resolve) => (closed = resolve))
  const { calls, choice } = await host(t, "guarded", (_, res) => void res.once("close", () => closed!()))
  const ui = await serve(0)
  t.after(() => ui.close())
  const html = await (await fetch(ui.url)).text()
  const key = html.match(/name="qa-key" content="([^"]+)"/)![1]!
  const post = (body: unknown, headers: Record<string, string>, signal?: AbortSignal) =>
    fetch(ui.url + "/api/contract/suggest", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    })
  const body = { ...choice, ...contractBinding(choice) }
  assert.equal((await post(body, { Origin: ui.url })).status, 403)
  assert.equal((await post(body, { Origin: "http://evil.invalid", "X-QA-Key": key })).status, 403)
  assert.equal((await fetch(ui.url + "/api/contract/suggest", { headers: { "X-QA-Key": key } })).status, 404)
  assert.deepEqual(calls, [])
  const leave = new AbortController()
  const pending = post(body, { Origin: ui.url, "X-QA-Key": key }, leave.signal)
  while (!calls.length) await new Promise((r) => setTimeout(r, 10))
  leave.abort()
  await assert.rejects(pending)
  await gone
  assert.deepEqual(calls, ["GET /feed"])
})
