import { check, clear, damage, register, timekeeper } from "./android-apps-fixture.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { beforeEach, test } from "node:test"
import { androidApps } from "../src/android/apps.ts"
import { phoneDir } from "../src/android/evidence.ts"
import { androidList, preparedPhone } from "../src/android/registry.ts"
import { finishRecord, forget, latestRecords, startRecord } from "../src/verify/records.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"
import { phonesRun } from "./phone-suite-fixture.ts"

beforeEach(() => {
  clear()
  for (const { id } of latestRecords(500)) forget(id)
})
const journey = (name: string) =>
  androidApps().apps.flatMap((a) => a.builds.flatMap((b) => b.journeys)).find((j) => j.name === name)!

test("the same APK and journey on another emulator need their own approval and result", () => {
  register("timer", { steps: 2 })
  const plan = androidList().journeys[0]!
  const other = plan.emulator === "macos-hvf" ? "linux-kvm" as const : "macos-hvf" as const
  const moved = { ...plan, emulator: other }
  assert.throws(() => preparedPhone(moved), /emulator changed/)
  assert.equal(preparedPhone(plan).sha256, moved.sha256)
  const { result } = phonesRun([{ name: plan.name, app: moved, marks: ["pass", "pass"] }])
  const prior = journey("timer")
  assert.equal(prior.result, undefined)
  assert.deepEqual([prior.earlier?.report, prior.earlier?.otherHost], [result.id, other])
  const local = check({ timer: 1 })
  assert.deepEqual([journey("timer").result?.report, journey("timer").result?.verdict], [local.id, "fail"])
})

test("journeys are grouped by app and exact APK, never by version alone", () => {
  assert.deepEqual(androidApps(), { apps: [], unavailable: [] })
  register("timer", { steps: 11 })
  register("export")
  register("next", { bytes: "build ten", version: "0.10.0" })
  register("rebuilt", { bytes: "same version", version: "0.1.0" })
  register("other", { id: "org.qa.notes" })
  register("broken")
  damage("broken")
  const { apps, unavailable } = androidApps()
  assert.deepEqual(unavailable, ["broken"])
  assert.deepEqual(apps.map((a) => a.package), [timekeeper, "org.qa.notes"])
  const [newest, ...rest] = apps[0]!.builds
  assert.equal(newest!.version, "0.10.0")
  assert.deepEqual(rest.map((b) => b.version), ["0.1.0", "0.1.0"])
  assert.deepEqual(rest.map((b) => b.journeys.map((j) => [j.name, j.steps])).sort((a, b) => b.length - a.length),
    [[["export", 5], ["timer", 11]], [["rebuilt", 5]]])
  assert.doesNotMatch(JSON.stringify(apps), /Screen 1|\.apk/)
})

test("a result belongs to one journey on one APK with the same steps", () => {
  register("timer", { steps: 11 })
  register("export")
  const { id } = check({ timer: true })
  const { result, ...rest } = journey("timer")
  assert.deepEqual([result!.report, result!.verdict, result!.passed, result!.steps, result!.suite], [id, "pass", 11, 11, undefined])
  assert.deepEqual([rest.earlier, rest.attempt, rest.unreadable], [undefined, undefined, undefined])
  // The other journey of the same app gains nothing from it.
  assert.equal(journey("export").result, undefined)
  assert.equal(journey("export").attempt, undefined)

  // A new APK with the same version number is a different build.
  register("timer", { steps: 11, bytes: "build two" })
  const moved = journey("timer")
  assert.equal(moved.result, undefined)
  assert.deepEqual([moved.earlier!.report, moved.earlier!.build, moved.earlier!.journey], [id, true, false])
  register("timer", { steps: 3 })
  assert.deepEqual([journey("timer").earlier!.build, journey("timer").earlier!.journey], [false, true])

  // Returning to the first APK finds its own result, not the newest one.
  register("timer", { steps: 11, bytes: "build two" })
  check({ timer: 2 })
  assert.equal(journey("timer").result!.verdict, "fail")
  register("timer", { steps: 11 })
  assert.equal(journey("timer").result!.report, id)
  // A name used again for another app inherits nothing.
  register("timer", { id: "org.qa.notes" })
  assert.deepEqual([journey("timer").result, journey("timer").earlier], [undefined, undefined])
})

test("a suite keeps each journey's own outcome beside its overall verdict", () => {
  register("timer", { steps: 11 })
  register("export")
  check({ export: 1, timer: true })
  const timer = journey("timer").result!
  assert.deepEqual([timer.verdict, timer.passed, timer.suite], ["pass", 11, { targets: 2, verdict: "fail" }])
  assert.deepEqual([journey("export").result!.verdict, journey("export").result!.passed], ["fail", 1])
})

test("newer checks without a usable result are named and never replace or hide one", () => {
  register("timer")
  register("export")
  const { id } = check({ timer: true })
  const blocked = check({ timer: false, export: false })
  assert.deepEqual(journey("timer").attempt, { report: blocked.id, started: blocked.started, state: "unusable" })
  assert.equal(journey("timer").result!.report, id)
  assert.deepEqual([journey("export").result, journey("export").attempt!.state], [undefined, "unusable"])
  const active = { ...blocked, id: "3f3a5f0e-7f5b-4c43-8a1f-0d6d5b0f7a11", stamp: hash("active") }
  startRecord({ id: active.id, started: active.started, title: "Now", stamp: active.stamp,
    targets: [{ kind: "android", id: "timer", title: "Check timer", phase: "running" }] })
  assert.equal(journey("timer").attempt!.state, "running")
  assert.equal(journey("export").attempt!.state, "unusable")
  finishRecord(active.id, undefined, "Interrupted.")
  assert.equal(journey("timer").attempt!.state, "interrupted")
  check({ timer: 0 })
  assert.deepEqual([journey("timer").result!.verdict, journey("timer").attempt], ["fail", undefined])
})

test("an altered record is reported instead of falling back to an older pass", () => {
  register("timer")
  check({ timer: true })
  const { id } = check({ timer: 1 })
  const store = new DatabaseSync(join(workDir, "verifications.sqlite"))
  store.prepare("UPDATE verification SET result=replace(result,'\"verdict\":\"fail\"','\"verdict\":\"pass\"') WHERE id=?").run(id)
  assert.deepEqual([journey("timer").result, journey("timer").unreadable], [undefined, id])
  store.prepare("UPDATE verification SET result='{' WHERE id=?").run(id)
  assert.equal(journey("timer").attempt!.state, "unusable")
  store.close()
})

test("the status needs no screenshots and states how far it looked", () => {
  register("timer")
  register("export")
  const { id } = check({ timer: true })
  rmSync(phoneDir(id), { recursive: true })
  assert.equal(journey("timer").result!.verdict, "pass")
  assert.equal(androidApps(1).searched, undefined)
  check({ export: true })
  const limited = androidApps(1)
  assert.equal(limited.searched, 1)
  assert.equal(limited.apps[0]!.builds[0]!.journeys.find((j) => j.name === "timer")!.result, undefined)
})
