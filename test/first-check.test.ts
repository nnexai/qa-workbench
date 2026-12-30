import "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { storeTest } from "../src/collections.ts"
import {
  findFirstCheck,
  firstCheckPost,
  guestAddress,
  reviewFirstCheck,
  saveFirstCheck,
  startFirstCheck,
} from "../src/first-check.ts"
import { caseInventory, config, configPath, dataDir, getRun, hasCase, init, loadCase, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { open } from "../src/verify/jobs.ts"
import { latestRecords } from "../src/verify/records.ts"

init()
const page = (url: string, extra = {}) => ({ kind: "page", url, screens: ["phone", "desktop"], ...extra })
const json = (url: string, extra = {}) => ({ kind: "json", url, status: 200, body: "json", ...extra })
const reset = (environments = {}) => saveConfig(configSchema.parse({ environments }))
const settings = () => readFileSync(configPath, "utf8")
async function reviewed(input: object) {
  const review = await reviewFirstCheck(input)
  return { review, payload: { input, expect: review.stamp, ...review.names } }
}

test("addresses with credentials, private paths or query strings are refused without repeating them", async () => {
  reset()
  const before = settings()
  const canary = "Canary7f3a9c1e5b"
  for (const url of [
    "https://user:" + canary + "@shop.invalid/",
    "https://shop.invalid/?token=" + canary,
    "https://shop.invalid/?q=" + canary,
    "https://shop.invalid/#access_token=" + canary,
    "https://shop.invalid/reset/" + canary + "00",
    "https://shop.invalid/u/" + canary + "%40mail.invalid",
    "https://shop.invalid/eyJhbGciOi" + canary,
    "https://shop.invalid/x/sk_live_" + canary,
    "https://shop.invalid/x/" + canary + canary,
    "javascript:alert('" + canary + "')",
    "file:///etc/" + canary,
    "https://shop.invalid/a " + canary,
    "https://shop.invalid\\" + canary,
    canary + " is a phrase",
    "",
  ])
    for (const input of [page(url), json(url)])
      await assert.rejects(reviewFirstCheck(input), (e: Error) => {
        assert(e.message && !e.message.includes(canary), e.message)
        return true
      })
  for (const extra of [{ method: "POST" }, { headers: {} }, { account: "admin" }, { usePi: true }])
    await assert.rejects(reviewFirstCheck(page("https://shop.invalid", extra)))
  await assert.rejects(reviewFirstCheck(page("https://shop.invalid", { hosts: ["https://cdn.invalid/" + canary] })), /exact origin/)
  await assert.rejects(reviewFirstCheck(page("https://shop.invalid", { screens: [] })), /screen/)
  await assert.rejects(reviewFirstCheck(json("https://shop.invalid", { status: 404 })), /Status only/)
  await assert.rejects(reviewFirstCheck(json("https://shop.invalid", { field: "version" })), /Start the required field/)
  for (const url of ["shop.invalid", "localhost:3000/a", "https://shop.invalid/how-to-pick-a-printer-in-2024-for-a-small-office",
    "https://shop.invalid/o/3f2b8c1a-9d4e-4f6a-8b7c-1d2e3f4a5b6c", "https://shop.invalid/@types/node"])
    assert(guestAddress(url).href)
  assert.equal(settings(), before)
  assert.deepEqual(caseInventory().available, [])
})

test("suggested names never reuse a site, a built-in example or an orphaned test's environment", async () => {
  reset({ "shop-invalid": { url: "https://shop.invalid/other" } })
  storeTest(["old", { target: "shop-invalid-2", goal: "Page smoke test", checks: ["smoke"] }, "old"])
  storeTest(["shop-invalid-smoke", { target: "gone", goal: "Page smoke test", checks: ["smoke"] }, "old"])
  const before = settings()
  const { review } = await reviewed(page("https://www.shop.invalid/"))
  assert.deepEqual(review.names, { site: "shop-invalid-3", test: "shop-invalid-smoke-2" })
  assert.deepEqual(review.sites, [])
  assert.deepEqual((await reviewed(page("http://sample/"))).review.names, { site: "sample-2", test: "sample-smoke" })
  const long = (await reviewed(json("https://" + "a".repeat(60) + ".invalid/api"))).review.names
  assert(long.site.length <= 48 && long.test.length <= 48 && long.test.endsWith("-api"))
  assert.equal((await reviewed(json("https://shop.invalid/api"))).review.names.test, "shop-invalid-api")
  assert.equal(settings(), before)
  for (const site of ["shop-invalid", "shop-invalid-2", "sample", "Bad Name", "constructor"]) {
    const { payload } = await reviewed(page("https://www.shop.invalid/"))
    const result = await saveFirstCheck({ ...payload, site })
    assert(!result.saved && result.reason === "name" && result.field === "site", site)
  }
  const { payload } = await reviewed(page("https://www.shop.invalid/"))
  const old = loadCase("old")
  const taken = await saveFirstCheck({ ...payload, test: "old" })
  assert(!taken.saved && taken.reason === "name" && taken.field === "test" && taken.suggestion)
  assert.deepEqual(loadCase("old"), old)
  assert.equal(settings(), before)
})

test("an existing site is reused only by choice, unchanged and without its privileges", async () => {
  const url = "https://team.invalid/home"
  reset({
    team: { url, allowModels: true, allowScripts: true, agentWritePaths: ["/drafts"], accounts: { admin: "admin.json" }, screenshots: true },
    posts: { url, readPaths: ["/search"] },
    other: { url: "https://team.invalid:8443/home" },
  })
  const before = settings()
  const fresh = await reviewed(page(url))
  assert.equal(fresh.review.site, undefined)
  assert.deepEqual(fresh.review.sites, [{ name: "team", issue: undefined }, { name: "posts", issue: "It allows POST requests." }])
  await assert.rejects(reviewFirstCheck(page(url, { site: "posts" })), /POST/)
  await assert.rejects(reviewFirstCheck(page(url, { site: "other" })), /different address/)
  await assert.rejects(reviewFirstCheck(page(url, { site: "missing" })), /no longer available/)
  const { payload, review } = await reviewed(page(url, { site: "team" }))
  assert.equal(review.names.site, "team")
  const moved = await saveFirstCheck({ ...payload, site: "other" })
  assert(!moved.saved && moved.reason === "changed")
  const cfg = config()
  cfg.environments.team!.resources = ["https://cdn.invalid"]
  saveConfig(cfg)
  const stale = await saveFirstCheck(payload)
  assert(!stale.saved && stale.reason === "changed")
  assert(!hasCase(payload.test))
  writeFileSync(configPath, before)
  assert((await saveFirstCheck(payload)).saved)
  assert.equal(settings(), before)
  const { request } = loadCase(payload.test)
  assert.equal(request.usePi, false)
  assert.equal(request.account, undefined)
  assert.deepEqual([request.checks, request.widths], [["smoke"], [390, 1280]])
  // A new site never inherits what an existing one was granted.
  const own = await reviewed(page(url))
  assert((await saveFirstCheck(own.payload)).saved)
  const made = config().environments[own.payload.site]!
  assert.deepEqual([made.allowModels, made.allowScripts, made.accounts, made.agentWritePaths, made.resources], [false, false, {}, undefined, []])
  assert.deepEqual(config().environments.team, configSchema.parse(JSON.parse(before)).environments.team)
  assert.deepEqual((await reviewed(page(url))).review.saved.map((s) => s.test).sort(), [payload.test, own.payload.test].sort())
})

test("a failed test save withdraws only the new site and a repeated save never duplicates it", async () => {
  reset({ keep: { url: "https://keep.invalid" } })
  const before = settings()
  const { payload } = await reviewed(page("https://atomic.invalid"))
  const lock = join(dataDir, "collections.json.lock")
  writeFileSync(lock, JSON.stringify({ pid: process.pid }))
  await assert.rejects(saveFirstCheck(payload), /updating collections/)
  assert.equal(settings(), before)
  assert(!hasCase(payload.test))
  assert.deepEqual(await findFirstCheck(payload), { saved: false })
  rmSync(lock)
  writeFileSync(configPath + ".lock", JSON.stringify({ pid: process.pid }))
  await assert.rejects(saveFirstCheck(payload), /updating environments/)
  rmSync(configPath + ".lock")
  const both = await Promise.all([saveFirstCheck(payload), saveFirstCheck(payload)])
  assert.deepEqual(both.map((r) => r.saved && !!r.already), [false, true])
  const saved = loadCase(payload.test)
  // The same names with different content are a collision, not a repeat.
  const other = await reviewed(page("https://atomic.invalid", { screens: ["phone"] }))
  const clash = await saveFirstCheck({ ...other.payload, site: payload.site, test: payload.test })
  assert(!clash.saved && clash.reason === "name")
  const wrong = await saveFirstCheck({ ...payload, expect: "0".repeat(64) })
  assert(!wrong.saved && wrong.reason === "changed")
  assert.deepEqual(loadCase(payload.test), saved)
  assert.deepEqual(Object.keys(config().environments), ["keep", payload.site])
  assert.deepEqual(latestRecords(), [])
})

test("a busy runner keeps the saved test and concurrent starts share one report", { timeout: 40000 }, async (t) => {
  const calls: string[] = []
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    res.setHeader("Content-Type", req.url === "/page" ? "text/html" : "application/json")
    res.end(req.url === "/page" ? "<h1>Not JSON</h1>" : '{"version":"BodyCanary"}')
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => site.close())
  const { port } = site.address() as { port: number }
  reset()
  const { payload, review } = await reviewed(json("127.0.0.1:" + port + "/status", { field: "/version" }))
  assert.equal(review.address, "http://127.0.0.1:" + port + "/status")
  assert.deepEqual(review.widths, [])
  assert.equal(review.checks.length, 4)
  const busy = join(dataDir, "active.json")
  writeFileSync(busy, JSON.stringify({ id: "other", pid: process.pid }))
  const first = await saveFirstCheck(payload, true)
  assert(first.saved && !first.report && /in progress/.test(first.problem ?? ""))
  assert.deepEqual([calls, latestRecords()], [[], []])
  rmSync(busy)
  assert.deepEqual(await findFirstCheck(payload), { saved: true, site: payload.site, test: payload.test, report: undefined })
  const started = await Promise.all([1, 2, 3].map(() => startFirstCheck(payload.site, payload.test)))
  const id = started[0]!.report!
  assert(id && started.every((s) => s.report === id), JSON.stringify(started))
  const { verified } = await open(id, true)
  assert.equal(verified?.result.ready, true, JSON.stringify(verified?.result.items))
  assert.deepEqual(calls, ["GET /status"])
  assert.doesNotMatch(JSON.stringify(getRun(verified!.result.items[0]!.rows[0]!.run!)), /BodyCanary/)
  assert.equal((await startFirstCheck(payload.site, payload.test)).report, id)
  assert.equal(((await findFirstCheck(payload)) as { report?: string }).report, id)
  assert.equal(calls.length, 1)
  // An HTML page must never satisfy "any valid JSON".
  const wrong = await reviewed(json("127.0.0.1:" + port + "/page"))
  const run = await saveFirstCheck(wrong.payload, true)
  assert(run.saved && run.report)
  assert.equal((await open(run.report, true)).verified?.result.verdict, "fail")
  // Only guest tests of this kind can be started here.
  storeTest(["journey", { target: payload.site, goal: "Buy", checks: ["render"] }, "x"])
  assert.match((await firstCheckPost("/api/first-check/start", { site: payload.site, test: "journey" }) as { problem: string }).problem, /from Apps/)
})
