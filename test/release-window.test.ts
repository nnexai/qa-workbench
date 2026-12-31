import { release, sites, suite } from "./suite-fixture.ts"
import { simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { update } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { doctor } from "../src/android/driver.ts"
import { phoneDir } from "../src/android/evidence.ts"
import { build, configFile, type Definition } from "../src/android/registry.ts"
import { bindGuest } from "../src/android/backend.ts"
import { brief } from "../src/verify/brief.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { junit } from "../src/verify/junit.ts"
import { previewGaps, previewVerification, verificationSchema } from "../src/verify/plan.ts"
import { windowNotes } from "../src/verify/release-window-notes.ts"
import { releaseHistory } from "../src/verify/release-history.ts"
import { checkedResult, totals, type Verification } from "../src/verify/result.ts"
import type { Progress } from "../src/verify/run.ts"
import { hash } from "../src/work/projects.ts"

const guarded = (...deployments: unknown[]) => ({ ...suite(...deployments), releaseWindow: true })
const by = (v: Verification, id: string) => v.items.find((t) => t.id === id)!
const tested = (calls: string[]) => calls.filter((c) => !c.endsWith("/build"))
const page = (zip: Buffer) => Buffer.from(unzipSync(zip)["index.html"]!).toString()

test("the option is explicit, leaves earlier requests alone and plans without any contact", async (t) => {
  const { calls } = await sites(t, "shop", "api")
  const errors = (input: unknown) => verificationSchema.safeParse(input).error?.issues.map((i) => i.message).join() ?? ""
  assert.match(errors(guarded({ environment: "shop" })), /at least one environment/)
  assert.match(errors({ format: "qa.verify/v1", environment: "shop", release, releaseWindow: true }), /needs a deployments list/)
  assert.notEqual(errors({ ...guarded({ environment: "shop", release }), releaseWindow: false }), "")
  const plain = suite({ environment: "shop", release, waitSeconds: 40 }, { environment: "api" })
  assert.equal("releaseWindow" in verificationSchema.parse(plain), false)
  const before = await previewVerification(plain)
  assert.equal("releaseWindow" in before, false)
  const input = { ...plain, releaseWindow: true }
  const preview = await previewVerification(input)
  assert.notEqual(preview.stamp, before.stamp)
  assert.deepEqual(preview.releaseWindow?.unguarded, ["api"])
  assert.deepEqual(preview.releaseWindow?.checks.map((c) => [c.environment, c.release.expected, c.waitSeconds, c.blocked]),
    [["shop", "rc-2", 40, undefined]])
  // Neither approval can stand in for the other.
  await assert.rejects(execute({ input, expect: before.stamp }), /changed/)
  await assert.rejects(execute({ input: plain, expect: preview.stamp }), /changed/)
  assert.deepEqual(calls, [])
})

test("a stable suite passes with readings around all work, in every report and in a repeat", async (t) => {
  const { calls } = await sites(t, "shop", "api")
  const input = guarded({ environment: "shop", release }, { environment: "api", release })
  const done = await execute({ input })
  const { result } = done
  assert.equal(result.verdict, "pass", JSON.stringify(result))
  assert.deepEqual(calls.splice(0, 2).sort(), ["api /build", "shop /build"])
  assert.deepEqual(calls.splice(0, 6), ["shop /build", "shop /health", "shop /build", "api /build", "api /health", "api /build"])
  assert.deepEqual(calls.splice(0).sort(), ["api /build", "shop /build"])
  assert.match(brief(result), /Suite-wide release check[\s\S]*Confirmed[\s\S]*single moments/)
  const { xml } = junit(done)
  assert.equal(xml.match(/qa\.release\.suite\.after" value="match"/g)?.length, 2)
  const zip = makeBundle(done, "evidence")
  assert(verifyPackage(zip).ready)
  assert(!zip.toString().includes("PrivateCanary"))
  assert.match(page(zip), /All matched before the first target and after the last one/)
  assert.deepEqual((await open(result.id)).verified!.result, JSON.parse(JSON.stringify(result)))
  const again = await prepareJob({ repeat: result.id })
  assert.equal(again.releaseWindow?.checks.length, 2)
  const repeated = await execute({ repeat: result.id, expect: again.stamp })
  assert.equal(repeated.result.verdict, "pass")
  assert.equal(repeated.result.releaseWindow?.checks.length, 2)

  // Readings must surround the recorded work, agree with each site and exist.
  const w = (v: Verification) => v.releaseWindow!.checks[0]!
  const early = new Date(Date.parse(result.started)).toISOString()
  const edits: [string, (v: Verification) => void][] = [
    ["no final reading", (v) => delete w(v).after],
    ["no final readings at all", (v) => v.releaseWindow!.checks.forEach((c) => delete c.after)],
    ["a missed final reading", (v) => (w(v).after!.status = "mismatch")],
    ["a missed first reading", (v) => (w(v).before!.status = "mismatch")],
    ["another expected release", (v) => (w(v).release.expected = "rc-9")],
    ["another endpoint", (v) => (w(v).release.binding = "0".repeat(64))],
    ["a dropped check", (v) => v.releaseWindow!.checks.pop()],
    ["a reordered check", (v) => v.releaseWindow!.checks.reverse()],
    ["a repeated check", (v) => (v.releaseWindow!.checks[1] = structuredClone(w(v)))],
    ["a final reading taken early", (v) => (w(v).after!.at = early)],
    ["a first reading taken late", (v) => (w(v).before!.at = result.ended)],
    ["no rounds", (v) => (v.releaseWindow!.attempts = 0)],
  ]
  for (const [name, edit] of edits) {
    const v = structuredClone(result)
    edit(v)
    assert.throws(() => checkedResult(v), /target/, name)
    assert(!verifyPackage(update(zip, "verification.json", edit)).intact, name)
  }
  // An unguarded site has no reading of its own, but its run is still inside.
  const partial = await execute({ input: guarded({ environment: "shop", release }, { environment: "api" }) })
  assert.match(windowNotes(partial.result)!.limits[0]!, /No release check for api/)
  const late = update(makeBundle(partial), "verification.json", (v: Verification) => {
    w(v).after!.at = v.items[0]!.release!.after!.at
  })
  checkedResult(JSON.parse(Buffer.from(unzipSync(late)["verification.json"]!).toString()))
  assert(!verifyPackage(late).intact)
})

test("one wrong or unreadable release keeps every target from starting", async (t) => {
  const { calls, state } = await sites(t, "shop", "api", "extra")
  state.api!.build = "PrivateCanary"
  const input = guarded({ environment: "shop", release }, { environment: "api", release }, { environment: "extra" })
  for (const reason of ["reported a different release", "field was absent"]) {
    const done = await execute({ input })
    const { result } = done
    assert.deepEqual(calls.splice(0).sort(), ["api /build", "shop /build"])
    assert.equal(result.verdict, "inconclusive")
    assert.deepEqual(result.items.map((i) => [i.verdict, i.rows.length, i.rows[0]?.run]), Array(3).fill(["inconclusive", 1, undefined]))
    assert.match(by(result, "api").issues[0]!, new RegExp("Before the suite · .*" + reason))
    assert.match(by(result, "shop").issues[0]!, /not confirmed · api$/)
    assert.deepEqual(windowNotes(result)!.lines.map((c) => c.state), ["Matched before only", "Not confirmed"])
    const zip = makeBundle(done)
    assert(verifyPackage(zip).intact)
    assert(!(JSON.stringify(result) + brief(result) + page(zip) + junit(done).xml).includes("PrivateCanary"))
    assert(junit(done).errors >= 3)
    state.api!.build = undefined as unknown as string
  }
  // A check that cannot be planned keeps the suite closed without any request.
  const gap = guarded({ environment: "shop", release }, { environment: "gone", release }, { environment: "extra" })
  const preview = await prepareJob({ input: gap })
  assert(previewGaps(preview))
  assert.match(preview.releaseWindow!.checks[1]!.blocked!, /./)
  const { result } = await execute({ input: gap })
  assert.deepEqual(calls, [])
  assert.equal(result.verdict, "inconclusive")
  assert.equal(result.releaseWindow?.attempts, 0)
})

test("a match from an earlier round never counts and waiting stays bounded", async (t) => {
  const { calls, state } = await sites(t, "shop", "api")
  state.api!.build = "rc-1"
  let reads = 0
  // The shop moves on while the API catches up. At no moment do both match.
  state.shop!.hold = () => { if (++reads === 2) state.shop!.build = "rc-3" }
  state.api!.hold = () => { if (reads === 2) state.api!.build = "rc-2" }
  const input = guarded({ environment: "shop", release }, { environment: "api", release, waitSeconds: 30 })
  const missed = await execute({ input })
  assert.equal(missed.result.releaseWindow?.attempts, 2)
  assert.deepEqual(tested(calls.splice(0)), [])
  assert.match(by(missed.result, "shop").issues[0]!, /different release/)
  // The site without a wait cannot use the time given to the other one.
  state.shop!.hold = state.api!.hold = undefined
  state.api!.build = "rc-2"
  const strict = await execute({ input })
  assert.equal(strict.result.releaseWindow?.attempts, 1)
  assert.deepEqual(tested(calls.splice(0)), [])
  state.shop!.build = "rc-2"
  state.api!.build = "rc-1"
  let polls = 0
  state.api!.hold = () => { if (++polls === 2) state.api!.build = "rc-2" }
  const messages: string[] = []
  const passed = await execute({ input }, { admitted: (p: Progress) => {
    const timer = setInterval(() => { if (p.releaseWindow) messages.push(p.releaseWindow) }, 50)
    t.after(() => clearInterval(timer))
  } })
  assert.equal(passed.result.verdict, "pass")
  assert.equal(passed.result.releaseWindow?.attempts, 2)
  assert(messages.some((m) => /^Waiting for api rc-2 · \d+ s remaining/.test(m)), messages.join())
  calls.splice(0)
  state.api!.hold = undefined
  state.api!.build = "rc-1"
  const start = performance.now()
  const expired = await execute({ input: guarded({ environment: "api", release, waitSeconds: 2 }) })
  assert(performance.now() - start < 6000)
  assert.equal(expired.result.verdict, "inconclusive")
  assert(calls.length <= 3 && !tested(calls).length)
})

test("a site that moves after its turn is caught only by the suite-wide reading", async (t) => {
  const { calls, state } = await sites(t, "shop", "api")
  const deployments = [{ environment: "shop", release }, { environment: "api", release }]
  const roll = (value: string | undefined) => {
    state.shop!.build = "rc-2"
    state.api!.hold = (path) => { if (path === "/health") state.shop!.build = value as string }
  }
  // Without the option this mixed suite passes. That is the gap to close.
  roll("rc-3")
  assert.equal((await execute({ input: suite(...deployments) })).result.verdict, "pass")
  const input = guarded(...deployments)
  for (const value of ["PrivateCanary", undefined]) {
    roll(value)
    const done = await execute({ input })
    const { result } = done
    assert.equal(result.verdict, "inconclusive")
    assert.equal(by(result, "api").verdict, "pass")
    const shop = by(result, "shop")
    assert.equal(shop.verdict, "inconclusive")
    assert.equal(shop.rows[0]!.status, "pass")
    assert(shop.proof)
    assert.equal(shop.release?.after?.status, "match")
    assert.match(shop.issues.join(), /After the suite · /)
    const history = releaseHistory({ kind: "environment", id: "shop" })
    assert.equal(history.latest, result.id)
    assert.equal(history.tests.find((t) => t.id === shop.rows[0]!.id)?.points[0]?.outcome, "gap")
    assert.equal(releaseHistory({ kind: "environment", id: "api" }).tests[0]?.points[0]?.outcome, "pass")
    assert.match(windowNotes(result)!.headline, /1 of 2 release checks not confirmed after the suite/)
    const zip = makeBundle(done)
    assert(verifyPackage(zip).intact)
    assert(!(JSON.stringify(result) + page(zip)).includes("PrivateCanary"))
    assert.match(junit(done).xml, /After the suite/)
    assert.equal((await open(result.id)).verified!.result.verdict, "inconclusive")
  }
  roll("rc-3")
  state.shop!.healthy = false
  const failed = await execute({ input })
  assert.equal(failed.result.verdict, "fail")
  assert.equal(by(failed.result, "shop").verdict, "fail")
  assert.match(by(failed.result, "shop").issues.join(), /After the suite/)
  assert(verifyPackage(makeBundle(failed)).intact)
  // A change in the middle that is reverted is not waited out or forgotten.
  state.shop!.healthy = true
  state.shop!.build = "rc-2"
  let reads = 0
  state.api!.hold = (path) => { if (path === "/build") state.api!.build = ++reads === 2 ? "rc-1" : "rc-2" }
  calls.splice(0)
  const reverted = await execute({ input: guarded(deployments[0], { ...deployments[1], waitSeconds: 60 }) })
  assert.equal(reverted.result.verdict, "inconclusive")
  assert.deepEqual(tested(calls), ["shop /health"])
  assert.equal(by(reverted.result, "api").release?.attempts, 1)
  assert.match(windowNotes(reverted.result)!.headline, /but not in between · api/)
  assert.equal(windowNotes(reverted.result)!.verified, false)
})

test("stopping while waiting, testing or taking the final reading is never a pass", async (t) => {
  const { calls, state } = await sites(t, "shop", "api")
  const input = guarded({ environment: "shop", release, waitSeconds: 60 }, { environment: "api", release })
  async function stopAt(when: (name: string, path: string) => boolean) {
    const controller = new AbortController()
    for (const name of ["shop", "api"]) state[name]!.hold = (path) => { if (when(name, path)) controller.abort() }
    calls.splice(0)
    const done = await execute({ input }, { signal: controller.signal })
    assert(verifyPackage(makeBundle(done)).intact)
    assert.equal(done.result.verdict, "cancelled")
    return done.result
  }
  state.shop!.build = "rc-1"
  const controller = new AbortController()
  const timer = setInterval(() => { if (calls.length === 2) controller.abort() }, 20)
  t.after(() => clearInterval(timer))
  const waiting = await execute({ input }, { signal: controller.signal })
  clearInterval(timer)
  assert.equal(waiting.result.verdict, "cancelled")
  assert.deepEqual(calls.splice(0).sort(), ["api /build", "shop /build"])
  assert.match(by(waiting.result, "api").rows[0]!.reason!, /Stopped before/)
  state.shop!.build = "rc-2"
  // The finished shop keeps its measurement but has no final reading.
  const middle = await stopAt((name, path) => name === "api" && path === "/health")
  assert.equal(by(middle, "shop").verdict, "cancelled")
  assert.equal(by(middle, "shop").rows[0]!.status, "pass")
  assert(middle.releaseWindow!.checks.every((c) => !c.after))
  assert.equal(calls.at(-1), "api /health")
  let reads = 0
  const final = await stopAt((name, path) => name === "api" && path === "/build" && ++reads === 4)
  assert.equal(by(final, "api").rows[0]!.status, "pass")
  assert.equal(final.releaseWindow!.checks[1]!.after?.status, "unavailable")
  assert.equal(windowNotes(final)!.verified, false)
})

// No emulator is started. The registration changes at the first release
// reading, so any later attempt to use the phone is refused before it boots.
simulatedPhoneSuite()
test("Android waits for the release checks and names a site it reads without one", { skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }, async (t) => {
  const { calls, state } = await sites(t, "shop", "api")
  const apk = Buffer.from("synthetic build")
  const app: Definition = {
    name: "notes", info: { package: "org.qa.notes", version: "2", activity: "org.qa.notes.Main", sha256: hash("synthetic build"), size: apk.length },
    journey: { title: "Read notes", package: "org.qa.notes", steps: [{ action: "visible", label: "Ready" }] },
    guest: bindGuest({ environment: "api", source: "build" }),
  }
  const register = (title: string) => {
    for (const file of [configFile(app.name), build(app)]) mkdirSync(dirname(file), { recursive: true })
    writeFileSync(build(app), apk)
    writeFileSync(configFile(app.name), JSON.stringify({ ...app, journey: { ...app.journey, title } }))
  }
  register("Read notes")
  const input = guarded({ environment: "shop", release }, { android: "notes" })
  const preview = await previewVerification(input)
  assert(!("blocked" in preview.subjects[0]!))
  assert.equal(preview.releaseWindow?.phone, "api")
  const covered = await previewVerification(guarded({ environment: "api", release }, { android: "notes" }))
  assert.equal(covered.releaseWindow?.phone, undefined)
  state.shop!.hold = () => register("Changed journey")
  state.shop!.build = "rc-1"
  const held = await execute({ input })
  assert.match(by(held.result, "notes").issues[0]!, /not confirmed · shop/)
  assert(!existsSync(phoneDir(held.result.id)))
  assert.deepEqual(calls.splice(0), ["shop /build"])
  register("Read notes")
  state.shop!.build = "rc-2"
  const opened = await execute({ input })
  assert.match(by(opened.result, "notes").issues[0]!, /journey changed/)
  assert.equal(by(opened.result, "shop").verdict, "pass")
  assert.equal(opened.result.verdict, "inconclusive")
})

test("a report without the option reads exactly as before", async (t) => {
  await sites(t, "shop")
  const done = await execute({ input: suite({ environment: "shop", release }) })
  assert.equal("releaseWindow" in done.result, false)
  assert.equal(windowNotes(done.result), undefined)
  const zip = makeBundle(done)
  assert(verifyPackage(zip).ready)
  assert.doesNotMatch(page(zip) + brief(done.result) + junit(done).xml, /Suite-wide|release\.suite|release-window/)
  assert.deepEqual(checkedResult({ ...done.result, ...totals(done.result.items) }), done.result)
})
