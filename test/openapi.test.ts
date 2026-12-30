import { temp } from "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { promisify } from "node:util"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { compareDocument } from "../src/document-checks.ts"
import { caseDir, config, configPath, dataDir, getRun, init, loadCase, removeCase, root, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { contractChecks, Reader } from "../src/openapi-schema.ts"
import { readContract } from "../src/openapi.ts"
import { previewImport, saveImport } from "../src/openapi-import.ts"
import { frozen, plan } from "../src/plan.ts"
import { condition } from "../src/scopes.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"

init()
const file = join(temp, "api.json")
const store = (doc: unknown, path = file) => writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc))
const json = (schema: unknown, media = "application/json") => ({ description: "OK", content: { [media]: { schema } } })
const thing = { type: "object", required: ["id"], properties: { id: { type: "integer" } } }
const get = (extra: object = {}, schema: unknown = thing) => ({ get: { responses: { 200: json(schema) }, ...extra } })
const api = (paths: object, extra: object = {}) => ({ openapi: "3.0.3", info: { title: "T", version: "1" }, paths, ...extra })
const site = (name: string, url = "http://127.0.0.1:9/home", extra: object = {}) =>
  saveConfig(configSchema.parse({ environments: { ...config().environments, [name]: { url, ...extra } } }))
// Compare every file that an import could touch.
const workspace = () => [
  readFileSync(configPath, "utf8"),
  ...readdirSync(caseDir).sort().map((f) => f + readFileSync(join(caseDir, f), "utf8")),
]
function derive(schema: unknown, schemas: object = {}, modern = true, room = 38) {
  const { checks, notes } = contractChecks(new Reader({ components: { schemas } }, modern), schema, room)
  return {
    checks: checks.map((c) => condition({ source: "x", ...c })),
    notes: notes.map((n) => n.reason + (n.fields ? ": " + n.fields.join(" ") : "")),
    accepts: (document: unknown) =>
      checks.map((c) => compareDocument(document, c, { clean: () => "", resolveField: () => undefined }).ok),
  }
}

test("schemas become only the checks that the contract guarantees", () => {
  const schemas = {
    Base: { type: "object", required: ["id"], properties: { id: { type: "integer" } } },
    Pet: {
      allOf: [
        { $ref: "#/components/schemas/Base" },
        {
          type: "object",
          required: ["name", "tag", "owner", "password", "secretNote", "friends", "id"],
          properties: {
            id: { type: "number" },
            name: { type: "string", minLength: 1 },
            tag: { type: ["string", "null"] },
            owner: { anyOf: [{ $ref: "#/components/schemas/Base" }, { type: "null" }] },
            password: { type: "string", writeOnly: true },
            friends: { type: "array", items: { $ref: "#/components/schemas/Pet" } },
            nick: { type: "string" },
          },
        },
      ],
    },
  }
  const pets = derive({ type: "array", items: { $ref: "#/components/schemas/Pet" } }, schemas)
  assert.deepEqual(pets.checks, [
    "The document has type array.",
    "Every item must be of type object.",
    "Every item must include id.",
    // Both schemas apply, so an integer is required.
    "Every item must have id of type integer.",
    "Every item must include name.",
    "Every item must have name of type string.",
    "Every item must include tag.",
    "Every item must include owner.",
    "Every item must include friends.",
    "Every item must have friends of type array.",
  ])
  assert.match(pets.notes.join("\n"), /May be null.*\[\]\/tag \[\]\/owner/)
  assert.match(pets.notes.join("\n"), /minLength: \[\]\/name/)
  assert.doesNotMatch(JSON.stringify(pets), /password|secretNote/)
  const pet = { id: 1, name: "", tag: null, owner: null, friends: [] }
  assert(pets.accepts([pet, { ...pet, tag: "x", owner: { id: 2 } }]).every((ok) => ok === true))
  assert(pets.accepts([pet, { ...pet, name: undefined, id: 1.5 }]).includes(false))
  assert(pets.accepts([{ id: 1 }]).includes(false))
})

test("valid responses never fail for unusual but legal schemas", () => {
  const ref = (name: string) => ({ $ref: "#/components/schemas/" + name })
  const object = (value: unknown, extra: object = {}) => ({ type: "object", required: ["v"], properties: { v: value }, ...extra })
  const schemas = {
    Node: object(ref("Node")),
    Loop: { allOf: [ref("Loop")] },
    Late: { type: "string", writeOnly: true },
    Text: { type: "string" },
  }
  for (const [schema, document, modern = true] of [
    [object({ type: "string", nullable: true }), { v: null }, false],
    [object({ nullable: true, allOf: [ref("Text")] }), { v: null }, false],
    [object({ ...ref("Text"), nullable: true }), { v: null }, false],
    [object(ref("Late")), {}],
    [object({ allOf: [ref("Late")] }), {}],
    [object({ oneOf: [{ type: "string" }, { type: "object", required: ["a"] }] }), { v: "x" }],
    [object({ oneOf: [{ type: "object", required: ["a"] }, { type: "object", required: ["b"] }] }), { v: { b: 1 } }],
    [object({ anyOf: [{ type: "integer" }, { type: "number" }] }), { v: 1.5 }],
    [object({ type: "array", prefixItems: [{ type: "string" }], items: { type: "integer" } }), { v: ["x", 1] }],
    [object({ enum: ["a", 1] }), { v: 1 }],
    [object({}), { v: null }],
    [object({ $ref: "other.json#/X" }), {}],
    [object(ref("Missing")), {}],
    [object(ref("Loop")), {}],
    [object({ type: "string", required: true }), { v: "x" }],
    [{ type: "object", required: ["a/b", "c~d"], properties: { "c~d": { type: "integer" } } }, { "a/b": 1, "c~d": 1 }],
    [ref("Node"), { v: { v: { v: { v: { v: { v: {} } } } } } }],
    [{ required: ["v"], properties: { v: { type: "string" } }, additionalProperties: false }, { v: "x" }],
  ] as [object, object, boolean?][]) {
    const { checks, accepts } = derive(schema, schemas, modern)
    assert(checks.length, JSON.stringify(schema))
    assert(accepts(document).every((ok) => ok === true), JSON.stringify([schema, checks]))
  }
  assert.throws(() => derive(ref("Loop"), schemas), /circular/)
  assert.throws(() => derive({ $ref: "https://example.invalid/x.json" }), /outside this document/)
  assert.throws(() => derive({ allOf: [{ type: "string" }, { type: "object" }] }), /contradictory/)
  // A small document can describe exponentially many combinations.
  const deep = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => ["S" + i, { anyOf: [ref("S" + (i + 1)), ref("S" + (i + 1))] }]),
  )
  assert.throws(() => derive(ref("S0"), { ...deep, S30: {} }), /too complex/)
  const wide = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ["field" + i, { type: "string" }]))
  const cut = derive({ type: "object", properties: wide, required: Object.keys(wide) })
  assert.equal(cut.checks.length, 38)
  assert.match(cut.notes.join(), /limit of 38.*field59/)
})

test("only public, concrete reads with one JSON contract are offered", () => {
  const paths = {
    "/ok": get(),
    "/vendor": get({ responses: { 200: json(thing, "application/hal+json; charset=utf-8"), 404: {}, default: {} } }),
    "/search": get({ parameters: [{ $ref: "#/components/parameters/Page" }] }),
    "/open": get({ security: [] }),
    "/shared": { $ref: "#/components/pathItems/Shared" },
    "/runs": get({ operationId: "getRunHistory" }),
    "/items/{id}": get(),
    "/items?key=QueryCanary": get(),
    "/share/4f3c2b1a09876543ab": get(),
    "/people/jo@canary.test": get(),
    "/a/../b": get(),
    "/%2e%2e/b": get(),
    "//evil.test/x": get(),
    "/auth/token": get(),
    "/internal/stats": get(),
    "/.env": get(),
    "/cache/clear": get(),
    "/legacy": get({ operationId: "deleteUserUsingGET" }),
    "/mail": get({ summary: "Sends the weekly mail" }),
    "/hook": get({ callbacks: {} }),
    "/body": get({ requestBody: {} }),
    "/must": get({ parameters: [{ name: "q", in: "query", required: true }] }),
    "/header": get({ parameters: [{ name: "X-Api-Key", in: "header" }] }),
    "/secured": get({ security: [{ key: [] }] }),
    "/maybe": get({ security: [{}, { key: [] }] }),
    "/denied": get({ responses: { 200: json(thing), 401: {} } }),
    "/elsewhere": get({ servers: [{ url: "https://other.test" }] }),
    "/none": get({ responses: { default: json(thing) } }),
    "/two": get({ responses: { 200: json(thing), 206: json(thing) } }),
    "/range": get({ responses: { "2XX": json(thing) } }),
    "/empty": get({ responses: { 204: { description: "None" } } }),
    "/text": get({ responses: { 200: json(thing, "text/html") } }),
    "/formats": get({ responses: { 200: { content: { "application/json": { schema: thing }, "text/csv": {} } } } }),
    "/untyped": get({}, {}),
    "/remote": get({}, { $ref: "other.json" }),
    "/write": { post: {}, delete: {} },
  }
  store(
    api(paths, {
      servers: [{ url: "https://canary.test/v9" }],
      components: {
        securitySchemes: { key: { type: "apiKey" } },
        parameters: { Page: { name: "page", in: "query" } },
        pathItems: { Shared: get() },
      },
    }),
  )
  const contract = readContract(file)
  assert.deepEqual(contract.operations.map((o) => o.path), ["/ok", "/vendor", "/search", "/open", "/shared", "/runs"])
  assert.equal(contract.operations[1]?.checks[1]?.value, "application/hal+json")
  assert.match(JSON.stringify(contract.operations[2]?.notes), /left out of the request.*page/)
  assert.equal(contract.otherMethods, 2)
  assert.equal(contract.skipped.length, Object.keys(paths).length - 7)
  const reason = (path: string) => contract.skipped.find((s) => s.path === path)?.reason ?? ""
  for (const [path, text] of [
    ["/items/{id}", /parameter/], ["/items?…", /query/], ["/share/…", /credential/], ["/people/…", /personal/],
    ["/a/../b", /not allowed/], ["//evil.test/x", /not allowed/], ["/auth/token", /private/], ["/.env", /private/],
    ["/cache/clear", /side effect/], ["/legacy", /side effect/], ["/mail", /side effect/], ["/hook", /callbacks/],
    ["/body", /body/], ["/must", /parameter/], ["/header", /credential/], ["/secured", /sign-in/],
    ["/maybe", /optional/], ["/denied", /permission/], ["/elsewhere", /own server/], ["/none", /No successful/],
    ["/two", /Several successful/], ["/range", /exact status/], ["/empty", /no documented body/], ["/text", /not JSON/],
    ["/formats", /Several response formats/], ["/untyped", /no structure/], ["/remote", /outside this document/],
  ] as [string, RegExp][])
    assert.match(reason(path), text, path)
  assert.doesNotMatch(JSON.stringify(contract), /canary|QueryCanary|4f3c2b/i)
  assert.match(contract.notes.join(), /--base-path/)
  assert.deepEqual(readContract(file, "/api/v1").operations[0]?.path, "/api/v1/ok")

  store(api({ "/ok": get() }, { components: { securitySchemes: { key: {} } } }))
  assert.match(readContract(file).skipped[0]!.reason, /does not say where/)
  store(api({ "/ok": get(), "/open": get({ security: [] }) }, { security: [{ key: [] }] }))
  assert.deepEqual(readContract(file).operations.map((o) => o.path), ["/open"])
  for (const [doc, error] of [
    ["openapi: 3.0.3", /as JSON/],
    ['{"openapi":"3.0.3","paths":{"/a":{},"/a":{}}}', /repeated/],
    [{ swagger: "2.0", paths: {} }, /Swagger 2/],
    [{ openapi: "3.2.0", paths: {} }, /3\.0 or 3\.1/],
    [{ openapi: "3.1.0" }, /no paths/],
  ] as [unknown, RegExp][]) {
    store(doc)
    assert.throws(() => readContract(file), error)
  }
  assert.throws(() => readContract("https://example.test/openapi.json"), /does not download/)
  for (const base of ["/api/", "api", "/a?b", "//other.test"]) assert.throws(() => readContract(file, base), /base path/)
})

test("a changed document, site or name stops the import without partial changes", async (t) => {
  site("stage", undefined, { sources: { a: { kind: "http", title: "Mine", path: "/a", format: "json" } } })
  const doc = api({ "/a": get(), "/b": get(), "/c-d": get(), "/c/d": get() })
  store(doc)
  const p = await plan({
    target: "stage",
    goal: "Mine",
    usePi: false,
    environmentData: false,
    probes: [{ id: "status", title: "Status", read: { source: "a", op: "status", value: 200 } }],
  })
  storeTest(["mine", frozen(p), p.revision])
  const options = { target: "stage", file, paths: ["/a", "/b", "/c-d"] }
  let before = workspace()
  const listing = await previewImport({ target: "stage", file })
  assert.equal(listing.stamp, undefined)
  assert.equal(listing.available.length, 4)
  const { stamp, selected } = await previewImport(options)
  assert(stamp && selected)
  assert.deepEqual(workspace(), before)
  assert.deepEqual(selected.map((s) => s.newSource), [false, true, true])
  assert.match(selected[2]!.test, /^stage-c-d-[0-9a-f]{6}$/)
  const refused = async (error: RegExp, input = options, expect = stamp) => {
    before = workspace()
    await assert.rejects(saveImport(input, expect), error)
    assert.deepEqual(workspace(), before)
  }
  await refused(/changed after/, options, "0".repeat(64))
  await refused(/changed after/, { ...options, paths: ["/a"] })
  await refused(/not in the list/, { ...options, paths: ["/zzz"] })
  await assert.rejects(previewImport({ ...options, target: "sample" }), /registered website/)
  store(api({ ...doc.paths, "/new": get() }))
  await refused(/changed after/)
  store(doc)
  const original = config()
  site("stage", "http://127.0.0.1:9/other", { sources: original.environments.stage!.sources })
  await refused(/changed after/)
  saveConfig(original)
  storeTest(["stage-b", frozen(p), p.revision])
  await refused(/conflict/)
  assert.match((await previewImport(options)).selected![1]!.reason!, /stays unchanged/)
  const other = await previewImport({ ...options, prefix: "contract" })
  assert(other.stamp && other.selected!.every((s) => s.test.startsWith("contract-")))
  removeCase("stage-b")

  // Fail on a later write, after the sources and at least one test are stored.
  let writes = 0
  const lock = join(dataDir, "collections.json.lock")
  const original2 = JSON.stringify
  t.mock.method(JSON, "stringify", (...args: Parameters<typeof JSON.stringify>) => {
    if ((args[0] as { name?: string })?.name?.startsWith?.("stage-") && args[2] && ++writes === 2)
      throw new Error("disk full")
    return original2(...args)
  })
  await refused(/disk full/)
  assert.equal(writes, 2)
  t.mock.restoreAll()
  writeFileSync(lock, JSON.stringify({ pid: process.pid }))
  await refused(/Another process/)
  rmSync(lock)

  await saveImport(options, stamp)
  assert.equal(loadCase("stage-b").request.usePi, false)
  assert.deepEqual(Object.keys(config().environments.stage!.sources!).length, 3)
  assert.equal(config().environments.stage!.sources!.a!.title, "Mine")
  const again = await previewImport(options)
  assert(again.selected!.every((s) => s.state === "saved" && !s.newSource))
  before = workspace()
  await saveImport(options, again.stamp!)
  assert.deepEqual(workspace(), before)
  // A killed import can leave a complete source and a missing test. Resume it.
  const kept = loadCase("stage-a")
  removeCase("stage-b")
  const resumed = await previewImport(options)
  assert.deepEqual(resumed.selected!.map((s) => s.state), ["saved", "new", "saved"])
  await saveImport(options, resumed.stamp!)
  assert(loadCase("stage-b"))
  assert.deepEqual(loadCase("stage-a"), kept)
  // Existing tests stay ready after the import adds more sources.
  const mine = loadCase("mine")
  assert.equal((await plan(mine.request)).revision, mine.revision)

  const many = Object.fromEntries(Array.from({ length: 41 }, (_, i) => ["/list" + i, get()]))
  store(api(many))
  await assert.rejects(previewImport({ target: "stage", file, paths: "all" }), /room for 37/)
})

async function shop(t: TestContext) {
  const calls: string[] = []
  const state = { price: 4.5 as unknown, items: true }
  const server = createServer((req, res) => {
    calls.push(req.method + " " + req.url + (req.headers.cookie || req.headers.authorization ? " signed in" : ""))
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    if (req.url === "/v1/health") return res.end(JSON.stringify({ status: "ok" }))
    if (req.url !== "/v1/products") return res.writeHead(404).end("{}")
    const items = state.items ? [{ id: 1, price: 3 }, { id: 2, price: state.price, note: "ValueCanary" }] : []
    res.end(JSON.stringify({ items, next: null }))
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert(addr && typeof addr !== "string")
  return { calls, state, url: "http://127.0.0.1:" + addr.port + "/" }
}

test("a reviewed import verifies the selected operations and catches a regression", { timeout: 90000 }, async (t) => {
  const { calls, state, url } = await shop(t)
  site("shop", url)
  const item = { type: "object", required: ["id", "price"], properties: { id: { type: "integer" }, price: { type: "number" } } }
  const page = {
    type: "object",
    required: ["items", "next"],
    properties: { items: { type: "array", items: item }, next: { type: "string", nullable: true } },
  }
  store(
    api(
      { "/products": get({}, page), "/health": get({}, { type: "object", required: ["status"], properties: { status: { type: "string" } } }), "/other": get() },
      { servers: [{ url: "https://production.example.invalid" }] },
    ),
  )
  const run = async (args: string[], code = 0) => {
    const child = await promisify(execFile)(process.execPath, [join(root, "src/cli.ts"), ...args], { env: process.env }).catch(
      (e) => e as { stdout: string; stderr: string; code: number },
    )
    assert.equal("code" in child ? child.code : 0, code, child.stdout + child.stderr)
    return child.stdout || child.stderr
  }
  const base = ["openapi", "shop", "--file", file, "--base-path", "/v1"]
  const listing = await run(base)
  assert.match(listing, /3 operations can be imported/)
  assert.doesNotMatch(listing, /production|--expect/)
  await run([...base, "--expect", "0".repeat(64)], 2)
  await run([...base, "--all", "--paths", "/v1/health"], 2)
  const chosen = [...base, "--paths", "/v1/products,/v1/health"]
  const text = await run(chosen)
  assert.match(text, /Every item in items must have price of type number\./)
  assert.match(text, /Not selected\n {2}GET \/v1\/other/)
  const preview = JSON.parse(await run([...chosen, "--json"]))
  assert.deepEqual(JSON.parse(await run([...chosen, "--plan", "--json"])), preview)
  await run([...chosen, "--plan", "--expect", preview.stamp], 2)
  assert(text.includes(preview.save))
  const saved = JSON.parse(await run([...chosen, "--expect", preview.stamp, "--json"]))
  assert.deepEqual(saved.tests.map((s: { test: string }) => s.test), ["shop-v1-products", "shop-v1-health"])
  assert.match(saved.verify.preview, /^qa verify --environment shop --tests shop-v1-products,shop-v1-health /)
  assert.match(await run(chosen), /already saved\.\n\nVerify only this selection/)
  assert.deepEqual(calls, [])

  // The printed command is the ordinary deployment check.
  const verify = ["verify", "--environment", "shop", "--tests", "shop-v1-products,shop-v1-health", "--title", "OpenAPI contract"]
  const reviewed = JSON.parse(await run([...verify, "--plan"]))
  assert.deepEqual(calls, [])
  const passed = JSON.parse(await run([...verify, "--expect", reviewed.stamp]))
  assert.equal(passed.verdict, "pass")
  assert.deepEqual(calls.splice(0).sort(), ["GET /v1/health", "GET /v1/products"])
  assert.match(passed.view, /^#runs\/report\//)

  state.price = "4.50"
  const failed = (await execute({ repeat: passed.id })).result
  assert.equal(failed.verdict, "fail")
  const [products, health] = failed.items[0]!.rows
  assert.equal(products?.status, "fail")
  assert.equal(health?.status, "pass")
  const wrong = getRun(products!.run!).rows.filter((r) => r.status !== "pass")
  assert.deepEqual(wrong.map((r) => r.title), ["JSON type · /items[]/price"])
  assert.match(wrong[0]!.actual, /Item 2 had type string/)
  assert.doesNotMatch(JSON.stringify([failed, getRun(products!.run!)]), /ValueCanary|4\.50/)

  state.items = false
  const empty = await execute({ repeat: passed.id })
  assert.equal(empty.result.verdict, "inconclusive")

  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const tab = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await tab.goto(ui.url + "/#runs")
  await tab.getByText("OpenAPI contract").first().waitFor()
  await tab.goto(ui.url + "/#runs/report/" + failed.id)
  await tab.getByText(/shop-v1-products/).first().waitFor()
})
