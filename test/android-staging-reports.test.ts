import "./support.ts"
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { test } from "node:test"
import { unzipSync } from "fflate"
import type { AndroidPlan } from "../src/android/registry.ts"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import type { StageProof } from "../src/android/staging-spec.ts"
import { brief as terminal } from "../src/verify/brief.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { junit } from "../src/verify/junit.ts"
import { checkedResult, totals, type Target } from "../src/verify/result.ts"
import { brief, overview } from "../src/verify/view.ts"
import { hash } from "../src/work/projects.ts"

const run = "20000000-0000-4000-8000-000000000001"
const id = "10000000-0000-4000-8000-000000000001"
const command = "qa android cleanup " + run + " --plan"
const pin: NonNullable<AndroidPlan["staging"]> = {
  environment: "team", origins: ["https://stage.example.org", "https://auth.example.org"],
  requiresCommit: true, binding: hash("binding"),
  policy: {
    format: "qa.android.staging/v1", screenshots: false,
    routes: [
      { method: "GET", path: "/catalog", query: [], body: "none", fields: [], bearer: false, required: true, limit: 3 },
      { method: "POST", path: "/orders", query: [], body: "json", fields: ["label"], bearer: false, required: true, limit: 1 },
      { origin: "https://auth.example.org", method: "GET", path: "/session", query: [], body: "none", fields: [], bearer: false, required: false, limit: 1 },
    ],
    verify: { path: "/state", pointer: "/order_count", equals: 1 },
    cleanup: { path: "/release", verify: { path: "/state", pointer: "/order_count", equals: 0 } },
  },
}
const app: AndroidPlan = {
  name: "notes", title: "Keep a note", package: "org.private.notes", version: "9.8-internal", size: 34567,
  identity: hash("journey"), sha256: hash("build"), staging: pin,
  steps: [{ action: "tap", title: "Tap “Private button”" }, { action: "visible", title: "See “Private label”" }],
}
const none = { received: 0, delivered: 0 }
const once = { received: 1, delivered: 1 }
const good: Partial<StageProof> = { traffic: [{ received: 2, delivered: 2 }, once, none], verification: "matched", cleanup: "verified" }

type Options = { steps?: ("pass" | "fail" | "inconclusive")[]; error?: string; cancelled?: boolean }
function staged(proof: Partial<StageProof>, { steps = ["pass", "pass"], error, cancelled }: Options = {}) {
  mkdirSync(phoneDir(id), { recursive: true })
  const staging: StageProof = {
    ...pin, run, blocked: 0, errors: 0, traffic: [none, none, none], verification: "not run", cleanup: "not needed", ...proof,
  }
  const observations = steps.map((status, index) =>
    ({ index, status, title: app.steps[index]!.title, reason: "Recorded “Private label”." }))
  const { target, proof: files } = phoneResult(id, app, { observations, error, staging }, "proof/01/", cancelled)
  const result = verification([target])
  return { result, proofs: [files] }
}
function verification(items: Target[]) {
  return checkedResult({
    format: "qa.verification/v1", id, title: "Release", stamp: hash("stamp"),
    started: "2026-03-16T12:34:56.000Z", ended: "2026-03-16T12:35:58.500Z", ...totals(items),
    items: JSON.parse(JSON.stringify(items)),
  })
}
type Report = ReturnType<typeof staged>
const views = ({ result }: Report) => [terminal(result), brief(result), overview(result)]
const cases = (xml: string) =>
  [...xml.matchAll(/<testcase [^>]*? name="([^"]+)"[^>]*?(\/>|>\s*<(\w+)[^>]*?(?: type="([^"]+)")?\/?>)/g)]
    .map(([, name, , tag, type]) => [name, tag ?? "pass", type].filter(Boolean).join(" "))

test("a staged pass explains its three independent facts and is not called unproven without screenshots", () => {
  const report = staged(good)
  assert.equal(report.result.verdict, "pass")
  for (const text of views(report)) {
    assert.match(text, /2 of 2 required completed/)
    assert.match(text, /3 received, 3 delivered/)
    assert.match(text, /Expected \/order\\?_count = 1 from GET \/state/)
    assert.match(text, /Expected \/order\\?_count = 0 from GET \/state after release/)
    assert.match(text, /Screenshots were off by choice/)
    assert.doesNotMatch(text, /No current proof|0 screenshots|qa android cleanup|not confirmed to have run/)
  }
  assert.match(terminal({ ...report.result, bundle: { intact: true } }), /`proof\/01\/`/)
  const zip = makeBundle(report)
  assert.equal(verifyPackage(zip).intact, true)
  assert.match(Buffer.from(unzipSync(zip)["index.html"]!).toString(), /Receipt only · screenshots off by choice/)
  const { xml, ...counts } = junit(report)
  assert.deepEqual(counts, { tests: 5, failures: 0, errors: 0, skipped: 0 })
  assert.deepEqual(cases(xml), ["step-01 pass", "step-02 pass", "Staging traffic pass", "Backend assertion pass", "State cleanup pass"])
})

test("the exact recovery command appears once, only for an outstanding cleanup, and never in CI", () => {
  const report = staged({ ...good, verification: "mismatch", cleanup: "unconfirmed" })
  for (const text of views(report)) {
    assert.equal(text.split(command).length, 2, text)
    assert.match(text, /machine that ran the check/)
    assert.match(text, /backend state differed/)
    assert.match(text, /Recover the pending cleanup before repeating/)
  }
  assert.match(terminal(report.result), /After the cleanup is confirmed, preview a repeat/)
  const { xml, ...counts } = junit(report)
  assert.deepEqual(counts, { tests: 5, failures: 1, errors: 1, skipped: 0 })
  assert.deepEqual(cases(xml).slice(3), [
    "Backend assertion failure qa.staging-assertion", "State cleanup error qa.staging-cleanup",
  ])
  // Lost evidence replaces the general next step. The obligation remains.
  const lost = structuredClone(report)
  delete lost.result.items[0]!.proof
  lost.result.items[0]!.next = "Restore the original evidence or run a fresh verification."
  lost.proofs = []
  for (const text of views(lost)) {
    assert(text.includes(command))
    assert.match(text, /original receipt is unavailable/)
  }
  assert(!cases(junit(lost).xml).some((c) => c.endsWith(" pass")))
})

test("a phone that never started is not described as a tested app", () => {
  for (const cancelled of [false, true]) {
    const report = staged({}, { steps: [], error: "Could not start the phone.", cancelled })
    for (const text of views(report)) {
      assert.match(text, /app was not confirmed to have run/)
      assert.match(text, /None received|none received/)
      assert.doesNotMatch(text, /skipped a required request|qa android cleanup/)
    }
    const { xml } = junit(report)
    assert.match(xml, /staging\.app" value="not-confirmed"/)
    assert.doesNotMatch(xml, /earlier step stopped/)
    assert.deepEqual(cases(xml).slice(1, 5), [
      "step-02 skipped", "Staging traffic skipped", "Backend assertion skipped", "State cleanup skipped",
    ])
  }
  const contacted = staged({ traffic: [once, none, none], cleanup: "verified" }, { steps: ["inconclusive"] })
  for (const text of views(contacted)) assert.match(text, /contacted, but no journey step was confirmed/)
})

test("incomplete traffic names the endpoint locally and gives CI one cause", () => {
  const missing = staged({ traffic: [once, none, none], cleanup: "verified" })
  for (const text of views(missing)) {
    assert.match(text, /POST \/orders · expected 1 · 0 received · 0 delivered/)
    assert.match(text, /Check why the app skipped a required request/)
  }
  assert.doesNotMatch(terminal(missing.result), /GET \/catalog/)
  assert.match(brief(missing.result), /\n\nRecorded issues\n\n- The app did not complete/)
  assert.deepEqual(cases(junit(missing).xml).slice(2), [
    "Staging traffic error qa.staging-traffic", "Backend assertion skipped", "State cleanup pass",
  ])
  const failed = staged({ traffic: [once, none, none], cleanup: "verified" }, { steps: ["fail"] })
  const { failures, errors, skipped } = junit(failed)
  assert.deepEqual([failures, errors, skipped], [1, 0, 3])
  assert.doesNotMatch(terminal(failed.result), /with its screen/)
  const refused = staged({ ...good, verification: "not run", blocked: 2 })
  assert.match(terminal(refused.result), /2 refused by the policy/)
  assert.match(junit(refused).xml, /staging\.refused" value="2"/)
})

test("a missing screen after a refused or failed delivery does not establish a product failure", () => {
  for (const reason of [{ blocked: 1 }, { errors: 1 }]) {
    const report = staged({ traffic: [once, none, none], cleanup: "verified", ...reason },
      { steps: ["pass", "fail"] })
    assert.equal(report.result.verdict, "inconclusive")
    const item = report.result.items[0]!
    assert.equal(item.rows[0]!.status, "pass")
    assert.equal(item.rows[1]!.status, "inconclusive")
    assert.match(item.rows[1]!.reason!, /staging request was blocked or failed/)
    assert.equal(junit(report).failures, 0)
    assert.equal(verifyPackage(makeBundle(report)).verdict, "inconclusive")
  }
})

test("the first gateway problem reaches local reports and ZIPs, while JUnit keeps its details out", () => {
  const counts = { traffic: [once, { received: 1, delivered: 0 }, none], errors: 1, cleanup: "verified" as const }
  const report = staged({ ...counts, problem: { kind: "status", route: 1, status: 503 } })
  const item = report.result.items[0]!
  assert.equal(item.verdict, "inconclusive")
  assert.deepEqual(item.issues, [
    "An approved staging request did not complete successfully.",
    "First staging problem · POST /orders returned HTTP 503. Check the staging service's logs for this run ID.",
  ])
  for (const text of views(report)) assert.match(text, /POST \/orders returned HTTP 503/)
  const zip = verifyPackage(makeBundle(report))
  assert.deepEqual([zip.intact, zip.verdict], [true, "inconclusive"])
  assert.doesNotMatch(junit(report).xml, /\/orders|503|Overall result/)
  // A report from before the diagnostic keeps its issues and stays valid.
  const older = staged(counts)
  assert.deepEqual(older.result.items[0]!.issues, item.issues.slice(0, 1))
  assert.equal("problem" in older.result.items[0]!.android!.staging!, false)
  assert.equal(verifyPackage(makeBundle(older)).intact, true)
})

test("JUnit has counts and fixed states without staging, run or APK details", () => {
  const reports = [
    staged(good),
    staged({ ...good, cleanup: "unconfirmed" }),
    staged({ traffic: [once, { received: 1, delivered: 0 }, none], errors: 1, blocked: 1, cleanup: "unconfirmed" },
      { steps: ["pass", "fail"], error: "Problem at https://stage.example.org/orders for org.private.notes." }),
    staged({}, { steps: [], cancelled: true }),
  ]
  for (const report of reports) {
    const { xml } = junit(report)
    assert(!xml.includes(run))
    assert.doesNotMatch(xml, /example\.org|\/orders|\/catalog|\/state|\/release|order_count|org\.private|9\.8-internal|Private|team/)
    assert.match(xml, /qa\.android\.staging\.required" value="2"/)
    assert.match(xml, /qa\.android\.staging\.screenshots" value="off"/)
  }
  assert.match(junit(reports[2]!).xml, /1 other recorded problem/)
})

test("reports without a staged phone keep their exact historical bytes", () => {
  const { staging: _, ...plain } = app
  const phone = (name: string, extra: object): Target => ({
    id: name, kind: "android", title: "Phone " + name, verdict: "fail", issues: ["The phone stopped <early>."],
    next: "Compare the first failing step with its screen, then repeat against the next APK.",
    android: {
      package: plain.package, version: plain.version, sha256: plain.sha256, identity: plain.identity,
      size: plain.size, device: "Android 36.1 · x86_64 · offline", steps: 2, ...extra,
    },
    rows: [
      { id: "step-01", title: "Save", status: "fail", reason: "Save did not appear.",
        screen: { file: "01.png", size: 100, sha256: hash("screen") } },
      { id: "step-02", title: "See", status: "inconclusive", reason: "Not run after an earlier step stopped the journey." },
    ],
    proof: { folder: name === "offline" ? "proof/01/" : "proof/02/", verified: 1 },
  })
  const v = verification([phone("offline", {}), phone("guest", {
    device: "Android 36.1 · x86_64 · guest JSON",
    guest: { environment: "team", source: "news", host: "stage.example.org", binding: hash("guest"), requests: 2, delivered: 1, bytes: 42 },
  })])
  const outputs = [terminal(v), brief(v), overview(v), overview(v, true), junit({ result: v, proofs: [] }).xml]
  // Recorded with the report code from before staged journeys.
  assert.deepEqual(outputs.map((text) => hash(text)), [
    "55e8472e9ab7fcb8bc5c11fe1aa288f89dd99186d8c2873ca8e4bcb3be8d4175",
    "330c3b56e87f51ddc69c89f6fe83b5cf5f95c7fd0b25799f541596a7021e4554",
    "676697b052758174139146acf7f9738758fd43a3041647c4b3954841c18bd82c",
    "9a62327b525a4421728490fca1edbc814663e1662dd5f3c7089b19fadfb4840e",
    "136aca75354e79a4f2e066dba2d063fef6dc4956f133509cb6bbfd90070b6d75",
  ])
})
