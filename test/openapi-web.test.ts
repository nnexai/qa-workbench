import { temp } from "./support.ts"
import { untouched, workspace } from "./reuse-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { config, getRun, hasCase, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { previewImport } from "../src/openapi-import.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"

const file = join(temp, "contract.json")
const store = (doc: unknown) => writeFileSync(file, typeof doc === "string" ? doc : JSON.stringify(doc))
const item = {
  type: "object",
  required: ["id", "apiToken"],
  properties: { id: { type: "integer", example: "ExampleCanary" }, apiToken: { type: "string" }, note: { type: "string" } },
}
const get = (schema: unknown = item, extra: object = {}) => ({
  get: { description: "ProseCanary", responses: { 200: { description: "OK", content: { "application/json": { schema } } } }, ...extra },
})
const api = (paths: object, extra: object = {}) => ({ openapi: "3.0.3", info: { title: "TitleCanary", version: "1" }, paths, ...extra })
const list = { type: "object", required: ["items"], properties: { items: { type: "array", items: item } } }
const shop = () =>
  api(
    {
      "/products": { ...get(list), post: { description: "ProseCanary" } },
      "/health": get({ type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } }),
      "/offers": get(),
      "/account/orders": get(item, { security: [{ key: [] }] }),
      "/items/{id}": get(),
      "/linked": get({ $ref: "https://example.invalid/RefCanary.json" }),
    },
    { servers: [{ url: "https://server-canary.invalid/v1" }], components: { securitySchemes: { key: { type: "apiKey" } } } },
  )

async function fixture(t: TestContext, name: string) {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url + (req.headers.cookie || req.headers.authorization ? " signed in" : ""))
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify(req.url === "/v1/products" ? { items: [{ id: 1, apiToken: "ValueCanary" }] } : { ok: true }))
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const url = "http://127.0.0.1:" + (site.address() as { port: number }).port + "/home"
  const configure = (url: string) => saveConfig(configSchema.parse({ environments: { [name]: { url } } }))
  configure(url)
  const ui = await serve(0)
  t.after(() => ui.close())
  return { calls, url, configure, ui }
}

test("the local endpoint accepts only a bounded document and shares the reviewed import with the CLI", { timeout: 60000 }, async (t) => {
  const { calls, ui } = await fixture(t, "shop")
  const logs: unknown[] = []
  for (const name of ["log", "error", "warn"] as const) t.mock.method(console, name, (...args: unknown[]) => logs.push(args))
  const key = (await (await fetch(ui.url)).text()).match(/name="qa-key" content="([^"]+)"/)![1]!
  const send = async (path: string, body: unknown, headers: object = {}, signal?: AbortSignal) => {
    const res = await fetch(ui.url + "/api/openapi/" + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Origin: ui.url, "X-QA-Key": key, ...headers },
      signal,
    })
    const text = await res.text()
    // Nothing in the document except paths and plain field names comes back.
    assert.doesNotMatch(text, /Canary|canary|apiToken/)
    return { status: res.status, text, data: JSON.parse(text) }
  }
  const before = workspace()
  const refused = async (body: unknown, error: RegExp, path = "review", headers = {}) => {
    const { status, data } = await send(path, body, headers)
    assert(status >= 400)
    assert.match(data.error, error)
    untouched(before)
  }
  const document = "\uFEFF" + JSON.stringify(shop())
  const base = { target: "shop", document }
  await refused(base, /Refresh/, "review", { "X-QA-Key": "x" })
  await refused(base, /Local requests/, "review", { Origin: "https://example.invalid" })
  await refused({ target: "shop", file }, /document/)
  await refused({ ...base, file }, /Unrecognized/)
  await refused({ ...base, paths: "all" }, /paths/)
  await refused({ ...base, paths: [] }, /paths/)
  await refused({ ...base, target: "sample" }, /registered website/)
  await refused({ ...base, target: "../x" }, /target/)
  await refused({ ...base, basePath: "//example.invalid" }, /base path/)
  await refused({ ...base, paths: Array(41).fill("/health") }, /up to 40/)
  await refused({ ...base, paths: ["/account/orders"] }, /was skipped.*sign-in/)
  await refused({ ...base, paths: ["/gone"] }, /Choose the file again/)
  await refused({ ...base, document: "https://example.invalid/RefCanary.json" }, /as JSON/)
  await refused({ ...base, document: "openapi: 3.0.3" }, /Convert a YAML/)
  await refused({ ...base, document: '{"openapi":"3.0.3","paths":{"/a":{},"/a":{}}}' }, /repeated/)
  await refused({ ...base, document: '{"swagger":"2.0","paths":{}}' }, /Swagger 2/)
  await refused({ ...base, document: " ".repeat(2 * 1024 * 1024) + document }, /larger than 2 MiB.*qa openapi shop --file/)

  // The same bytes and choice give the approval that the command line prints.
  store(document)
  const paths = ["/products", "/health"]
  const cli = await previewImport({ target: "shop", file, basePath: "/v1", paths: paths.map((p) => "/v1" + p) })
  const input = { ...base, basePath: "/v1", paths: ["/v1/products", "/v1/health"] }
  const web = await send("review", input)
  assert.equal(web.data.stamp, cli.stamp)
  assert.deepEqual(web.data, JSON.parse(JSON.stringify(cli)))
  const plain = (await send("review", base)).data
  assert.equal(plain.stamp, undefined)
  assert.doesNotMatch(plain.notes.join(), /--/)
  assert.match(plain.notes.join(), /base path/)
  await refused({ input, expect: "0".repeat(64) }, /changed after/, "save")
  await refused({ input: { ...input, paths: ["/v1/health"] }, expect: cli.stamp }, /changed after/, "save")
  await refused({ input: { ...input, document: document + " " }, expect: cli.stamp }, /changed after/, "save")
  await refused({ input: base, expect: cli.stamp }, /Choose paths/, "save")
  await refused({ ...input, expect: cli.stamp }, /input/, "save")

  // A long list of fields is shortened for the page without changing the stamp.
  const wide = JSON.stringify(api({ "/wide": get({ type: "object", required: ["a"], properties: Object.fromEntries(["a", ...Array.from({ length: 60 }, (_, i) => "b" + i)].map((n) => [n, { type: "string" }])) }) }))
  store(wide)
  const cut = (await send("review", { target: "shop", document: wide, paths: ["/wide"] })).data
  assert.equal(cut.stamp, (await previewImport({ target: "shop", file, paths: ["/wide"] })).stamp)
  assert.deepEqual([cut.selected[0].notes[0].fields.length, cut.selected[0].notes[0].count], [40, 60])

  // A small file that expands enormously cannot hold up the rest of the app.
  const huge = Object.fromEntries(Array.from({ length: 20000 }, (_, i) => ["f" + i, { type: "string" }]))
  const heavy = api(
    Object.fromEntries(Array.from({ length: 400 }, (_, i) => ["/thing" + i, get({ $ref: "#/components/schemas/Huge" })])),
    { components: { schemas: { Huge: { type: "object", required: Object.keys(huge), properties: huge } } } },
  )
  const leave = new AbortController()
  const slow = send("review", { target: "shop", document: JSON.stringify(heavy) }, {}, leave.signal)
  slow.catch(() => {})
  await new Promise((r) => setTimeout(r, 400))
  const started = performance.now()
  assert.equal((await fetch(ui.url + "/api/catalog", { headers: { "X-QA-Key": key } })).status, 200)
  assert(performance.now() - started < 1500, "The app stays responsive")
  leave.abort()
  await assert.rejects(slow)
  untouched(before)

  const { data } = await send("save", { input, expect: cli.stamp })
  assert.deepEqual(data, {
    environment: "shop",
    tests: [{ path: "/v1/products", test: "shop-v1-products", saved: true }, { path: "/v1/health", test: "shop-v1-health", saved: true }],
  })
  assert.doesNotMatch(JSON.stringify(workspace()), /Canary|canary|apiToken/)
  // A used approval no longer fits. A new review finds everything in place.
  const after = workspace()
  assert.match((await send("save", { input, expect: cli.stamp })).data.error, /changed after/)
  const again = (await send("review", input)).data
  assert(again.selected.every((s: { state: string }) => s.state === "saved"))
  assert((await send("save", { input, expect: again.stamp })).data.tests.every((s: { saved: boolean }) => !s.saved))
  untouched(after)
  assert.deepEqual(calls, [])
  assert.deepEqual(logs, [])
  for (const name of ["shop-v1-products", "shop-v1-health"]) assert(loadCase(name))
  // The server stops reading an oversized request, so the reply may be cut off
  // together with its connection. Nothing can follow it here.
  const cutOff = await send("review", { ...base, document: '"'.repeat(3 * 1024 * 1024) }).catch(() => undefined)
  assert.match(cutOff?.data.error ?? "too large", /too large/)
  untouched(after)
})

test("someone imports chosen endpoints from a file and lands on the tests ready to run", { timeout: 120000 }, async (t) => {
  const { calls, url, configure, ui } = await fixture(t, "store")
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 780 } })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  const requests: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (!r.url().startsWith(ui.url) && !r.url().startsWith("data:")) requests.push(r.url()) })
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" })
  const heading = (name: string | RegExp) => page.getByRole("heading", { name })
  const box = (name: string) => page.getByRole("checkbox", { name: new RegExp(name) })
  const picker = page.getByLabel("OpenAPI JSON file")
  const alert = (text: RegExp) => page.getByRole("alert").getByText(text).waitFor()
  const focused = async (name: string | RegExp) => {
    await heading(name).waitFor()
    assert(await heading(name).evaluate((e) => e === document.activeElement), String(name))
  }
  async function layout() {
    await page.evaluate(axe.source)
    await accessible(page)
    await fits(page)
    await accessible(page)
    await page.setViewportSize({ width: 320, height: 780 })
  }
  const before = workspace()

  // The single test keeps its state behind the import.
  await page.goto(ui.url + "/#runs/deployment/store")
  await page.getByRole("link", { name: "New API test" }).click()
  await page.getByLabel("Expected status").fill("204")
  assert.equal(await heading("Import from OpenAPI").count(), 0)
  const toggle = button("Import from OpenAPI")
  assert.equal(await toggle.getAttribute("aria-expanded"), "false")
  await toggle.press("Enter")
  await focused("Import from OpenAPI")
  assert.equal(await button("Preview test").count(), 0)
  await layout()
  await button("Close import").press("Enter")
  assert.equal(await page.getByLabel("Expected status").inputValue(), "204")
  await toggle.click()

  // Files that cannot be used explain the next step.
  await picker.setInputFiles({ name: "api.yaml", mimeType: "text/yaml", buffer: Buffer.from("openapi: 3.0.3") })
  await alert(/Convert a YAML document first/)
  await picker.setInputFiles({ name: "api.json", mimeType: "application/json", buffer: Buffer.alloc(2 * 1024 * 1024 + 1, " ") })
  await alert(/qa openapi store --file API\.json in a terminal/)
  await picker.setInputFiles({ name: "api.json", mimeType: "application/json", buffer: Buffer.from([0x7b, 0xff, 0x7d]) })
  await alert(/not UTF-8/)
  await layout()
  store(api({ "/items/{id}": get() }))
  await picker.setInputFiles(file)
  await focused("No endpoints to import")
  await page.getByText("The path needs a parameter").waitFor()
  assert.equal(await button("Preview tests").count(), 0)
  await layout()

  store(shop())
  await picker.setInputFiles(file)
  await focused("Choose endpoints")
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 0)
  assert(await button("Preview tests").isDisabled())
  await page.getByText("3 GET endpoints left out").click()
  await page.getByText("The operation needs sign-in").waitFor()
  await page.getByText("The contract uses a reference outside this document").waitFor()
  await layout()
  // The base path moves the choice along, and no preview can use an unapplied one.
  await box("/products").check()
  await box("/health").check()
  const path = page.getByRole("textbox", { name: "Base path" })
  await path.fill("//example.invalid")
  assert(await button("Preview tests").isDisabled())
  await path.press("Enter")
  await alert(/plain base path/)
  await path.fill("/v1")
  await path.press("Enter")
  await box("GET /v1/products").waitFor()
  assert(await path.evaluate((input) => input === document.activeElement))
  assert(await box("GET /v1/products").isChecked())
  assert(await box("GET /v1/health").isChecked())
  assert(!(await box("GET /v1/offers").isChecked()))
  await button("Preview tests").press("Enter")
  await focused("Review 2 tests")
  const row = page.getByRole("listitem").filter({ has: heading("GET /v1/products") })
  assert.match(await row.innerText(), /New test store-v1-products[\s\S]*Every item in items must have id of type integer\.[\s\S]*Name looks private[\s\S]*\(1\)/)
  await page.getByText("2 tests and 2 endpoints will be added to store.").waitFor()
  await page.getByText("A pass covers only the listed checks.").waitFor()
  assert.doesNotMatch(await page.locator("body").innerText(), /Canary|canary|apiToken/)
  await layout()
  untouched(before)

  // Lost approvals. The site changes, then the file changes after the review.
  configure(url + "/moved")
  await button("Save 2 tests").click()
  await alert(/changed after the preview\. Nothing was saved/)
  assert.equal(await button(/^Save/).count(), 0)
  assert(await box("GET /v1/products").isChecked())
  configure(url)
  untouched(before)
  await button("Preview tests").click()
  await heading("Review 2 tests").waitFor()
  store({ ...shop(), paths: { ...shop().paths, "/extra": get() } })
  await button("Save 2 tests").click()
  await alert(/file changed or moved.*Choose it again/)
  await layout()
  untouched(before)

  // Another test already has the name. It stays, and both ways out work.
  await picker.setInputFiles(file)
  await path.fill("/v1")
  await button("Apply").click()
  await box("GET /v1/health").check()
  await button("Preview tests").click()
  await button("Save 1 test").click()
  await page.waitForURL(/deployment\/store\/store-v1-health$/)
  const kept = loadCase("store-v1-health")
  const changed = shop()
  Object.assign(changed.paths, { "/health": get({ type: "object", required: ["status"] }) })
  store(changed)
  await page.goto(ui.url + "/#runs/api/store")
  await toggle.click()
  await picker.setInputFiles(file)
  await path.fill("/v1")
  await path.press("Enter")
  await box("GET /v1/health").waitFor()
  await box("GET /v1/health").check()
  await box("GET /v1/products").check()
  await button("Preview tests").click()
  await heading("Cannot save yet").waitFor()
  await page.getByText(/A different test with this name exists/).waitFor()
  assert.equal(await button(/^Save/).count(), 0)
  await layout()
  const prefix = page.getByLabel("Or start the test names with")
  await prefix.fill("Not Valid")
  await button("Preview new names").click()
  await alert(/lowercase/)
  await prefix.fill("contract")
  await prefix.press("Enter")
  await page.getByText("New test contract-v1-health").waitFor()
  await button("Change selection").click()
  await focused("Choose endpoints")
  await picker.setInputFiles(file)
  await path.fill("/v1")
  await path.press("Enter")
  await box("GET /v1/health").waitFor()
  await box("Select all").check()
  await box("GET /v1/offers").uncheck()
  await button("Preview tests").click()
  await button("Leave out 1 and review 1").click()
  await focused("Review 1 test")

  // The save works but its reply is lost. Another preview finds the test.
  await page.route("**/api/openapi/save", async (route) => { await route.fetch(); await route.abort() }, { times: 1 })
  await button("Save 1 test").click()
  await alert(/may already be saved/)
  await button("Preview tests").click()
  await heading("Already saved").waitFor()
  await layout()
  await page.getByRole("link", { name: "Select these tests" }).click()

  // Only the import is selected on the usual page. Nothing has run.
  await page.getByText("1 of 1 ready").waitFor()
  assert.equal(page.url(), ui.url + "/#runs/deployment/store/store-v1-products")
  assert(await page.getByRole("checkbox", { name: "store-v1-products" }).isChecked())
  assert(!(await page.getByRole("checkbox", { name: "store-v1-health" }).isChecked()))
  assert.deepEqual(loadCase("store-v1-health"), kept)
  assert(!hasCase("contract-v1-health"))
  assert.deepEqual(Object.keys(config().environments.store!.sources!).sort(), ["v1-health", "v1-products"])
  assert.deepEqual(calls, [])
  assert.deepEqual(requests, [])
  await button("Run checks").click()
  await page.waitForURL(/#runs\/report\//)
  const { verified } = await open(page.url().split("/").at(-1)!, true)
  assert.equal(verified?.result.verdict, "pass", JSON.stringify(verified?.result))
  assert.deepEqual(calls, ["GET /v1/products"])
  const run = getRun(verified!.result.items[0]!.rows[0]!.run!)
  assert.deepEqual(run.plan.models, {})
  assert.doesNotMatch(JSON.stringify(run), /Canary|canary|apiToken/)
  assert.deepEqual(errors, [])
})
