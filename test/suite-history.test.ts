import { release, saveCheck, sites, suite } from "./suite-fixture.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import { phoneDir } from "../src/android/evidence.ts"
import { removeRun } from "../src/run.ts"
import { execute } from "../src/verify/jobs.ts"
import { deploymentRecords, finishRecord, forget, latestRecords, startRecord } from "../src/verify/records.ts"
import { historySubjects, releaseHistory } from "../src/verify/release-history.ts"
import { totals, type Target, type Verification } from "../src/verify/result.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"
import { next, plan } from "./phone-diff-fixture.ts"
import { suiteRun, unfinished } from "./suite-history-fixture.ts"

const site = (id: string) => releaseHistory({ kind: "environment", id })
const phone = () => releaseHistory({ kind: "android", id: "notes" })
const states = (h: ReturnType<typeof site>) => Object.fromEntries(h.tests.map((t) => [t.id, t.state]))
const run = (v: Verification, id: string, row = 0) => v.items.find((t) => t.id === id)!.rows[row]!.run!
const verdicts = () => historySubjects().subjects.map((s) => s.kind + " " + s.id + " " + s.recorded)
const all = ["pass", "pass", "pass", "pass"] as const

beforeEach(() => { for (const { id } of latestRecords(-1)) forget(id) })

test("every target of a suite has its own history and verdict", async (t) => {
  const { calls, state } = await sites(t, "shop", "api")
  const both = [{ environment: "shop" }, { environment: "api" }]
  const first = await suiteRun({ sites: both, marks: [...all], title: "Release 1" })
  assert.equal(first.verdict, "pass")
  assert.deepEqual(verdicts(), ["android notes pass", "environment shop pass", "environment api pass"])
  state.api!.healthy = false
  const second = await suiteRun({ sites: both, marks: [...all], app: next, title: "Release 2" })
  assert.equal(second.verdict, "fail")
  const visits = calls.length
  // The page opens at the target that failed, not at the first in the file.
  assert.deepEqual(verdicts(), ["environment api fail", "android notes pass", "environment shop pass"])

  const shop = site("shop")
  assert.equal(shop.answer, "clear")
  assert.deepEqual(states(shop), { "shop-health": "steady" })
  assert.deepEqual(shop.tests[0]!.points.map((p) => p.run), [run(second, "shop"), run(first, "shop")])
  assert.equal(shop.reports[0]!.recorded, "pass")
  assert.deepEqual(shop.reports[0]!.suite, {
    targets: 3, recorded: "fail",
    others: [{ kind: "android", id: "notes", recorded: "pass" }, { kind: "environment", id: "api", recorded: "fail" }],
  })
  const api = site("api")
  assert.equal(api.answer, "regressed")
  assert.equal(api.reports[0]!.recorded, "fail")
  assert.deepEqual(api.reports[0]!.regressed, ["api-health"])
  assert.deepEqual(api.affected, ["api-health"])
  const app = phone()
  assert.equal(app.answer, "clear")
  assert.equal(app.reports[0]!.recorded, "pass")
  assert.equal(app.reports[0]!.build?.same, false)
  assert.deepEqual(app.tests.map((t) => t.id), ["step-01", "step-02", "step-03", "step-04"])

  // A check of one site alone continues its history. It is not a suite.
  state.api!.healthy = true
  const { result: alone } = await execute({ input: { format: "qa.verify/v1", environment: "api" } })
  const fixed = site("api")
  assert.equal(fixed.answer, "clear")
  assert.deepEqual(states(fixed), { "api-health": "recovered" })
  assert.equal(fixed.reports[0]!.suite, undefined)
  assert.equal(fixed.reports[1]!.suite?.recorded, "fail")
  assert.equal(site("shop").reports.some((r) => r.id === alone.id), false)
  assert.equal(phone().reports.length, 2)

  // Lost evidence weakens only the target it belongs to.
  removeRun(run(second, "shop"))
  assert.equal(site("shop").answer, "unknown")
  assert.equal(site("shop").reports[0]!.unverified, 1)
  assert.equal(site("api").answer, "clear")
  assert.equal(phone().answer, "clear")
  rmSync(join(phoneDir(second.id), "03.png"))
  assert.equal(phone().answer, "unknown")
  assert.equal(phone().reports[0]!.unverified, 4)
  assert.equal(site("api").tests[0]!.points[1]!.outcome, "fail")
  assert.equal(calls.length, visits + 1)
})

test("a test name that moved to another site never joins the two results", async (t) => {
  const { state } = await sites(t, "east", "west")
  const both = [{ environment: "east" }, { environment: "west" }]
  await saveCheck("east", "shared")
  await suiteRun({ sites: both })
  await saveCheck("west", "shared")
  state.west!.healthy = false
  const moved = await suiteRun({ sites: both })
  const west = site("west").tests.find((t) => t.id === "shared")!
  assert.deepEqual([west.state, west.points.length, west.points[0]!.run], ["unmatched", 1, run(moved, "west", 0)])
  const east = site("east").tests.find((t) => t.id === "shared")!
  assert.deepEqual([east.state, east.saved, east.points.length], ["retired", "removed", 1])
  assert.deepEqual(site("east").reports[0]!.omitted, ["shared"])
})

test("an unfinished, changed or cancelled suite never supplies a verdict", async (t) => {
  const { state } = await sites(t, "one", "two")
  const both = [{ environment: "one" }, { environment: "two" }]
  const done = await suiteRun({ sites: both, marks: [...all] })
  await suiteRun({ sites: both, marks: [...all] })
  const active = unfinished(done, ["measured", "running", "pending"])
  assert.deepEqual(verdicts(), ["android notes undefined", "environment one undefined", "environment two undefined"])
  for (const [h, target] of [[phone(), "measured"], [site("one"), "running"], [site("two"), "pending"]] as const) {
    assert.equal(h.answer, "partial")
    assert.deepEqual([h.attempt?.id, h.attempt?.target, h.attempt?.suite], [active.id, target, true])
    assert.deepEqual([h.reports[0]!.recorded, h.reports[0]!.suite?.recorded, h.reports[0]!.tests], [undefined, undefined, 0])
    assert.notEqual(h.latest, active.id)
  }
  active.interrupt()
  assert.equal(site("one").attempt?.phase, "interrupted")
  forget(active.id)

  // A suite stopped at one site keeps the results before it.
  const controller = new AbortController()
  state.two!.hold = () => controller.abort()
  const { result: stopped } = await execute({ input: suite(...both) }, { signal: controller.signal })
  state.two!.hold = undefined
  assert.equal(stopped.verdict, "cancelled")
  assert.equal(site("one").answer, "clear")
  assert.deepEqual([site("one").reports[0]!.recorded, site("two").reports[0]!.recorded], ["pass", "cancelled"])
  assert.deepEqual(states(site("two")), { "two-health": "gap" })
  // The phone was not part of it.
  assert.equal(phone().reports.some((r) => r.id === stopped.id), false)

  const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
  db.prepare("UPDATE verification SET result=json_set(result,'$.items[1].verdict','pass','$.verdict','pass') WHERE id=?").run(stopped.id)
  db.close()
  for (const id of ["one", "two"]) {
    const [report] = site(id).reports
    assert.match(report!.issue!, /changed since completion/)
    assert.deepEqual([report!.recorded, report!.suite?.recorded, report!.suite?.others[0]!.recorded], [undefined, undefined, undefined])
  }
  assert.deepEqual(verdicts().slice(0, 2), ["environment one undefined", "environment two undefined"])
})

test("a target that did not pass is never clear because its tests did", async (t) => {
  const { state } = await sites(t, "store", "docs")
  const both = [{ environment: "store", release }, { environment: "docs", release }]
  const baseline = await suiteRun({ sites: both })
  let reads = 0
  state.store!.hold = (path) => { if (path === "/build" && ++reads === 2) state.store!.build = "rc-3" }
  const changed = await suiteRun({ sites: both })
  const store = site("store")
  assert.equal(changed.items[1]!.verdict, "inconclusive")
  assert.deepEqual(states(store), { "store-health": "gap" })
  assert.equal(store.answer, "unknown")
  assert.equal(store.tests[0]!.points[0]!.recorded, "pass")
  assert.match(store.tests[0]!.points[0]!.reason!, /release was not confirmed/)
  assert.equal(store.reports[0]!.held, true)
  assert.match(store.reports[0]!.issue!, /After testing · The deployment reported a different release/)
  assert.equal(site("docs").answer, "clear")
  assert.equal(site("docs").reports[0]!.held, undefined)
  // The wrong release stops the store before any test. The other site runs.
  await suiteRun({ sites: both })
  assert.deepEqual(states(site("store")), { "store-health": "gap" })
  assert.match(site("store").reports[0]!.issue!, /Before testing/)
  assert.deepEqual(states(site("docs")), { "docs-health": "steady" })
  state.store!.build = "rc-2"
  state.store!.healthy = false
  await suiteRun({ sites: both })
  const regression = site("store").tests[0]!
  assert.equal(regression.state, "regressed")
  assert.equal(regression.before?.report, baseline.id)
})

test("a phone that could not start keeps its name and its last measured result", async (t) => {
  await sites(t, "web")
  await suiteRun({ sites: [{ environment: "web" }], marks: ["pass", "fail"] })
  const blocked = await suiteRun({ sites: [{ environment: "web" }] })
  const h = phone()
  assert.equal(h.latest, blocked.id)
  assert.equal(h.subject.title, plan.title)
  assert.equal(historySubjects().subjects.find((s) => s.kind === "android")!.title, plan.title)
  assert.equal(h.answer, "unknown")
  assert.equal(h.reports[0]!.recorded, "inconclusive")
  assert(h.reports[0]!.issue)
  assert(h.tests.every((t) => t.state === "absent"))
  assert.equal(h.tests.find((t) => t.id === "step-02")!.before?.outcome, "fail")
  assert.equal(site("web").answer, "clear")
})

test("a full suite lists eleven targets and stays bounded beside many other reports", () => {
  const blocked = (kind: Target["kind"], id: string): Target => ({ kind, id, title: id, verdict: "inconclusive", rows: [], issues: ["Blocked."] })
  const store = (items: Target[]) => {
    const id = randomUUID()
    const at = new Date().toISOString()
    startRecord({ id, started: at, title: "Suite", stamp: hash(id), targets: items.map(({ kind, id, title }) => ({ kind, id, title, phase: "blocked" })) })
    finishRecord(id, { format: "qa.verification/v1", id, title: "Suite", stamp: hash(id), started: at, ended: at, ...totals(items), items })
    return id
  }
  const names = Array.from({ length: 10 }, (_, i) => "site-" + i)
  const full = store([blocked("android", "site-9"), ...names.map((n) => blocked("environment", n))])
  assert.equal(historySubjects().subjects.length, 11)
  for (let i = 0; i < 60; i++) store([blocked("environment", "other")])
  // An app and a site can share an ID. Each still finds only its own entry.
  for (const kind of ["android", "environment"] as const) {
    const h = releaseHistory({ kind, id: "site-9" })
    assert.deepEqual(h.reports.map((r) => r.id), [full])
    assert.equal(h.reports[0]!.suite?.others.length, 10)
    assert.equal(h.reports[0]!.suite!.others.filter((o) => o.id === "site-9").length, 1)
  }
  assert.equal(deploymentRecords({ kind: "environment", id: "site-" }).length, 0)
  const other = releaseHistory({ kind: "environment", id: "other" })
  assert.deepEqual([other.reports.length, other.older, other.reports[0]!.suite], [20, true, undefined])
})
