import { release, sites, suite } from "./suite-fixture.ts"
import { addJourney, apk, simulatedPhoneSuite } from "./phone-suite-fixture.ts"
import { temp } from "./support.ts"
import { update } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import { unzipSync } from "fflate"
import { androidApps } from "../src/android/apps.ts"
import { doctor } from "../src/android/driver.ts"
import { phoneDir, phoneReceipt } from "../src/android/evidence.ts"
import { pack } from "../src/proof-zip.ts"
import { brief } from "../src/verify/brief.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { junit } from "../src/verify/junit.ts"
import { comparePhones } from "../src/verify/phone-diff.ts"
import { finishRecord, forget, latestRecords, record, recordedOutcomes, startRecord } from "../src/verify/records.ts"
import { releaseHistory } from "../src/verify/release-history.ts"
import { linkPhone } from "../src/verify/release-window.ts"
import { reopen } from "../src/verify/reopen.ts"
import { checkedResult, totals, type Target, type Verification } from "../src/verify/result.ts"
import type { Verified } from "../src/verify/run.ts"
import { hash } from "../src/work/projects.ts"

// The emulator is a script. The host adapter, the JSON pipe, the staging gateway,
// the sites, the receipts, the ledger and the reports are real.
simulatedPhoneSuite()
const simulated = { skip: !(await doctor()).ok && "No private namespace or KVM device on this machine." }
beforeEach(() => { for (const { id } of latestRecords(-1)) forget(id) })

const by = (v: Verification, id: string) => v.items.find((t) => t.id === id)!
const verdicts = (v: Verification) => v.items.map((t) => t.id + " " + t.verdict)
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const stored = (v: Verification, id: string) =>
  JSON.parse(readFileSync(join(phoneDir(v.id, by(v, id).proof!.folder), "receipt.json"), "utf8"))
const staging = {
  environment: "api",
  staging: { format: "qa.android.staging/v1", routes: [{ method: "GET", path: "/build" }] },
}
const input = (...phones: string[]) => ({
  ...suite(...phones.map((android) => ({ android })), { environment: "shop", release }, { environment: "api", release }),
  releaseWindow: true,
})

// "feed" reads api as guest JSON, "orders" reads it through the staging
// gateway, "news" reads shop and "timer" reads nothing.
async function phones(t: TestContext, breaks = "") {
  const site = await sites(t, "shop", "api")
  const build = apk("1.0", breaks)
  await addJourney("feed", build, undefined, { environment: "api", source: "build" })
  await addJourney("orders", build, undefined, staging)
  await addJourney("news", build, undefined, { environment: "shop", source: "build" })
  await addJourney("timer", build)
  // The api moves on after its own last reading, before the final one.
  const { api } = site.state
  let reads = 0
  api!.hold = (path) => {
    if (path === "/health") reads = 1
    else if (reads && ++reads > 2) api!.build = "rc-3"
  }
  return site
}

test("a site that moves after its turn withdraws only the phones that read it", simulated, async (t) => {
  const { state } = await phones(t)
  const done = await execute({ input: input("feed", "orders", "news", "timer") })
  const { result } = done
  assert.deepEqual(verdicts(result),
    ["feed inconclusive", "orders inconclusive", "news pass", "timer pass", "shop pass", "api inconclusive"], JSON.stringify(result.items))
  const reason = "After the suite · api · The deployment reported a different release."
  for (const id of ["feed", "orders"]) {
    const item = by(result, id)
    assert.deepEqual(item.issues, [reason])
    assert.match(item.next!, /stable deployment/)
    // The observations stay as they were, and the receipt has the final verdict.
    assert.deepEqual(item.rows.map((r) => [r.status, r.reason]), Array(2).fill(["pass", "Fresh phone."]))
    assert.deepEqual(stored(result, id), json(phoneReceipt(result.id, item)))
    assert.equal(stored(result, id).verdict, "inconclusive")
  }
  assert.equal(by(result, "feed").proof!.verified, 2)

  // Apps, history, the index and a comparison agree with the report.
  const apps = Object.fromEntries(androidApps().apps.flatMap((a) => a.builds).flatMap((b) => b.journeys).map((j) => [j.name, j.result?.verdict]))
  assert.deepEqual(apps, { feed: "inconclusive", orders: "inconclusive", news: "pass", timer: "pass" })
  const points = (id: string) => releaseHistory({ kind: "android", id }).tests.map((s) => s.points[0]!.outcome)
  assert.deepEqual([points("feed"), points("orders"), points("news")], [["gap", "gap"], ["gap", "gap"], ["pass", "pass"]])
  assert.equal(releaseHistory({ kind: "android", id: "feed" }).answer, "unknown")
  const answers = recordedOutcomes([result.id]).get(result.id)!.items!.map((i) => i.rows[0]!.answer)
  assert.deepEqual(answers.slice(0, 4), ["inconclusive", "inconclusive", "pass", "pass"])
  assert.deepEqual((await open(result.id)).verified!.result, json(result))
  for (const text of [brief(result), junit(done).xml]) assert(text.includes(reason))
  // CI output of a staged journey never names its details.
  assert.match(junit(done).xml, /1 other recorded problem/)
  for (const mode of ["summary", "evidence"] as const) {
    const audit = verifyPackage(makeBundle(done, mode))
    assert.deepEqual([audit.intact, audit.ready, audit.verdict], [true, false, "inconclusive"], audit.reasons.join())
  }

  // A pass cannot be put back, even if the receipt is changed to match.
  const files = unzipSync(makeBundle(done))
  const restore = (item: Pick<Target, "verdict" | "issues">) => { item.verdict = "pass"; item.issues = [] }
  const receipt = JSON.parse(Buffer.from(files["proof/01/receipt.json"]!).toString())
  restore(receipt)
  files["proof/01/receipt.json"] = Buffer.from(JSON.stringify(receipt))
  const forge = (edit: (v: Verification) => void = () => {}) => verifyPackage(update(pack(files), "verification.json", (v: Verification) => {
    restore(v.items[0]!)
    Object.assign(v, totals(v.items))
    edit(v)
  })).intact
  assert.equal(forge(), false)
  // Only the mark tells a new report from an older one with the same facts.
  assert.equal(forge((v) => delete v.releaseWindow!.phones), true)

  // The next repeat on a stable site passes and starts no false trend.
  state.api!.hold = undefined
  state.api!.build = "rc-2"
  const again = await execute({ repeat: result.id })
  assert.equal(again.result.verdict, "pass", JSON.stringify(again.result.items))
  assert.equal(again.result.releaseWindow!.phones, true)
  assert(verifyPackage(makeBundle(again, "evidence")).ready)
  const { diff } = comparePhones(again.result.id, "feed")
  assert(diff.state === "compared")
  assert.deepEqual([diff.before.verdict, diff.after.verdict], ["inconclusive", "pass"])
  assert.match(diff.notes[0]!, /not confirmed for the previous run/)
  const other = comparePhones(again.result.id, "news").diff
  assert(other.state === "compared" && !other.notes.some((n) => n.includes("not confirmed")))
  assert.deepEqual(releaseHistory({ kind: "android", id: "feed" }).tests.map((s) => s.state), ["first", "first"])
})

test("a failure stays a failure and an unconfirmed release is added to it", simulated, async (t) => {
  await phones(t, "Saved")
  const done = await execute({ input: input("feed", "timer") })
  assert.deepEqual(verdicts(done.result), ["feed fail", "timer fail", "shop pass", "api inconclusive"])
  const { issues, next, rows } = by(done.result, "feed")
  assert.match(issues.join(), /After the suite · api/)
  assert.match(next!, /first failing step/)
  assert.deepEqual(rows.map((r) => r.status), ["pass", "fail"])
  assert.deepEqual(by(done.result, "timer").issues, [])
  assert.deepEqual(releaseHistory({ kind: "android", id: "feed" }).tests.map((s) => s.points[0]!.outcome).sort(), ["fail", "gap"])
  assert(verifyPackage(makeBundle(done, "evidence")).intact)
})

test("a change that is reverted before the final reading still counts", simulated, async (t) => {
  const { state } = await phones(t)
  // Reads of api: before the suite, by the phone, before and after its test, after the suite.
  let reads = 0
  state.api!.hold = (path) => { if (path === "/build") state.api!.build = ++reads === 3 ? "rc-1" : "rc-2" }
  const done = await execute({ input: input("feed", "news") })
  assert.equal(done.result.releaseWindow!.checks[1]!.after!.status, "match")
  assert.deepEqual(verdicts(done.result), ["feed inconclusive", "news pass", "shop pass", "api inconclusive"])
  assert.match(by(done.result, "feed").issues.join(), /^During the suite · api · .*different release/)
  assert(verifyPackage(makeBundle(done)).intact)
})

test("a stopped suite cancels a phone that has no final reading", simulated, async (t) => {
  const { state } = await phones(t)
  const controller = new AbortController()
  state.shop!.hold = (path) => { if (path === "/health") controller.abort() }
  const done = await execute({ input: input("feed", "orders", "timer") }, { signal: controller.signal })
  assert.deepEqual(verdicts(done.result), ["feed cancelled", "orders cancelled", "timer pass", "shop cancelled", "api cancelled"])
  assert.match(by(done.result, "feed").issues.join(), /api · The final release check did not run/)
  assert.deepEqual(by(done.result, "feed").rows.map((r) => r.status), ["pass", "pass"])
  assert.equal(stored(done.result, "feed").verdict, "cancelled")
  assert(verifyPackage(makeBundle(done, "evidence")).intact)
  assert.deepEqual((await open(done.result.id)).verified!.result, json(done.result))
})

test("reports from before this rule keep their verdict, receipt and audit", simulated, async (t) => {
  await phones(t)
  const done = await execute({ input: input("feed", "news") })
  // The same suite as it was written before. The pass had no warning.
  const old = structuredClone(done.result)
  delete old.releaseWindow!.phones
  const item = old.items[0]!
  item.verdict = "pass"
  item.issues = []
  delete item.next
  Object.assign(old, totals(old.items))
  const before: Verified = { result: old, proofs: done.proofs }
  const zip = makeBundle(before, "evidence")
  const audit = verifyPackage(zip)
  assert.deepEqual([audit.intact, audit.verdict], [true, "inconclusive"], audit.reasons.join())
  assert.equal(JSON.parse(Buffer.from(unzipSync(zip)["proof/01/receipt.json"]!).toString()).verdict, "pass")
  assert(!Buffer.from(unzipSync(zip)["verification.json"]!).toString().includes('"phones"'))
  assert.deepEqual(checkedResult(json(old)), json(old))
  // The mark alone makes the same contents invalid.
  assert.throws(() => checkedResult({ ...json(old), releaseWindow: { ...old.releaseWindow, phones: true } }), /target/)

  // From disk it opens as recorded. Only a new claim about the release is refused.
  const { progress } = record(old.id)
  const kept = join(temp, "kept")
  cpSync(phoneDir(old.id), kept, { recursive: true })
  forget(old.id)
  cpSync(kept, phoneDir(old.id), { recursive: true })
  writeFileSync(join(phoneDir(old.id), "receipt.json"), JSON.stringify(phoneReceipt(old.id, item)))
  startRecord(progress)
  finishRecord(old.id, old)
  const opened = (await open(old.id)).verified!
  assert.deepEqual(opened.result, json(old))
  assert.deepEqual(makeBundle(opened, "evidence"), zip)
  assert.equal(reopen(old).result.items[0]!.verdict, "pass")
  assert.equal(androidApps().apps[0]!.builds[0]!.journeys.find((j) => j.name === "feed")!.result!.verdict, "pass")
  assert.equal(releaseHistory({ kind: "android", id: "feed" }).reports[0]!.recorded, "pass")
  assert.equal(releaseHistory({ kind: "android", id: "feed" }).tests[0]!.points[0]!.outcome, "gap")
  rmSync(join(phoneDir(old.id), "01.png"))
  assert.equal((await open(old.id)).verified!.result.items[0]!.verdict, "inconclusive")
})

test("only the matching site, an open pass and its own next step are touched", () => {
  const at = new Date().toISOString()
  const sample = (status: "match" | "mismatch") => ({ status, reason: "Read.", at, http: 200 })
  const window = (after?: "match" | "mismatch") => ({
    attempts: 1, checks: [{ environment: "api", release: { ...release, binding: hash("api") }, before: sample("match"), after: after && sample(after) }],
  })
  const phone = (verdict: Target["verdict"], environment?: string): Target => ({
    kind: "android", id: "feed", title: "Feed", verdict, rows: [], issues: [], next: "Recover the pending cleanup.",
    android: {
      package: "org.qa.notes", version: "1", sha256: hash("a"), identity: hash("b"), size: 1, steps: 1, device: "Android 36.1 · x86_64 · guest JSON",
      ...(environment && { guest: { environment, source: "build", host: "localhost", binding: hash("c"), requests: 1, delivered: 1, bytes: 1 } }),
    },
  })
  const linked = (verdict: Target["verdict"], environment?: string, after?: "match" | "mismatch", stopped = false) => {
    const item = phone(verdict, environment), w = window(after)
    linkPhone(item, w, undefined, stopped)
    return [item.verdict, item.issues.length, item.next === "Recover the pending cleanup.", "phones" in w]
  }
  assert.deepEqual(linked("pass", "api", "mismatch"), ["inconclusive", 1, false, true])
  assert.deepEqual(linked("pass", "api", undefined, true), ["cancelled", 1, false, true])
  assert.deepEqual(linked("inconclusive", "api", "mismatch"), ["inconclusive", 1, true, true])
  assert.deepEqual(linked("fail", "api", "mismatch", true), ["fail", 1, true, true])
  assert.deepEqual(linked("cancelled", "api", "mismatch"), ["cancelled", 0, true, true])
  assert.deepEqual(linked("pass", "api", "match"), ["pass", 0, true, true])
  assert.deepEqual(linked("pass", "other", "mismatch"), ["pass", 0, true, false])
  assert.deepEqual(linked("pass", undefined, "mismatch"), ["pass", 0, true, false])
})
