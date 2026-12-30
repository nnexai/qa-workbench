import { release, saveCheck, sites, suite } from "./suite-fixture.ts"
import { hours, interrupted, minutes, report } from "./reports-fixture.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import { PNG } from "pngjs"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { config, init, loadCase, runPath, saveConfig } from "../src/local.ts"
import { editCollection, storeTest } from "../src/collections.ts"
import { editMarker } from "../src/marker.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan as planRun } from "../src/plan.ts"
import { newerRuns } from "../src/result-list.ts"
import { start } from "../src/run.ts"
import { catalog } from "../src/workspace.ts"
import { execute, prepareJob } from "../src/verify/jobs.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { finishRecord, forget, record, recordedOutcomes, startRecord } from "../src/verify/records.ts"
import { capture } from "../src/verify/repeat.ts"
import { totals } from "../src/verify/result.ts"
import { activity } from "../src/work/activity.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"

const entry = (id: string, limit?: number) => activity(limit).find((item) => item.id === id)!
const state = (id: string, limit?: number) => {
  const { attention, newer, changed } = entry(id, limit)
  return { attention, newer: newer?.id, changed }
}
const open = { attention: true, newer: undefined, changed: undefined }
const settled = (newer: string) => ({ attention: false, newer, changed: undefined })
const run = async (...deployments: unknown[]) => (await execute({ input: suite(...deployments) })).result
const ledger = join(workDir, "verifications.sqlite")
function sql(text: string, ...values: (string | null)[]) {
  const db = new DatabaseSync(ledger)
  try {
    return db.prepare(text).all(...values)
  } finally {
    db.close()
  }
}
beforeEach(() => {
  if (existsSync(ledger)) sql("DELETE FROM verification")
})

test("an edited API test cannot answer for the definition that failed", async (t) => {
  const { state: site } = await sites(t, "shop", "api")
  site.shop!.healthy = false
  const failed = await run({ environment: "shop" }, { environment: "api" })
  assert.equal(failed.verdict, "fail")
  assert.deepEqual(state(failed.id), open)

  site.shop!.healthy = true
  await saveCheck("shop", "shop-health", "Healthy after the redesign")
  const edited = await run({ environment: "shop" })
  assert.equal(edited.verdict, "pass")
  assert.deepEqual(state(failed.id), { ...open, changed: edited.id })

  // Saving the original test again restores the same definition.
  await saveCheck("shop", "shop-health")
  const passed = await run({ environment: "shop" })
  assert.deepEqual(state(failed.id), settled(passed.id))

  // The definitions stay in the private selection and do not affect a repeat.
  assert(!JSON.stringify(record(passed.id).result).includes("definition"))
  const { stamp } = await prepareJob({ repeat: passed.id })
  assert.equal((await execute({ repeat: passed.id, expect: stamp })).result.verdict, "pass")

  // An index never opens the evidence. Opening the report does.
  const before = entry(passed.id)
  for (const item of passed.items) for (const row of item.rows) rmSync(runPath(row.run!), { recursive: true })
  assert.deepEqual(entry(passed.id), before)
})

test("a skipped test cannot take a failure off Needs attention when the app moves", async (t) => {
  const { calls, state: site } = await sites(t, "shop", "other", "replacement")
  const target = { environment: "shop", release }
  site.shop!.healthy = false
  const failed = await run(target)
  assert.equal(failed.verdict, "fail")

  // The new deployment has the same release ID but a different address.
  const settings = config()
  settings.environments.shop!.url = site.replacement!.url
  saveConfig(settings)
  calls.length = 0
  const skipped = await run(target, { environment: "other", release })
  const row = skipped.items[0]!.rows[0]!
  assert.equal(skipped.verdict, "inconclusive")
  assert.deepEqual([row.status, row.run], ["review", undefined])
  assert(!calls.some((path) => /^(shop|replacement) \/health$/.test(path)))
  assert.deepEqual(state(failed.id), open)

  // A pass after re-saving the test on the new host still cannot speak for
  // the old host. Returning it to the original host and passing can.
  await saveCheck("shop", "shop-health")
  const changed = await run(target)
  assert.equal(changed.verdict, "pass")
  assert.deepEqual(state(failed.id), { ...open, changed: changed.id })
  settings.environments.shop!.url = site.shop!.url
  saveConfig(settings)
  site.shop!.healthy = true
  await saveCheck("shop", "shop-health")
  const fixed = await run(target)
  assert.equal(fixed.verdict, "pass")
  assert.deepEqual(state(failed.id), settled(fixed.id))
})

test("a pass without a confirmed release is still an open check", async (t) => {
  const { state: site } = await sites(t, "shop", "api")
  const shop = site.shop!
  shop.healthy = false
  const failed = await run({ environment: "shop", release })
  assert.equal(failed.verdict, "fail")
  shop.healthy = true

  // The build changes while the test runs.
  shop.hold = (path) => { if (path === "/health") shop.build = "rc-3" }
  const moved = await run({ environment: "shop", release })
  assert.deepEqual([moved.verdict, moved.items[0]!.rows[0]!.status], ["inconclusive", "pass"])
  assert.deepEqual(state(failed.id), open)
  assert.deepEqual(entry(moved.id).checks, { passed: 1, total: 1 })
  const releases = (id: string) => {
    const r = entry(id)
    assert("targets" in r)
    return r.targets.map((t) => t.release)
  }
  assert.deepEqual(releases(moved.id), [{ expected: "rc-2", confirmed: false }])

  // It stays up for this site, then changes before the suite ends.
  shop.build = "rc-2"
  shop.hold = undefined
  site.api!.hold = (path) => { if (path === "/health") shop.build = "rc-3" }
  const input = { ...suite({ environment: "shop", release }, { environment: "api", release }), releaseWindow: true }
  const { result: late } = await execute({ input })
  assert.deepEqual(late.items.map((i) => [i.verdict, i.release?.after?.status, i.rows[0]!.status]),
    [["inconclusive", "match", "pass"], ["pass", "match", "pass"]])
  assert.deepEqual(state(failed.id), open)
  assert.deepEqual(state(moved.id), open)
  assert.deepEqual(releases(late.id), [{ expected: "rc-2", confirmed: false }, { expected: "rc-2", confirmed: true }])

  shop.build = "rc-2"
  site.api!.hold = undefined
  const passed = await run({ environment: "shop", release })
  for (const { id } of [failed, moved, late]) assert.deepEqual(state(id), settled(passed.id))
})

test("a collection test that was saved again starts over in that collection", async (t) => {
  const { state: site } = await sites(t, "shop")
  editCollection({ op: "create", id: "smoke", title: "Smoke", tests: ["shop-health"] })
  const input = { format: "qa.verify/v1", collections: ["smoke"] }
  site.shop!.healthy = false
  const { result: failed } = await execute({ input })
  assert.equal(failed.verdict, "fail", JSON.stringify(failed.items))
  site.shop!.healthy = true
  const { result: passed } = await execute({ input })
  assert.deepEqual(state(failed.id), settled(passed.id))
  forget(passed.id)
  await saveCheck("shop", "shop-health", "Healthy after the redesign")
  const { result: edited } = await execute({ input })
  assert.equal(edited.verdict, "pass")
  assert.deepEqual(state(failed.id), { ...open, changed: edited.id })
  // The same test in a deployment check is another subject.
  await run({ environment: "shop" })
  assert.deepEqual(state(failed.id), { ...open, changed: edited.id })
})

// Use the real receipt, screenshots and ledger. Only the emulator is absent.
function phone(ago: number, journey: string, status: "pass" | "fail", build?: string, stopped = false) {
  const id = randomUUID()
  const at = (n: number) => new Date(Date.now() - n).toISOString()
  mkdirSync(phoneDir(id), { recursive: true })
  writeFileSync(join(phoneDir(id), "01.png"), PNG.sync.write(new PNG({ width: 540, height: 1140 })))
  const plan = {
    name: "first-launch", title: "First launch", package: "com.example.app", version: "1.0", sha256: hash(build ?? id),
    size: 100, identity: hash(journey), steps: [{ action: "visible" as const, title: "See Welcome" }],
  }
  const { target } = phoneResult(id, plan, {
    observations: [{ index: 0, title: "See Welcome", status, reason: "Observed.", image: "01.png" }],
  }, "proof/01/", stopped)
  const base = { id, title: "Phone", stamp: hash(id), started: at(ago) }
  startRecord({ ...base, targets: [{ kind: "android", id: plan.name, title: plan.title, phase: "measured" }] })
  const items = [JSON.parse(JSON.stringify(target))]
  finishRecord(id, { ...base, format: "qa.verification/v1", ended: at(ago - 1000), ...totals(items), items })
  return id
}

test("a changed Android journey starts over, even when its steps look the same", () => {
  const failed = phone(5 * hours, "original", "fail")
  const changed = phone(4 * hours, "edited", "pass")
  assert.deepEqual(state(failed), { ...open, changed })
  const passed = phone(3 * hours, "original", "pass")
  phone(2 * hours, "edited", "pass")
  assert.deepEqual(state(failed), settled(passed))
})

test("a record that changed supplies no answer and asks for attention itself", () => {
  const failed = report({ ago: 5 * hours, sites: [{ id: "shop", checks: { cart: "fail" } }] })
  const other = report({ ago: 4 * hours, sites: [{ id: "admin", checks: { cart: "pass" } }] })
  const newer = report({ ago: 3 * hours, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  assert.deepEqual(state(failed), settled(newer))
  const [saved] = sql("SELECT * FROM verification WHERE id=?", newer) as Record<string, string | null>[]
  const text = saved!.result!
  const set = (column: string, value: string | null) => sql("UPDATE verification SET " + column + "=? WHERE id=?", value, newer)

  // Each edit is well formed and follows a cached read of the original.
  const [swapped] = sql("SELECT result FROM verification WHERE id=?", other) as { result: string }[]
  const edits: [string, string | null][] = [
    ["result", text.replace('"title":"cart"', '"title":"Cart"')],
    ["result", swapped!.result],
    ["result", null],
    ["verdict", null],
    ["verdict", "review"],
    ["progress", saved!.progress!.replace('"id":"shop"', '"id":"store"')],
  ]
  for (const [column, value] of edits) {
    assert.notEqual(value, saved![column])
    set(column, value)
    assert.deepEqual(state(failed), open, column)
    assert.deepEqual([entry(newer).unreadable, entry(newer).attention, entry(newer).checks], [true, true, undefined], column)
    set(column, saved![column]!)
    assert.deepEqual(state(failed), settled(newer), column)
    assert.deepEqual([entry(newer).unreadable, entry(newer).attention], [undefined, false])
  }

  // Unknown failures cannot be matched, so no later pass closes them.
  sql("UPDATE verification SET result=NULL WHERE id=?", failed)
  assert.deepEqual(state(failed), open)

  // A changed result from before digests were stored is still held to its request.
  sql("UPDATE verification SET result=?,progress=json_remove(progress,'$.digest') WHERE id=?", swapped!.result, newer)
  assert.equal(entry(newer).unreadable, true)
})

test("a check that finished before the failure did not repeat it", () => {
  const failed = report({ ago: 60 * minutes, took: 30 * minutes, sites: [{ id: "shop", checks: { cart: "fail" } }] })
  report({ ago: 50 * minutes, took: minutes, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  assert.deepEqual(state(failed), open)
  const passed = report({ ago: 20 * minutes, sites: [{ id: "shop", checks: { cart: "pass" } }] })
  assert.deepEqual(state(failed), settled(passed))
  // An interrupted report can be closed long after it stopped.
  const lost = interrupted({ ago: 40 * minutes, sites: [{ id: "shop", checks: {} }] })
  assert.deepEqual(state(lost), settled(passed))
})

test("an interrupted or blocked report waits for the tests it was going to run", async (t) => {
  await sites(t, "shop", "api")
  await saveCheck("shop", "shop-cart")
  async function stopped(...deployments: unknown[]) {
    const input = suite(...deployments)
    const preview = await previewVerification(input)
    const id = randomUUID()
    const { title, stamp, subjects } = preview
    const targets = subjects.map(({ kind, id, title }) => ({ kind, id, title, phase: "pending" as const }))
    startRecord({ id, title, stamp, started: new Date().toISOString(), targets }, capture(id, input, preview))
    finishRecord(id, undefined, "Interrupted.")
    return id
  }
  const whole = await stopped({ environment: "shop" })
  const one = await stopped({ environment: "shop", tests: ["shop-cart"] })
  const blocked = await run({ environment: "shop", tests: ["shop-cart", "not-saved"] })
  assert.deepEqual([blocked.verdict, blocked.items[0]!.rows.length], ["inconclusive", 0])
  const part = await run({ environment: "shop", tests: ["shop-cart"] })
  assert.deepEqual(state(one), settled(part.id))
  assert.deepEqual(state(whole), open)
  assert.deepEqual(state(blocked.id), open)
  const full = await run({ environment: "shop" })
  assert.deepEqual(state(whole), settled(full.id))
  assert.deepEqual(state(blocked.id), open)

  // An edited selection cannot say which definitions were tested.
  sql("UPDATE verification SET selection=replace(selection,'shop-health','shop-other') WHERE id=?", full.id)
  assert.deepEqual(state(whole), open)
  assert.deepEqual([entry(full.id).attention, entry(full.id).unreadable, entry(full.id).checks?.total], [false, undefined, 2])

  // A test that cannot run as saved is still one that the report set out to run.
  storeTest(["shop-cart", loadCase("shop-cart").request, "0".repeat(64)])
  const partly = await stopped({ environment: "shop" })
  await run({ environment: "shop", tests: ["shop-health"] })
  assert.deepEqual(state(partly), open)
  await saveCheck("shop", "shop-cart")
  const cart = await run({ environment: "shop", tests: ["shop-cart"] })
  assert.deepEqual(state(partly), settled(cart.id))
})

test("polling validates each saved record once and forgets reports it no longer lists", () => {
  const ids = [3, 2, 1].map((n) => report({ ago: n * hours, sites: [{ id: "shop", checks: { cart: "pass" } }] }))
  const first = recordedOutcomes(ids)
  assert.equal(first.size, 3)
  for (const id of ids) assert.equal(recordedOutcomes(ids).get(id), first.get(id))
  recordedOutcomes(ids.slice(1))
  assert.notEqual(recordedOutcomes(ids).get(ids[0]!), first.get(ids[0]!))
  assert.deepEqual(recordedOutcomes(ids).get(ids[0]!), first.get(ids[0]!))
  assert.equal(recordedOutcomes([]).size, 0)
})

test("partial reruns settle a report only once they answer every check between them", () => {
  const shop = (ago: number, checks: Record<string, "pass" | "fail" | "review" | "inconclusive">, id = "shop") =>
    report({ ago: ago * hours, sites: [{ id, checks }] })
  const failed = shop(20, { cart: "fail", login: "fail", search: "review", home: "pass" })
  shop(19, { cart: "pass" })
  shop(18, { login: "pass", home: "pass" })
  // The same names on another site and a check without a result fill no gap.
  shop(17, { search: "pass" }, "admin")
  shop(16, { search: "inconclusive" })
  assert.deepEqual(state(failed), open)
  const last = shop(15, { search: "pass" })
  assert.deepEqual(entry(failed).newer, { id: last, status: "pass" })

  // Each check has its own latest result. The report that broke it again is named.
  const broken = shop(14, { cart: "fail" })
  shop(13, { login: "pass" })
  assert.deepEqual(entry(failed).newer, { id: broken, status: "fail" })
  assert.deepEqual(state(broken), open)
  const fixed = shop(12, { cart: "pass" })
  assert.deepEqual(state(broken), settled(fixed))
  assert.equal(entry(failed).newer?.status, "pass")

  // Losing one of the partial reports opens the check that only it answered.
  forget(last)
  assert.deepEqual(state(failed), open)
})

test("a partial rerun of an edited test leaves only that check open", async (t) => {
  const { state: site } = await sites(t, "shop")
  await saveCheck("shop", "shop-cart")
  site.shop!.healthy = false
  const failed = await run({ environment: "shop" })
  site.shop!.healthy = true
  await saveCheck("shop", "shop-health", "Healthy after the redesign")
  const edited = await run({ environment: "shop", tests: ["shop-health"] })
  await run({ environment: "shop", tests: ["shop-cart"] })
  assert.deepEqual(state(failed.id), { ...open, changed: edited.id })
  await saveCheck("shop", "shop-health")
  const original = await run({ environment: "shop", tests: ["shop-health"] })
  assert.deepEqual(state(failed.id), settled(original.id))
})

test("a pass on an older Android build cannot settle a failure on a newer one", () => {
  phone(9 * hours, "original", "pass", "v1")
  const failed = phone(8 * hours, "original", "fail", "v2")
  phone(7 * hours, "original", "pass", "v1")
  assert.deepEqual(state(failed), open)
  // The reverse is an ordinary fix, even if the old build failed again later.
  const old = phone(6 * hours, "original", "fail", "v1")
  const same = phone(5 * hours, "original", "pass", "v2")
  assert.deepEqual([state(failed), state(old)], [settled(same), settled(same)])
  forget(same)
  const fixed = phone(4 * hours, "original", "pass", "v3")
  assert.deepEqual([state(failed), state(old)], [settled(fixed), settled(fixed)])
})

test("a named release is not settled by an older one or by a check that names none", async (t) => {
  const { state: site } = await sites(t, "shop")
  const shop = site.shop!
  const tests = ["shop-health"]
  const on = async (build: string) => {
    shop.build = build
    return run({ environment: "shop", tests, release: { ...release, expected: build } })
  }
  // This one waited for a release that was not deployed yet. It tested nothing.
  shop.build = "rc-1"
  const early = await run({ environment: "shop", tests, release: { ...release, expected: "rc-3" } })
  assert.equal(early.verdict, "inconclusive")
  assert.equal((await on("rc-1")).verdict, "pass")
  shop.healthy = false
  const failed = await on("rc-2")
  assert.equal(failed.verdict, "fail")
  shop.healthy = true
  await on("rc-1")
  assert.deepEqual(state(failed.id), open)
  // It might be any build.
  assert.equal((await run({ environment: "shop", tests })).verdict, "pass")
  assert.deepEqual(state(failed.id), open)
  const fixed = await on("rc-3")
  assert.deepEqual([state(failed.id), state(early.id)], [settled(fixed.id), settled(fixed.id)])

  // A check that named no release accepts any later one.
  shop.healthy = false
  const plain = await run({ environment: "shop", tests })
  shop.healthy = true
  const again = await on("rc-3")
  assert.deepEqual(state(plain.id), settled(again.id))
})

test("a rollback cannot settle a failure when the older build was first seen in a report without an answer", async (t) => {
  const { state: site } = await sites(t, "shop", "api")
  const shop = site.shop!
  const check = (expected: string) => ({ environment: "shop", tests: ["shop-health"], release: { ...release, expected } })
  const on = async (build: string, healthy = true) => {
    Object.assign(shop, { build, healthy, hold: undefined })
    return run(check(build))
  }
  const first: Record<string, () => Promise<string>> = {
    // The next build arrives while the tests of this one run.
    moved: async () => {
      Object.assign(shop, { build: "rc-1", healthy: true })
      shop.hold = (path) => { if (path === "/health") shop.build = "rc-2" }
      const result = await run(check("rc-1"))
      assert.equal(result.verdict, "inconclusive")
      return result.id
    },
    // This site finished, then someone stopped the suite.
    stopped: async () => {
      Object.assign(shop, { build: "rc-1", healthy: true, hold: undefined })
      const stop = new AbortController()
      site.api!.hold = () => stop.abort()
      const { result } = await execute({ input: suite(check("rc-1"), { environment: "api", tests: ["api-health"] }) }, { signal: stop.signal })
      assert.deepEqual([result.verdict, result.items[0]!.verdict], ["cancelled", "pass"])
      return result.id
    },
    // The coordinator exited after a run had started, so there is no result.
    interrupted: async () => {
      const { id } = await on("rc-1")
      sql("UPDATE verification SET verdict=NULL,result=NULL,error='Interrupted',progress=json_remove(progress,'$.digest') WHERE id=?", id)
      return id
    },
  }
  for (const [name, see] of Object.entries(first))
    await t.test(name, async () => {
      if (existsSync(ledger)) sql("DELETE FROM verification")
      await see()
      const failed = await on("rc-2", false)
      assert.equal(failed.verdict, "fail")
      assert.equal((await on("rc-1")).verdict, "pass")
      // The list can end before the report that first tested the older build.
      for (const limit of [2, undefined]) assert.deepEqual(state(failed.id, limit), open)
      const fixed = await on("rc-3")
      for (const limit of [3, undefined]) assert.deepEqual(state(failed.id, limit), settled(fixed.id))
    })
  await t.test("never deployed", async () => {
    sql("DELETE FROM verification")
    // Waiting for a build does not date it. No test ran, so this is a new one.
    Object.assign(shop, { build: "rc-0", healthy: true, hold: undefined })
    const early = await run(check("rc-1"))
    assert.deepEqual([early.verdict, early.items[0]!.rows.flatMap((row) => row.run ?? [])], ["inconclusive", []])
    const failed = await on("rc-2", false)
    const passed = await on("rc-1")
    for (const limit of [2, undefined]) assert.deepEqual(state(failed.id, limit), settled(passed.id))
  })
})

test("only the same path on the site can settle a failure of a guest page or endpoint", { timeout: 60000 }, async (t) => {
  init()
  const site = { build: "rc-2", healthy: true, moved: false }
  const server = createServer((req, res) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    if (req.url === "/build") return json(200, { version: site.build })
    if (req.url === "/api/status") return json(site.healthy ? 200 : 503, { ok: site.healthy })
    if (req.url === "/delivery" && site.moved) return res.writeHead(302, { location: "/" }).end()
    if (req.url !== "/" && req.url !== "/delivery") return res.writeHead(204).end()
    res.writeHead(200, { "content-type": "text/html" }).end(
      '<!doctype html><html lang="en"><title>Shop</title><meta name="viewport" content="width=device-width"><main><h1>Shop</h1><button style="min-height:44px">Browse</button></main></html>')
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address() as AddressInfo
  saveConfig(configSchema.parse({ environments: { paths: {
    url: "http://127.0.0.1:" + port + "/", widths: [390],
    sources: { build: { kind: "http", path: "/build", title: "Build id", format: "json" } },
  } } }))
  // A saved name can move to another path. It is then another check.
  const save = async (name: string, request: object) => {
    const p = await planRun({ target: "paths", usePi: false, environmentData: false, ...request })
    storeTest([name, frozen(p), p.revision])
  }
  const status = { id: "http-status", title: "HTTP status", read: { source: "entry", op: "status", value: 200 } }
  const api = (path?: string) => save("status", {
    goal: "The endpoint " + (path ?? "/") + " returns HTTP 200.", path, responseOnly: true, probes: [status] })
  const page = (path?: string) => save("page", {
    goal: "Page smoke test" + (path ? " of " + path : ""), path, checks: ["smoke"] })
  const check = () => run({ environment: "paths", tests: ["status", "page"], release })
  await api("/api/status")
  await page("/delivery")
  Object.assign(site, { healthy: false, moved: true })
  const failed = await check()
  const verdicts = (r: typeof failed) => r.items[0]!.rows.map((row) => row.status)
  assert.deepEqual(verdicts(failed), ["fail", "inconclusive"], JSON.stringify(failed.items))

  await api()
  await page()
  const start = await check()
  assert.deepEqual(verdicts(start), ["pass", "pass"], JSON.stringify(start.items))
  assert.deepEqual(state(failed.id), { ...open, changed: start.id })
  // The original report cannot be repeated against the moved tests.
  const blocked = (await prepareJob({ repeat: failed.id })).subjects[0]!
  assert("blocked" in blocked && /saved journeys changed/.test(blocked.blocked))

  await api("/api/status")
  await page("/delivery")
  Object.assign(site, { healthy: true })
  const half = await check()
  assert.deepEqual(verdicts(half), ["pass", "inconclusive"])
  assert.equal(state(failed.id).attention, true)
  site.moved = false
  const passed = await check()
  assert.equal(passed.verdict, "pass", JSON.stringify(passed.items))
  assert.deepEqual(state(failed.id), settled(passed.id))
})

test("a stopped phone journey still dates its APK", () => {
  phone(9 * hours, "original", "pass", "v1", true)
  const failed = phone(8 * hours, "original", "fail", "v2")
  phone(7 * hours, "original", "pass", "v1")
  assert.deepEqual(state(failed), open)
  const fixed = phone(6 * hours, "original", "pass", "v3")
  assert.deepEqual(state(failed), settled(fixed))
})

test("an APK keeps its place when the report that first tested it is no longer listed", () => {
  const first = phone(9 * hours, "original", "pass", "v1", true)
  const failed = phone(8 * hours, "original", "fail", "v2")
  phone(7 * hours, "original", "pass", "v1")
  // Reports from before the builds were indexed are read once.
  sql("DELETE FROM tested_builds")
  for (const limit of [2, 3, undefined]) assert.deepEqual(state(failed, limit), open)
  assert.equal(sql("SELECT report FROM tested_builds").length, 3)

  // Later polls date the build without opening that report again.
  sql("UPDATE verification SET result='{' WHERE id=?", first)
  assert.deepEqual(state(failed, 2), open)

  const fixed = phone(6 * hours, "original", "pass", "v3")
  for (const limit of [3, undefined]) assert.deepEqual(state(failed, limit), settled(fixed))
})

test("removing a report removes the builds it tested and leaves the date to the others", () => {
  const first = phone(9 * hours, "original", "pass", "v1")
  const second = phone(8 * hours, "original", "pass", "v1", true)
  const failed = phone(7 * hours, "original", "fail", "v2")
  const rollback = phone(6 * hours, "original", "pass", "v1")
  assert.deepEqual(state(failed, 2), open)
  const indexed = () => sql("SELECT report FROM tested_builds ORDER BY started").map((row) => row.report)
  assert.deepEqual(indexed(), [first, second, failed, rollback])
  forget(first)
  assert.deepEqual(indexed(), [second, failed, rollback])
  assert.deepEqual(state(failed, 2), open)

  // Nothing here remembers that v1 was older once its last report is gone.
  forget(second)
  for (const limit of [2, undefined]) assert.deepEqual(state(failed, limit), settled(rollback))
  forget(rollback)
  forget(failed)
  assert.deepEqual(activity(), [])
  assert.deepEqual(indexed(), [])
})

test("a damaged report outside the list neither dates a build nor stops the rest", () => {
  const damaged = phone(9 * hours, "original", "pass", "v1")
  sql("UPDATE verification SET result='{' WHERE id=?", damaged)
  phone(8 * hours, "original", "pass", "v1")
  const failed = phone(7 * hours, "original", "fail", "v2")
  phone(6 * hours, "original", "pass", "v1")
  for (const limit of [2, 2, undefined]) assert.deepEqual(state(failed, limit), open)
  assert.deepEqual(sql("SELECT report FROM tested_builds WHERE report=?", damaged), [])
  assert.equal(entry(damaged).unreadable, true)
})

test("a withdrawn expectation neither answers for a failure nor keeps one open", async (t) => {
  const { state: site } = await sites(t, "shop")
  await saveCheck("shop", "shop-cart")
  const withdraw = (id: string, on = true) => editMarker({ id, correction: on ? { reason: "wrong-expectation" } : null })
  site.shop!.healthy = false
  const failed = await run({ environment: "shop" })
  site.shop!.healthy = true
  const passed = await run({ environment: "shop" })
  assert.deepEqual(state(failed.id), settled(passed.id))
  const [cart, health] = passed.items[0]!.rows
  withdraw(cart!.run!)
  assert.deepEqual(state(failed.id), open)
  withdraw(cart!.run!, false)
  assert.deepEqual(state(failed.id), settled(passed.id))

  // The reviewer withdraws one wrong expectation, then the other.
  forget(passed.id)
  const rows = new Map(failed.items[0]!.rows.map((r) => [r.id, r.run!]))
  withdraw(rows.get(cart!.id)!)
  assert.deepEqual(state(failed.id), open)
  withdraw(rows.get(health!.id)!)
  assert.deepEqual(state(failed.id), { attention: false, newer: undefined, changed: undefined })
  assert.equal(entry(failed.id).status, "fail")
  writeFileSync(join(runPath(rows.get(cart!.id)!), "marker.json"), "{")
  assert.deepEqual(state(failed.id), open)
})

test("stopping a suite does not hide a failure it already measured", async (t) => {
  const { state: site } = await sites(t, "shop", "api")
  site.shop!.healthy = false
  const stop = new AbortController()
  site.api!.hold = () => stop.abort()
  const input = suite({ environment: "shop", tests: ["shop-health"] }, { environment: "api" })
  const { result } = await execute({ input }, { signal: stop.signal })
  assert.deepEqual([result.verdict, result.items[0]!.verdict], ["cancelled", "fail"])
  assert.deepEqual(state(result.id), open)
  // Only the failure needs an answer. Nobody asked for the rest any more.
  site.shop!.healthy = true
  site.api!.hold = undefined
  const passed = await run({ environment: "shop", tests: ["shop-health"] })
  assert.deepEqual(state(result.id), settled(passed.id))

  const cut = new AbortController()
  site.shop!.hold = () => cut.abort()
  const { result: clean } = await execute({ input }, { signal: cut.signal })
  assert.equal(clean.verdict, "cancelled")
  assert.equal(entry(clean.id).attention, false)
  assert.equal(entry(phone(hours, "original", "fail", "v1", true)).attention, true)
  assert.equal(entry(phone(hours, "original", "pass", "v1", true)).attention, false)
})

test("a single run of an edited saved test cannot answer for the version that failed", async (t) => {
  const { state: site } = await sites(t, "shop")
  const single = async () => start(await planRun(loadCase("shop-health").request), { saved: "shop-health" }).done
  const newer = (id: string) => newerRuns(catalog(undefined, false).runs).get(id)?.id
  site.shop!.healthy = false
  const failed = await single()
  assert.equal(failed.verdict, "fail")
  site.shop!.healthy = true
  await saveCheck("shop", "shop-health", "Healthy after the redesign")
  const edited = await single()
  assert.equal(edited.verdict, "pass")
  // Both have the same name, goal, site, widths and number of checks.
  assert.equal(edited.plan.goal, failed.plan.goal)
  assert.deepEqual([edited.plan.widths, edited.coverage.required], [failed.plan.widths, failed.coverage.required])
  assert.equal(newer(failed.id), undefined)

  // Replanning a repeat keeps its link to the previous run. A changed
  // definition must not settle that failure through the link either.
  const changed = await start(await planRun(loadCase("shop-health").request), { previous: failed.id }).done
  assert.equal(changed.verdict, "pass")
  assert.equal(newer(failed.id), undefined)

  await saveCheck("shop", "shop-health")
  const passed = await single()
  assert.equal(newer(failed.id), passed.id)
})

test("repeating an unsaved run can settle only the original checks", async (t) => {
  const { state: site } = await sites(t, "shop")
  const check = () => planRun(loadCase("shop-health").request)
  site.shop!.healthy = false
  const failed = await start(await check()).done
  assert.equal(failed.verdict, "fail")
  site.shop!.healthy = true
  await saveCheck("shop", "shop-health", "Healthy after the redesign")
  const again = () => newerRuns(catalog(undefined, false).runs).get(failed.id)
  const changed = await start(await check(), { previous: failed.id }).done
  assert.equal(changed.verdict, "pass")
  assert.equal(again(), undefined)
  await saveCheck("shop", "shop-health")
  const repeated = await start(await check(), { previous: failed.id }).done
  assert.equal(again()?.id, repeated.id)
})
