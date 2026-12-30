import { release, saveCheck, sites, suite } from "./suite-fixture.ts"
import { hours, interrupted, minutes, report } from "./reports-fixture.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import { PNG } from "pngjs"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { runPath } from "../src/local.ts"
import { editCollection } from "../src/collections.ts"
import { execute, prepareJob } from "../src/verify/jobs.ts"
import { previewVerification } from "../src/verify/plan.ts"
import { finishRecord, forget, record, recordedOutcomes, startRecord } from "../src/verify/records.ts"
import { capture } from "../src/verify/repeat.ts"
import { totals } from "../src/verify/result.ts"
import { activity } from "../src/work/activity.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"

const entry = (id: string) => activity().find((item) => item.id === id)!
const state = (id: string) => {
  const { attention, newer, changed } = entry(id)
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
function phone(ago: number, journey: string, status: "pass" | "fail") {
  const id = randomUUID()
  const at = (n: number) => new Date(Date.now() - n).toISOString()
  mkdirSync(phoneDir(id), { recursive: true })
  writeFileSync(join(phoneDir(id), "01.png"), PNG.sync.write(new PNG({ width: 540, height: 1140 })))
  const plan = {
    name: "first-launch", title: "First launch", package: "com.example.app", version: "1.0", sha256: hash(id),
    size: 100, identity: hash(journey), steps: [{ action: "visible" as const, title: "See Welcome" }],
  }
  const { target } = phoneResult(id, plan, {
    observations: [{ index: 0, title: "See Welcome", status, reason: "Observed.", image: "01.png" }],
  }, "proof/01/")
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
