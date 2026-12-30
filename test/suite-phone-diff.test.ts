import { sites } from "./suite-fixture.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { join } from "node:path"
import { test } from "node:test"
import { root } from "../src/local.ts"
import { removeRun } from "../src/run.ts"
import { comparePhones } from "../src/verify/phone-diff.ts"
import { reportVerdict } from "../src/verify/phone-diff-notes.ts"
import { phoneMask, phonePixels } from "../src/verify/phone-pixels.ts"
import { execute } from "../src/verify/jobs.ts"
import { forget, repeatsOf } from "../src/verify/records.ts"
import type { Verification } from "../src/verify/result.ts"
import { next, phoneRun } from "./phone-diff-fixture.ts"
import { suiteRun, unfinished } from "./suite-history-fixture.ts"

const all = ["pass", "pass", "pass", "pass"] as const
const cli = (id: string) =>
  new Promise<{ code: number; out: any }>((resolve) =>
    execFile(process.execPath, [join(root, "src/cli.ts"), "android", "compare", id, "--json"], { cwd: root },
      (error, stdout, stderr) => resolve({ code: Number(error?.code ?? 0), out: JSON.parse(stdout || stderr) })))
const reason = (id: string) => {
  const { diff } = comparePhones(id)
  assert(diff.state === "unavailable", diff.state)
  return diff.reason
}

test("a recovered journey never makes a failed or unproven suite look passed", async (t) => {
  const { state } = await sites(t, "shop", "api")
  const both = [{ environment: "shop" }, { environment: "api" }]
  const first = await suiteRun({ sites: both, marks: ["pass", "fail"] })
  state.api!.healthy = false
  const red = await suiteRun({ sites: both, marks: [...all], app: next, previous: first })
  state.api!.healthy = true
  const green = await suiteRun({ sites: both, marks: [...all], app: next, previous: first })
  const broken = await suiteRun({ sites: both, marks: ["pass", "fail"], app: next, previous: green })
  const [failed, passed, regressed] = await Promise.all([cli(red.id), cli(green.id), cli(broken.id)])

  assert.equal(failed.code, 1)
  assert.equal(failed.out.steps[1].movement, "recovered")
  assert.deepEqual([failed.out.after.verdict, failed.out.after.suite.verdict], ["pass", "fail"])
  assert.deepEqual(failed.out.after.suite.open, [{ kind: "environment", id: "api", verdict: "fail" }])
  assert.match(failed.out.scope, /Android journey passed but this suite failed\. Outside this comparison, api failed\./)
  assert.equal(failed.out.before.verdict, "fail")
  assert.deepEqual(failed.out.before.suite, { targets: 3, recorded: "fail", open: [] })
  assert.equal(passed.code, 0)
  assert.match(passed.out.scope, /This suite passed\. Every other target passed\./)
  assert.equal(regressed.code, 1)
  assert.match(regressed.out.scope, /^This suite failed\. Every other target passed\./)
  assert.deepEqual(repeatsOf(first.id).map((r) => [r.id, r.recorded, r.phone]), [[green.id, "pass", "pass"], [red.id, "fail", "pass"]])

  // The suite passed when it was recorded. A lost site run still counts, but
  // it cannot take the screenshots of an intact journey with it.
  removeRun(green.items[1]!.rows[0]!.run!)
  const { diff } = comparePhones(green.id)
  assert(diff.state === "compared")
  assert.deepEqual([diff.after.verdict, diff.after.suite?.recorded, reportVerdict(diff.after)], ["pass", "pass", "inconclusive"])
  assert.match(diff.scope!, /shop is incomplete\. Evidence changed since the suite was recorded/)
  const { screens } = await phonePixels(green.id)
  assert.equal(screens.length, 2)
  assert((await phoneMask(green.id, "02.png")).length)
  assert.equal((await cli(green.id)).code, 2)
  // Loss on the earlier side is context. It cannot change the later result.
  assert.equal(comparePhones(broken.id).diff.state, "compared")
})

test("a suite is only paired with the exact suite it repeated", async (t) => {
  const { state } = await sites(t, "shop", "api")
  const both = [{ environment: "shop" }, { environment: "api" }]
  const first = await suiteRun({ sites: both, marks: [...all] })
  const claims: [string, (v: Verification) => void][] = [
    ["another site verdict", (v) => { v.items[2]!.verdict = v.verdict = "fail" }],
    ["another site", (v) => { v.items[1]!.id = "api"; v.items[2]!.id = "shop" }],
    ["another APK", (v) => { v.items[0]!.android!.sha256 = "0".repeat(64) }],
  ]
  for (const [name, edit] of claims) {
    const claimed = structuredClone(first)
    edit(claimed)
    const order = name === "another site" ? [...both].reverse() : both
    const later = await suiteRun({ sites: order, marks: [...all], previous: claimed })
    assert.match(reason(later.id), /does not match the one/, name)
  }
  // The suite verdict is the same when the failure moves to another site.
  state.shop!.healthy = false
  const red = await suiteRun({ sites: both, marks: [...all] })
  state.shop!.healthy = true
  const moved = structuredClone(red)
  moved.items[1]!.verdict = "pass"
  moved.items[2]!.verdict = "fail"
  const wrong = await suiteRun({ sites: both, marks: [...all], previous: moved })
  assert.match(reason(wrong.id), /does not match the one/)
  // The journey was also checked alone. That report is not the linked suite.
  const alone = phoneRun({ marks: [...all] })
  const mixed = await suiteRun({ sites: both, marks: [...all], previous: { ...first, id: alone.id } })
  assert.match(reason(mixed.id), /does not match the one/)
  const edited = await suiteRun({ sites: both, marks: [...all], previous: first, app: { identity: "1".repeat(64) } })
  assert.match(reason(edited.id), /journey changed/)

  const unlinked = await suiteRun({ sites: both, marks: [...all] })
  assert.match(reason(unlinked.id), /not started as a repeat/)

  // The sites run even when the phone cannot. Say that Android did not start.
  state.shop!.healthy = false
  const blocked = await suiteRun({ sites: both, previous: first })
  const { diff } = comparePhones(blocked.id)
  assert(diff.state === "unavailable")
  assert.match(diff.reason, /^Android did not start in this suite\. .+There are no steps to compare\.$/)
  assert.deepEqual(diff.previous, { id: first.id, verdict: "pass", suite: "pass", available: true })
  assert.match(diff.scope!, /^This suite failed\. Outside this comparison, shop failed\./)
  assert.equal((await cli(blocked.id)).code, 2)
  const after = await suiteRun({ sites: both, marks: [...all], previous: blocked })
  assert.match(reason(after.id), /^Android did not start in the previous suite/)

  const active = unfinished(first, ["measured", "running", "pending"])
  assert.throws(() => comparePhones(active.id), /Wait for this suite to finish/)
  active.interrupt()
  assert.throws(() => comparePhones(active.id), /suite was interrupted/)
  forget(first.id)
  assert.match(reason(edited.id), /removed/)
  const { result: sitesOnly } = await execute({ input: { format: "qa.verify/v1", deployments: both } })
  assert.throws(() => comparePhones(sitesOnly.id), /Choose an Android report/)
})
