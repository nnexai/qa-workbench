import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { test, type TestContext } from "node:test"
import axe from "axe-core"
import { measureStrength, planStrength } from "../src/api-strength.ts"
import { beginDeployment, previewDeployment } from "../src/batch.ts"
import { launch } from "../src/browser.ts"
import { reviewPacket } from "../src/lab.ts"
import { summarize } from "../src/reporter.ts"
import { storeTest } from "../src/collections.ts"
import { reviewFirstCheck, saveFirstCheck, startFirstCheck } from "../src/first-check.ts"
import { caseInventory, config, configPath, getRun, hasCase, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { previewReuse, saveReuse } from "../src/reuse.ts"
import { replay } from "../src/run.ts"
import { serve } from "../src/server.ts"
import { open } from "../src/verify/jobs.ts"
import { accessible, fits } from "./web-checks.ts"

init()
const page = (url: string, extra = {}) => ({ kind: "page", url, screens: ["phone", "desktop"], ...extra })
const json = (url: string, extra = {}) => ({ kind: "json", url, status: 200, body: "json", ...extra })
const reset = (environments = {}) => saveConfig(configSchema.parse({ environments }))
const settings = () => readFileSync(configPath, "utf8")
async function reviewed(input: object) {
  const review = await reviewFirstCheck(input)
  return { review, payload: { input, expect: review.stamp, ...review.names } }
}
async function add(input: object) {
  const { payload } = await reviewed(input)
  assert((await saveFirstCheck(payload)).saved)
  return payload.test
}

const html = (title: string, body = "") =>
  '<!doctype html><html lang="en"><title>' + title + '</title><meta name="viewport" content="width=device-width">' +
  "<main><h1>" + title + '</h1><p>Open today</p><button style="min-height:44px">Browse</button>' + body + "</main></html>"
async function shop(t: TestContext) {
  const calls: string[] = []
  const state = { broken: false }
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.headers.cookie || req.headers.authorization) return res.writeHead(403).end()
    if (req.url === "/api/status") {
      res.setHeader("Content-Type", "application/json")
      return res.end('{"version":"1"}')
    }
    if (req.url === "/members") return res.writeHead(302, { Location: "/" }).end()
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    if (req.url === "/") return res.end(html("Shop", '<p id="home-ready">Ready</p>'))
    if (req.url === "/delivery" && !state.broken) return res.end(html("Delivery", '<script>fetch("/search",{method:"POST"}).catch(()=>{})</script>'))
    if (req.url === "/late") return res.end(html("Late", '<script>addEventListener("load",()=>location.replace("/"))</script>'))
    res.writeHead(404).end(html("Missing"))
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => {
    site.closeAllConnections()
    site.close()
  })
  return { calls, state, url: "http://127.0.0.1:" + (site.address() as { port: number }).port }
}
async function verdict(site: string, test: string) {
  const started = await startFirstCheck(site, test)
  assert(started.report, started.problem)
  const { verified } = await open(started.report, true)
  const row = verified!.result.items[0]!.rows[0]!
  return { verdict: verified!.result.verdict, run: getRun(row.run!), title: verified!.result.title }
}

test("apps at the same origin are offered by name and no other host is", async () => {
  reset({
    shop: { url: "https://shop.invalid/?ref=PrivateCanary", sources: { status: { kind: "http", path: "/api/status", title: "Status" } } },
    admin: { url: "https://shop.invalid:443/admin" },
    exact: { url: "https://shop.invalid/delivery" },
    plain: { url: "http://shop.invalid/" },
    port: { url: "https://shop.invalid:8443/" },
    www: { url: "https://www.shop.invalid/" },
    lookalike: { url: "https://shop.invalid.example/" },
  })
  storeTest(["reads-status", { target: "shop", goal: "Status", probes: [{ id: "s", title: "Status", read: { source: "status", op: "status", value: 200 } }] }, "x"])
  const before = settings()
  const { review } = await reviewed(page("https://shop.invalid/delivery"))
  assert.deepEqual(review.nearby, [{ name: "shop", start: "/?…", tests: 1 }, { name: "admin", start: "/admin", tests: 0 }])
  assert.deepEqual(review.sites, [{ name: "exact", issue: undefined }])
  assert.deepEqual([review.site, review.path], [undefined, undefined])
  assert.doesNotMatch(JSON.stringify(review), /PrivateCanary/)
  for (const site of ["plain", "port", "www", "lookalike"])
    await assert.rejects(reviewFirstCheck(page("https://shop.invalid/delivery", { site })), /different address/)
  const api = await reviewed(json("https://shop.invalid/api/status", { site: "shop" }))
  assert.deepEqual(api.review.sources, [{ site: "shop", id: "status", tests: ["reads-status"] }])
  assert.deepEqual([api.review.path, api.review.names.test], ["/api/status", "shop-api-status-api"])
  assert.equal(settings(), before)
  // The site's own address never gets a path, so old definitions stay the same.
  const own = await reviewed(page("https://shop.invalid/delivery", { site: "exact" }))
  assert.equal(own.review.path, undefined)
  assert((await saveFirstCheck(own.payload)).saved)
  assert.deepEqual([loadCase(own.payload.test).request.path, loadCase(own.payload.test).request.goal], [undefined, "Page smoke test"])
  // A saved duplicate is found wherever it is, but only for the same page.
  const name = await add(page("https://shop.invalid/delivery", { site: "shop" }))
  assert.deepEqual((await reviewed(page("https://shop.invalid/delivery"))).review.saved.map((s) => s.test).sort(), [own.payload.test, name].sort())
  assert.deepEqual((await reviewed(page("https://shop.invalid/other"))).review.saved, [])
  assert.equal(settings(), before)
})

test("a page added to an app gets only its guest settings and leaves the app unchanged", async () => {
  const url = "https://team.invalid"
  reset({
    team: {
      url: url + "/", ready: "#home", allowModels: true, allowScripts: true, screenshots: false, masks: [".secret"],
      readPaths: ["/search"], agentWritePaths: ["/drafts"], accounts: { admin: "admin.json" }, resources: ["https://cdn.invalid"],
    },
  })
  const before = settings()
  const { review, payload } = await reviewed(page(url + "/delivery", { site: "team", hosts: ["https://other.invalid", "https://cdn.invalid"] }))
  assert.deepEqual([review.path, review.ready, review.hosts, review.screenshots], ["/delivery", false, ["https://cdn.invalid"], false])
  assert.equal(review.limits.length, 4)
  assert.match(review.limits.join(" "), /https:\/\/other\.invalid stay blocked.*No screenshots.*ready marker.*POST requests/)
  // Any change to the app after the review stops the save, including its address.
  for (const change of [{ url: "https://moved.invalid/" }, { url: url + "/delivery" }, { ready: "#other" }, { resources: [] }]) {
    const cfg = config()
    Object.assign(cfg.environments.team!, change)
    saveConfig(cfg)
    const stale = await saveFirstCheck(payload)
    assert(!stale.saved && stale.reason === "changed", JSON.stringify(change))
    writeFileSync(configPath, before)
  }
  assert(!hasCase(payload.test))
  assert((await saveFirstCheck(payload)).saved)
  assert.equal(settings(), before)
  const saved = loadCase(payload.test)
  const { request } = saved
  assert.deepEqual([request.target, request.path, request.goal], ["team", "/delivery", "Page smoke test of /delivery"])
  assert.equal((await plan(request)).destination, url + "/delivery")
  const ready = async () => (await previewDeployment("team", [payload.test])).tests[0]!.status
  assert.equal(await ready(), "ready")
  // Its result does not depend on what only other tests use, but it does on the host.
  for (const [change, status] of [
    [{ url: url + "/home" }, "ready"], [{ ready: "#other" }, "ready"], [{ agentWritePaths: [] }, "ready"],
    [{ resources: [] }, "review"], [{ masks: [] }, "review"], [{ url: "https://moved.invalid/" }, "review"],
  ] as const) {
    const cfg = config()
    Object.assign(cfg.environments.team!, change)
    saveConfig(cfg)
    assert.equal(await ready(), status, JSON.stringify(change))
    writeFileSync(configPath, before)
  }
  // The path cannot carry anything beyond a guest read on this exact site.
  const smoke = { target: "team", goal: "Page smoke test", checks: ["smoke"], path: "/delivery" }
  for (const extra of [
    { path: "//evil.invalid/x" }, { path: "/a?x=1" }, { path: "/a#b" }, { path: "/a/../b" }, { path: "/%2e%2e/b" }, { path: "delivery" }, { path: "/\\evil.invalid" },
    { target: url }, { target: "sample" }, { target: "missing" }, { account: "admin" }, { usePi: true }, { checks: ["render"] }, { checks: undefined, goal: "Buy a ticket at /delivery" },
    { scripts: true }, { readPaths: ["/search"] }, { goal: "Page smoke test of /other" }, { responseOnly: true, checks: undefined },
  ]) await assert.rejects(plan({ ...smoke, ...extra }), JSON.stringify(extra))
  await assert.rejects(plan(smoke, undefined, undefined, { allowCommit: true }))
  assert.deepEqual(frozen(await plan(smoke)).path, "/delivery")
})

test("runs, repeats and reuse measure the named page, never the start page", { timeout: 60000 }, async (t) => {
  const { calls, state, url } = await shop(t)
  reset({ shop: { url: url + "/", ready: "#home-ready", readPaths: ["/search"], screenshots: true, allowModels: true }, copy: { url: url.replace("127.0.0.1", "localhost") + "/start" } })
  const delivery = await add(page(url + "/delivery", { site: "shop", screens: ["phone"] }))
  const status = await add(json(url + "/api/status", { site: "shop" }))
  const members = await add(page(url + "/members", { site: "shop", screens: ["phone"] }))
  const late = await add(page(url + "/late", { site: "shop", screens: ["phone"] }))
  assert.deepEqual(calls, [])
  const first = await verdict("shop", delivery)
  // The page tries a POST that the app allows elsewhere. It must not be sent.
  assert.deepEqual(calls.splice(0), ["GET /delivery"])
  assert.equal(first.run.plan.request.path, "/delivery")
  assert.equal(first.run.plan.destination, url + "/delivery")
  // A later review of this guest check can't inherit broader model settings.
  assert.throws(() => reviewPacket(first.run.id), /Models are disabled/)
  await assert.rejects(summarize(first.run.id), /Models are disabled/)
  assert.match(first.title, /\/delivery$/)
  assert.equal(first.run.rows.find((r) => r.id === "render")?.status, "pass")
  const again = replay(first.run.id)
  assert.deepEqual([again.request.path, again.destination, again.revision], ["/delivery", url + "/delivery", first.run.plan.revision])
  assert.equal((await verdict("shop", status)).verdict, "pass")
  assert.deepEqual(calls.splice(0), ["GET /api/status"])
  // A redirect to a healthy page is not evidence about the page that was named.
  for (const name of [members, late]) {
    const result = await verdict("shop", name)
    assert.equal(result.verdict, "inconclusive", name)
    assert(result.run.rows.some((r) => /The site opened \/ instead of/.test(r.actual)), JSON.stringify(result.run.rows))
  }
  calls.length = 0
  const view = await planStrength({ name: status })
  await measureStrength({ name: status, expect: view.stamp }, new AbortController().signal)
  assert.deepEqual(calls.splice(0), ["GET /api/status"])
  const reuse = { from: "shop", to: "copy", tests: [status] }
  const copied = await saveReuse(reuse, (await previewReuse(reuse)).stamp!)
  assert.equal(loadCase(copied.tests[0]!.as).request.path, "/api/status")
  assert.equal((await verdict("copy", copied.tests[0]!.as)).verdict, "pass")
  assert.deepEqual(calls.splice(0), ["GET /api/status"])
  // The start page still works. Only a check of the named page can notice this.
  state.broken = true
  const scope = await previewDeployment("shop", [delivery])
  const run = await new Promise<string>((resolve, reject) => {
    beginDeployment(scope, (s) => { if (s.ended) resolve(s.items[0]!.run!) }).catch(reject)
  })
  assert.equal(getRun(run).verdict, "fail")
  assert.match(getRun(run).rows.find((r) => r.id === "render")!.actual, /404/)
})

test("adding /delivery and /api/status to an app in the browser runs all its tests together", { timeout: 60000 }, async (t) => {
  const { calls, state, url } = await shop(t)
  reset({ store: { url: url + "/", ready: "#home-ready" }, admin: { url: url + "/admin" } })
  const names = new Set(caseInventory().available.map((c) => c.name))
  storeTest(["store-home", frozen(await plan({ target: "store", goal: "Page smoke test", checks: ["smoke"], widths: [390] })), (await plan({ target: "store", goal: "Page smoke test", checks: ["smoke"], widths: [390] })).revision])
  const before = settings()
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 320, height: 640 } })
  p.setDefaultTimeout(9000)
  const errors: string[] = []
  p.on("pageerror", (e) => errors.push(e.message))
  await p.goto(ui.url + "/#apps")
  await p.evaluate(axe.source)
  const form = p.getByRole("form", { name: "Test a URL" })
  await form.getByLabel("Page or API address").fill(url + "/delivery")
  await form.getByRole("button", { name: "Review test" }).click()
  await p.getByRole("heading", { name: "Review test" }).waitFor()
  const place = p.getByRole("radiogroup", { name: "Save as" })
  assert.equal(await place.getByRole("radio", { checked: true }).count(), 0)
  assert.equal(await p.getByLabel("App name").count(), 0)
  await p.getByRole("button", { name: "Save and run" }).click()
  await p.getByRole("alert").getByText("Choose where to save this test.").waitFor()
  assert(await place.getByRole("radio", { name: /Add to store/ }).evaluate((e) => e === document.activeElement))
  await accessible(p)
  await fits(p)
  assert.equal(settings(), before)
  await place.getByRole("radio", { name: "New app" }).check()
  await p.getByLabel("App name").waitFor()
  assert(await place.getByRole("radio", { name: "New app" }).isChecked())
  await place.getByRole("radio", { name: /Add to store Starts at \/ · 1 test/ }).check()
  await p.getByText(/Only this test opens/).waitFor()
  await p.getByText(/ready marker of store belongs to its start page/).waitFor()
  assert.equal(await p.getByLabel("Test name").inputValue(), "store-delivery-smoke")
  await accessible(p)
  await fits(p)
  assert.deepEqual(calls, [])
  await p.getByRole("button", { name: "Save only" }).click()
  await p.getByRole("heading", { name: "Your test is saved" }).waitFor()
  await accessible(p)
  await fits(p)
  await p.getByRole("button", { name: "Test another URL" }).click()
  await p.getByLabel("Address", { exact: true }).fill(url + "/api/status")
  await p.getByRole("radio", { name: /JSON endpoint/ }).check()
  await p.getByRole("button", { name: "Review test" }).click()
  await place.getByRole("radio", { name: /Add to store Starts at \/ · 2 tests/ }).check()
  await p.getByText(/Only this test opens/).waitFor()
  await p.getByRole("button", { name: "Save only" }).click()
  await p.getByRole("link", { name: "Open all store tests" }).click()
  assert.equal(settings(), before)
  const run = async () => {
    await p.goto(ui.url + "/#runs/deployment/store")
    for (const name of ["store-home", "store-delivery-smoke", "store-api-status-api"])
      assert(await p.getByRole("checkbox", { name }).isChecked())
    await p.getByText("Page smoke test of /delivery").waitFor()
    await p.getByRole("button", { name: "Run checks" }).click()
    await p.waitForURL(/#runs\/report\//)
    const { verified } = await open(p.url().split("/").at(-1)!, true)
    return new Map(verified!.result.items[0]!.rows.map((r) => [getRun(r.run!).saved, getRun(r.run!)]))
  }
  const good = await run()
  assert.deepEqual(calls.sort(), ["GET /", "GET /api/status", "GET /delivery", "GET /delivery"])
  assert.deepEqual([...good.values()].map((r) => r.plan.destination).sort(), [url, url + "/api/status", url + "/delivery"])
  // The run names its page, and editing it cannot fall back to the start address.
  await p.locator('a[href="#runs/' + good.get("store-delivery-smoke")!.id + '"]').last().click()
  await p.getByRole("heading", { name: "Page smoke test of /delivery" }).waitFor()
  await p.getByLabel("Run options").click()
  await p.getByRole("button", { name: "Edit request" }).click()
  const request = p.getByRole("dialog").locator("textarea")
  assert.equal(JSON.parse(await request.inputValue()).path, "/delivery")
  // Break one page. The next release check must blame that page alone.
  state.broken = true
  const bad = await run()
  assert.deepEqual(
    ["store-home", "store-delivery-smoke", "store-api-status-api"].map((n) => bad.get(n)!.verdict === "fail"),
    [false, true, false],
  )
  // The older result still names its page and stays a pass.
  const { id } = good.get("store-delivery-smoke")!
  assert.deepEqual([getRun(id).plan.destination, getRun(id).rows.find((r) => r.id === "render")?.status], [url + "/delivery", "pass"])
  assert.equal(caseInventory().available.filter((c) => !names.has(c.name)).length, 3)
  assert.deepEqual(Object.keys(config().environments), ["store", "admin"])
  assert.deepEqual(errors, [])
})
