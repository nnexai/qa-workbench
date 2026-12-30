import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { text } from "node:stream/consumers"
import { randomUUID } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { PNG } from "pngjs"
import { phoneDir } from "../src/android/evidence.ts"
import { root } from "../src/local.ts"
import { comparePhones } from "../src/verify/phone-diff.ts"
import { headline, movement, percent } from "../src/verify/phone-diff-notes.ts"
import { phoneMask, phonePixels } from "../src/verify/phone-pixels.ts"
import { forget, record } from "../src/verify/records.ts"
import { totals, type Verification } from "../src/verify/result.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"
import { next, phoneRun, plan, save, screen } from "./phone-diff-fixture.ts"

function compared(id: string) {
  const { diff } = comparePhones(id)
  assert(diff.state !== "unavailable", diff.state === "unavailable" ? diff.reason : "")
  return diff
}
function unavailable(id: string) {
  const { diff, images } = comparePhones(id)
  assert(diff.state === "unavailable")
  assert.equal(images, undefined)
  return diff
}
const moves = (id: string) => compared(id).steps.map((s) => s.movement)

test("only two measured outcomes can regress, recover or persist", () => {
  assert.equal(movement("pass", "fail", false), "regressed")
  assert.equal(movement("fail", "pass", false), "recovered")
  assert.equal(movement("fail", "fail", false), "persisted")
  for (const gap of ["inconclusive", "cancelled"] as const) {
    assert.equal(movement(gap, "fail", false), "exposed")
    assert.equal(movement(gap, "pass", false), "reached")
    assert.equal(movement("pass", gap, false), "unconfirmed")
    assert.equal(movement("fail", gap, false), "unconfirmed")
    assert.equal(movement("pass", gap, true), "unreached")
    assert.equal(movement(gap, gap, true), "unmeasured")
  }
  assert.equal(percent(0.0004), "<0.01%")
})

test("ordered steps separate a recovery, a regression, a repeated failure and steps nobody measured", () => {
  const good = phoneRun({ marks: ["pass", "pass", "pass", "pass"] })
  const failed = phoneRun({ marks: ["pass", "fail"], app: next, previous: good })
  assert.deepEqual(moves(failed.id), ["steady", "regressed", "unreached", "unreached"])
  assert.equal(compared(failed.id).first, "step-02")
  assert.equal(headline(compared(failed.id)), "First changed step · 2. Save")

  const again = phoneRun({ marks: ["pass", "fail"], app: next, previous: failed, reason: "Another reason." })
  assert.deepEqual(moves(again.id), ["steady", "persisted", "unmeasured", "unmeasured"])
  assert.equal(compared(again.id).first, undefined)
  assert.equal(headline(compared(again.id)), "No outcome changed. Step 2 still fails")
  assert.equal(compared(again.id).earlier, failed.id)

  const later = phoneRun({ marks: ["pass", "pass", "fail"], previous: again })
  assert.deepEqual(moves(later.id), ["steady", "recovered", "exposed", "unmeasured"])
  const fixed = phoneRun({ marks: ["pass", "pass", "pass", "pass"], app: next, previous: later })
  assert.deepEqual(moves(fixed.id), ["steady", "steady", "recovered", "reached"])
  assert.deepEqual(compared(failed.id).later.map((r) => r.id), [again.id])

  const lost = phoneRun({ marks: ["pass", "inconclusive"], app: next, previous: fixed })
  assert.deepEqual(moves(lost.id), ["steady", "unconfirmed", "unreached", "unreached"])
  const stopped = phoneRun({ marks: ["pass"], app: next, previous: fixed, cancelled: true })
  assert.deepEqual(moves(stopped.id), ["steady", "unconfirmed", "unreached", "unreached"])
})

test("build notes tell a new version from a mislabeled build and an unchanged APK", () => {
  const first = phoneRun({ marks: ["pass", "fail"] })
  const notes = (app: object, marks: ("pass" | "fail")[] = ["pass", "pass", "pass", "pass"]) => {
    const diff = compared(phoneRun({ marks, app, previous: first }).id)
    return diff.build + " " + diff.notes.join(" ")
  }
  assert.match(notes(next), /^changed .*from 1\.0 to 1\.1/)
  assert.match(notes({ sha256: hash("other") }), /^changed Both APKs report version 1\.0/)
  assert.match(notes({}), /^same .*cannot come from a new build/)
  assert.match(notes({}, ["pass", "fail"]), /^same .*repeatability/)
})

test("a report is only compared with its own linked run of the same journey", () => {
  const all = ["pass", "pass", "pass", "pass"] as const
  const first = phoneRun({ marks: [...all] })
  // A similar earlier run exists. It must not stand in for a missing link.
  const alone = phoneRun({ marks: [...all], app: next })
  assert.match(unavailable(alone.id).reason, /not started as a repeat/)
  assert.match(unavailable(phoneRun({ marks: [...all], previous: first, app: { identity: hash("edited") } }).id).reason, /journey changed/)
  assert.match(unavailable(phoneRun({ marks: [...all], previous: first, app: { package: "org.qa.other" } }).id).reason, /different Android packages/)
  const renamed = [...plan.steps.slice(0, 3), { action: "visible" as const, title: "Renamed" }]
  assert.match(unavailable(phoneRun({ marks: [...all], previous: first, app: { steps: renamed } }).id).reason, /journey changed/)

  // The link names an APK and verdict. Neither may differ from the report.
  for (const change of [
    (v: Verification) => { v.items[0]!.android!.sha256 = hash("swapped") },
    (v: Verification) => { v.items[0]!.verdict = v.verdict = "fail" },
  ]) {
    const claimed = structuredClone(first)
    change(claimed)
    assert.match(unavailable(phoneRun({ marks: [...all], previous: claimed }).id).reason, /does not match/)
  }

  const gone = phoneRun({ marks: [...all], app: next, previous: first })
  forget(first.id)
  const removed = unavailable(gone.id)
  assert.match(removed.reason, /removed/)
  assert.equal(removed.previous?.available, false)
  assert.equal(removed.previous?.verdict, "pass")
  assert.throws(() => comparePhones(randomUUID()), /not found/)
})

test("a run that never started the phone has no steps to compare", () => {
  const first = phoneRun({ marks: ["pass", "fail"] })
  const target = {
    kind: "android" as const, id: plan.name, title: plan.name, verdict: "inconclusive" as const, rows: [], issues: ["Blocked."],
  }
  const id = randomUUID()
  const blocked: Verification = {
    ...first, id, stamp: hash(id), items: [target], ...totals([target]),
    previous: { id: first.id, verdict: "fail", targets: [{ kind: "android", id: plan.name, verdict: "fail", apk: plan.sha256 }] },
  }
  save(blocked, "blocked")
  assert.match(unavailable(id).reason, /This run stopped before/)
  const after = phoneRun({ marks: ["pass", "fail"], previous: blocked })
  // The report before the blocked one is available but was not linked here.
  assert.match(unavailable(after.id).reason, /previous run stopped before/)
})

test("lost evidence on either side withdraws every claim and leaves both records intact", async () => {
  for (const side of ["before", "after"] as const) {
    const first = phoneRun({ marks: ["pass", "fail"] })
    const second = phoneRun({ marks: ["pass", "pass", "pass", "pass"], app: next, previous: first })
    const damaged = side === "before" ? first : second
    writeFileSync(join(phoneDir(damaged.id), "01.png"), screen(3))
    const diff = compared(second.id)
    assert.equal(diff.state, "unverified")
    assert.equal(diff.first, undefined)
    assert(diff.steps.every((s) => s.movement === "unverified" && !s[side].screen))
    assert(diff.steps[0]![side === "before" ? "after" : "before"].screen)
    assert.deepEqual(diff.steps.map((s) => s.after.status), ["pass", "pass", "pass", "pass"])
    assert.equal(diff[side].recorded, damaged.verdict)
    assert.equal(diff[side].verified, false)
    assert.deepEqual((await phonePixels(second.id)).screens, [])
    await assert.rejects(phoneMask(second.id, "01.png"), /No verified pair/)
    for (const v of [first, second]) assert.deepEqual(record(v.id).result, JSON.parse(JSON.stringify(v)))
  }
})

test("a changed ledger entry for the previous run ends the comparison", () => {
  const first = phoneRun({ marks: ["pass", "fail"] })
  const second = phoneRun({ marks: ["pass", "fail"], app: next, previous: first })
  const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
  db.prepare("UPDATE verification SET result=json_set(result,'$.items[0].rows[1].reason','edited') WHERE id=?").run(first.id)
  assert.match(unavailable(second.id).reason, /could not be read/)
  db.prepare("UPDATE verification SET result='{' WHERE id=?").run(first.id)
  assert.match(unavailable(second.id).reason, /could not be read/)
  db.close()
})

test("pixel changes are measured apart from outcomes and the clock", async () => {
  const marks = ["pass", "pass", "pass", "pass"] as const
  const first = phoneRun({ marks: [...marks], boxes: { 1: [[10, 5, 60, 30]] } })
  const second = phoneRun({
    marks: [...marks], app: next, previous: first,
    boxes: { 1: [[70, 5, 120, 30]], 2: [[100, 200, 200, 260]], 3: [[0, 0, 540, 80]] },
  })
  const { diff, screens } = await phonePixels(second.id)
  assert(diff.state === "compared")
  assert.equal(diff.first, undefined)
  assert(diff.steps.every((s) => s.movement === "steady"))
  const [same, clock, content, both] = screens
  assert.deepEqual([same!.app, same!.status, same!.area], [0, 0, undefined])
  assert.equal(clock!.app, 0)
  assert(clock!.status > 2000)
  assert.equal(content!.status, 0)
  assert.deepEqual(content!.area, { left: 100, top: 200, right: 200, bottom: 260 })
  assert.equal(content!.app, 6000)
  assert(both!.status > 0 && both!.app === 540 * 44)
  const mask = PNG.sync.read(Buffer.from(await phoneMask(second.id, "03.png")))
  assert.equal(mask.data[(230 * 540 + 150) * 4 + 3], 255)
  assert.equal(mask.data[(100 * 540 + 150) * 4 + 3], 0)
  await assert.rejects(phoneMask(second.id, "09.png"), /No verified pair/)
  const ctrl = new AbortController()
  ctrl.abort()
  await assert.rejects(phonePixels(second.id, ctrl.signal))
})

test("the command follows the later report and never turns a failure or missing proof into a pass", async () => {
  const cli = async (id: string, status: number) => {
    const child = spawn(process.execPath, [join(root, "src/cli.ts"), "android", "compare", id, "--json"])
    const [out, err, [exit]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")])
    assert.equal(exit, status, out + err)
    return JSON.parse(out || err)
  }
  const first = phoneRun({ marks: ["pass", "fail"] })
  const second = phoneRun({ marks: ["pass", "pass", "pass", "pass"], app: next, previous: first })
  const third = phoneRun({ marks: ["pass", "fail"], app: next, previous: second })
  const damaged = phoneRun({ marks: ["pass", "pass", "pass", "pass"], app: next, previous: first })
  rmSync(join(phoneDir(damaged.id), "receipt.json"))
  const latest = phoneRun({ marks: ["pass", "fail"], app: next, previous: third })
  const [fixed, broken, alone, lost, newest] = await Promise.all([
    cli(second.id, 0), cli(third.id, 1), cli(first.id, 2), cli(damaged.id, 2), cli("latest", 1),
  ])
  assert.equal(fixed.first, "step-02")
  assert.equal(fixed.view, "#runs/phone-diff/" + second.id)
  assert.equal(fixed.screens.length, 2)
  assert.equal(broken.steps[1].movement, "regressed")
  assert.equal(alone.state, "unavailable")
  assert.equal(lost.state, "unverified")
  assert.equal(newest.after.id, latest.id)
  assert.equal(newest.steps[1].movement, "persisted")
})
