import { release, saveCheck, sites, suite } from "./suite-fixture.ts"
import { temp } from "./support.ts"
import { update } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { PNG } from "pngjs"
import { unzipSync } from "fflate"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import { getRun, removeCase, root } from "../src/local.ts"
import { removeRun } from "../src/run.ts"
import { brief } from "../src/verify/brief.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { previewGaps, previewVerification, verificationSchema } from "../src/verify/plan.ts"
import { finishRecord, latestRecords, record, startRecord } from "../src/verify/records.ts"
import { reopen } from "../src/verify/reopen.ts"
import { checkedResult, totals, type Verification } from "../src/verify/result.ts"
import type { Verified } from "../src/verify/run.ts"
import { workDir } from "../src/work/artifacts.ts"
import { hash } from "../src/work/projects.ts"

const errors = (input: unknown) => {
  const parsed = verificationSchema.safeParse(input)
  assert.equal(parsed.success, false, JSON.stringify(input))
  return parsed.error!.issues.map((i) => i.path.join(".") + " " + i.message).join("\n")
}
const by = (v: Verification, id: string) => v.items.find((t) => t.id === id)!

test("a suite accepts only explicit, distinct deployments and explains a malformed entry", () => {
  const web = { environment: "web" }
  assert.match(errors(suite()), /deployments/)
  assert.match(errors(suite(web, web)), /each environment once/)
  assert.match(errors(suite({ android: "a" }, { android: "a" })), /each Android journey once/)
  assert.match(errors(suite(...Array.from({ length: 11 }, (_, i) => ({ environment: "s" + i })))), /up to 10/)
  assert.match(errors(suite({ environment: "web", android: "a" })), /either an environment or an android/)
  for (const entry of [{}, null, "web", ["web"], { project: "repo" }, { environment: undefined }])
    assert.match(errors(suite(entry)), /environment/, JSON.stringify(entry))
  assert.match(errors(suite({ ...web, tests: [] })), /deployments\.0/)
  assert.match(errors(suite({ ...web, tests: ["a", "a"] })), /saved test once/)
  assert.match(errors(suite({ ...web, waitSeconds: 5 })), /release before waiting/)
  assert.match(errors(suite({ ...web, release, waitSeconds: 601 })), /600/)
  assert.match(errors(suite({ ...web, url: "https://other.invalid" })), /url/)
  assert.match(errors(suite({ android: "a", tests: ["x"] })), /tests/)
  assert.match(errors(suite({ android: "../a" })), /short lowercase name/)
  for (const other of [{ environment: "web" }, { android: "a" }, { tests: ["x"] }, { release }, { waitSeconds: 5 },
    { projects: [{ project: "repo" }] }, { collections: ["group"] }])
    assert.match(errors({ ...suite(web), ...other }), /inside deployments/, JSON.stringify(other))
  // Android moves first. The author's site order stays, and parsing the
  // stored form again cannot reorder it.
  const parsed = verificationSchema.parse(suite({ environment: "z" }, { android: "app" }, { environment: "b" }))
  assert.deepEqual(parsed.deployments, [{ android: "app" }, { environment: "z" }, { environment: "b" }])
  assert.deepEqual(verificationSchema.parse(parsed), parsed)
  assert(verificationSchema.safeParse(suite({ android: "a" }, ...Array.from({ length: 10 }, (_, i) => ({ environment: "s" + i })))).success)
  // Earlier requests keep the same parsed content, and so the same stamps.
  assert.equal("deployments" in verificationSchema.parse({ format: "qa.verify/v1", environment: "web" }), false)
})

test("a missing Android app stays visible while both sites run against their own origin", async (t) => {
  const { calls } = await sites(t, "shop", "api")
  const input = suite({ environment: "shop", release }, { environment: "api", tests: ["api-health"] }, { android: "absent" })
  const preview = await prepareJob({ input })
  assert.deepEqual(preview.subjects.map((s) => s.kind + " " + s.id), ["android absent", "environment shop", "environment api"])
  assert("blocked" in preview.subjects[0]!)
  assert(previewGaps(preview))
  assert.equal(preview.title, "Release suite · 3 targets")
  assert.deepEqual(calls, [])
  const done = await execute({ input, expect: preview.stamp })
  const { result } = done
  assert.deepEqual(calls.splice(0), ["shop /build", "shop /health", "shop /build", "api /health"])
  assert.equal(result.verdict, "inconclusive")
  assert.equal(result.ready, false)
  assert.deepEqual(result.summary, { targets: 3, passed: 2, failed: 0, inconclusive: 1, review: 0, cancelled: 0 })
  assert(!existsSync(phoneDir(result.id)))
  for (const id of ["shop", "api"]) {
    const item = by(result, id)
    assert.equal(item.verdict, "pass", JSON.stringify(item))
    assert.deepEqual(item.rows.map((r) => r.id), [id + "-health"])
    assert.equal(getRun(item.rows[0]!.run!).plan.target, id)
  }
  assert.equal(by(result, "api").release, undefined)
  const text = brief(result)
  assert.match(text, /# QA · inconclusive · 2\/3 targets passed/)
  assert(text.indexOf("android absent") < text.indexOf("environment shop"))
  const archive = makeBundle(done, "evidence")
  const audit = verifyPackage(archive)
  assert(audit.intact, audit.reasons.join())
  assert.equal(audit.ready, false)
  assert(!archive.toString().includes("PrivateCanary"))
  const page = Buffer.from(unzipSync(archive)["index.html"]!).toString()
  assert.match(page, /absent/)
  assert.match(page, /2 of 3 targets passed/)
  // A repeat keeps the three targets. It never drops the one that is blocked.
  const again = await prepareJob({ repeat: result.id })
  assert.deepEqual(again.subjects.map((s) => s.id), ["absent", "shop", "api"])
  assert.deepEqual(again.previous?.targets.map((p) => p.release), [undefined, "rc-2", undefined])
  await assert.rejects(prepareJob({ repeat: result.id, release: "rc-3" }), /suite repeat keeps each release ID/)
  const repeated = await execute({ repeat: result.id, expect: again.stamp })
  assert.equal(repeated.result.previous?.id, result.id)
  assert.equal(repeated.result.summary.passed, 2)
  assert.notEqual(by(repeated.result, "api").rows[0]!.run, by(result, "api").rows[0]!.run)
  assert.deepEqual(calls.splice(0), ["shop /build", "shop /health", "shop /build", "api /health"])
})

test("a wrong release, a failure or an unknown environment never affects another site's result", async (t) => {
  const { calls, state } = await sites(t, "one", "two", "three")
  state.one!.build = "rc-1"
  state.two!.healthy = false
  const input = suite(
    { environment: "one", release }, { environment: "gone" }, { environment: "two", release },
    { environment: "three", release }, { environment: "three-typo", tests: ["three-health"] },
  )
  const done = await execute({ input })
  const { result } = done
  assert.deepEqual(result.items.map((i) => i.id + " " + i.verdict),
    ["one inconclusive", "gone inconclusive", "two fail", "three pass", "three-typo inconclusive"])
  assert.equal(result.verdict, "fail")
  assert.deepEqual(calls.splice(0), ["one /build", "two /build", "two /health", "two /build", "three /build", "three /health", "three /build"])
  assert.match(by(result, "one").rows[0]!.reason!, /release was not confirmed/)
  assert.equal(by(result, "three").release?.after?.status, "match")
  assert(verifyPackage(makeBundle(done)).intact)
  // Without the failure, one mismatched release still prevents a pass.
  state.two!.healthy = true
  const mismatch = await execute({ input: suite({ environment: "one", release }, { environment: "two", release }) })
  assert.equal(mismatch.result.verdict, "inconclusive")
  state.one!.build = "rc-2"
  const pass = await execute({ repeat: mismatch.result.id })
  assert.equal(pass.result.verdict, "pass")
  assert(pass.result.ready)
})

test("a changed approval starts nothing and a mid-suite change blocks only its own site", async (t) => {
  const { calls, state } = await sites(t, "first", "second")
  const input = suite({ environment: "first" }, { environment: "second" })
  const { stamp } = await previewVerification(input)
  await assert.rejects(execute({ input: suite({ environment: "second" }, { environment: "first" }), expect: stamp }), /changed/)
  await assert.rejects(execute({ input: suite({ environment: "first" }), expect: stamp }), /changed/)
  await saveCheck("second", "second-extra")
  await assert.rejects(execute({ input, expect: stamp }), /changed/)
  assert.deepEqual(calls, [])
  // The first site is mid-request when another test is saved on the second.
  state.first!.hold = async () => { await saveCheck("second", "second-late") }
  const { result } = await execute({ input })
  state.first!.hold = undefined
  assert.deepEqual(calls.splice(0), ["first /health"])
  assert.equal(by(result, "first").verdict, "pass")
  const second = by(result, "second")
  assert.equal(second.verdict, "inconclusive")
  assert.deepEqual(second.rows.map((r) => [r.id, r.status, r.run]), [
    ["second-extra", "inconclusive", undefined], ["second-health", "inconclusive", undefined],
  ])
  assert.match(second.issues[0]!, /selection changed/)
  // The repeat is held to the original scope of each target by position.
  const repeat = await prepareJob({ repeat: result.id })
  assert(!("blocked" in repeat.subjects[0]!))
  assert.match((repeat.subjects[1] as { blocked: string }).blocked, /saved journeys changed/)
  const { result: later } = await execute({ repeat: result.id })
  assert.deepEqual(later.items.map((i) => i.verdict), ["pass", "inconclusive"])
  assert.deepEqual(calls.splice(0), ["first /health"])
  // A blocked repeat cannot launder the changed scope on the next attempt.
  assert("blocked" in (await prepareJob({ repeat: later.id })).subjects[1]!)
})

test("stopping keeps finished sites, cancels the active one and never contacts the rest", async (t) => {
  const { calls, state } = await sites(t, "done", "active", "later")
  const controller = new AbortController()
  state.active!.hold = () => controller.abort()
  const input = suite({ android: "absent" }, { environment: "done" }, { environment: "active" }, { environment: "later" })
  const done = await execute({ input }, { signal: controller.signal })
  const { result } = done
  assert.deepEqual(calls, ["done /health", "active /health"])
  assert.equal(result.verdict, "cancelled")
  assert.deepEqual(result.items.map((i) => i.verdict), ["inconclusive", "pass", "cancelled", "cancelled"])
  assert.deepEqual(by(result, "later").rows.map((r) => [r.id, r.status, r.run]), [["later-health", "cancelled", undefined]])
  assert.match(by(result, "later").rows[0]!.reason!, /Stopped before this target started/)
  assert(verifyPackage(makeBundle(done)).intact)
  assert.equal((await open(result.id)).verified?.result.verdict, "cancelled")
})

test("evidence cannot move between sites, be shared, or disappear without weakening its target", async (t) => {
  await sites(t, "east", "west")
  const done = await execute({ input: suite({ environment: "east", release }, { environment: "west", release }) })
  const { result } = done
  assert.equal(result.verdict, "pass", JSON.stringify(result.items))
  const bundle = makeBundle(done, "evidence")
  assert(verifyPackage(bundle).ready)
  const altered = (edit: (v: Verification) => void) => {
    const v = structuredClone(result)
    edit(v)
    Object.assign(v, totals(v.items))
    return v
  }
  const rejected: [string, (v: Verification) => void][] = [
    ["one run for two sites", (v) => (v.items[1]!.rows[0]!.run = v.items[0]!.rows[0]!.run)],
    ["one release check for two sites", (v) => (v.items[1]!.release = structuredClone(v.items[0]!.release))],
    ["the same site twice", (v) => (v.items[1]!.id = "east")],
    ["a project beside a site", (v) => (v.items[1]!.kind = "project")],
    ["a collection beside a site", (v) => { v.items[1]!.kind = "collection"; delete v.items[1]!.release }],
    ["a phone after a site", (v) => (v.items[1] = { kind: "android", id: "app", title: "App", verdict: "inconclusive", rows: [], issues: ["Blocked."] })],
    ["a dropped first site", (v) => v.items.shift()],
  ]
  for (const [name, edit] of rejected) assert.throws(() => checkedResult(altered(edit)), /target|proof/, name)
  // Swapped runs are structurally valid. Both the archive and a local reopen
  // must notice that each run belongs to the other environment.
  const swap = (v: Verification) => {
    const [a, b] = [v.items[0]!, v.items[1]!]
    ;[a.rows[0]!.run, b.rows[0]!.run] = [b.rows[0]!.run, a.rows[0]!.run]
  }
  checkedResult(altered(swap))
  assert(!verifyPackage(update(bundle, "verification.json", swap)).intact)
  const swapped = reopen(altered(swap)).result
  assert.deepEqual(swapped.items.map((i) => [i.verdict, !!i.proof]), [["inconclusive", false], ["inconclusive", false]])
  // A sealed record cannot lose its last target, even with matching totals.
  const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
  try {
    const { result: original, progress } = db.prepare("SELECT result,progress FROM verification WHERE id=?").get(result.id)!
    const save = (contents: string, sealed: string) =>
      db.prepare("UPDATE verification SET result=?,progress=? WHERE id=?").run(contents, sealed, result.id)
    const short = JSON.stringify(altered((v) => v.items.pop()))
    save(short, String(progress))
    assert.throws(() => record(result.id), /changed since completion/)
    const unsealed = JSON.parse(String(progress))
    delete unsealed.digest
    save(short, JSON.stringify(unsealed))
    assert.throws(() => record(result.id), /could not be matched/)
    save(String(original), String(progress))
  } finally {
    db.close()
  }
  removeRun(result.items[1]!.rows[0]!.run!)
  const { verified } = await open(result.id)
  assert.deepEqual(verified!.result.items.map((i) => i.verdict), ["pass", "inconclusive"])
  assert.equal(verified!.result.ready, false)
  assert(verifyPackage(makeBundle(verified!)).intact)
})

test("a phone and a site share one report with separate evidence", async (t) => {
  await sites(t, "store")
  const { result: base, proofs } = await execute({ input: suite({ android: "notes" }, { environment: "store" }) })
  // The driver tests cover the emulator. Known images exercise the combined
  // report on machines without one.
  const plan: AndroidPlan = {
    name: "notes", title: "Keep a note", package: "org.qa.notes", version: "2.0", size: 34567,
    identity: hash("journey"), sha256: hash("build"), steps: [{ action: "visible", title: "Saved note" }],
  }
  const id = randomUUID()
  mkdirSync(phoneDir(id), { recursive: true })
  const png = new PNG({ width: 540, height: 1140 })
  png.data.fill(0x33)
  writeFileSync(join(phoneDir(id), "01.png"), PNG.sync.write(png))
  const { target, proof } = phoneResult(id, plan, {
    observations: [{ index: 0, title: "Saved note", status: "pass", reason: "Observed control.", image: "01.png" }],
  }, "proof/01/")
  const items = [target, base.items[1]!]
  const result: Verification = { ...base, id, items, ...totals(items) }
  const verified: Verified = { result, proofs: [proof, ...proofs] }
  assert.equal(result.verdict, "pass")
  const audit = verifyPackage(makeBundle(verified, "evidence"))
  assert(audit.intact && audit.ready, audit.reasons.join())
  startRecord({
    id, started: result.started, title: result.title, stamp: hash(id),
    targets: items.map(({ kind, id, title, rows }) => ({
      kind, id, title, phase: "measured", runs: rows.flatMap((r) => (r.run ? [r.run] : [])),
    })),
  })
  finishRecord(id, { ...result, stamp: hash(id) })
  rmSync(join(phoneDir(id), "01.png"))
  const lost = (await open(id)).verified!.result
  assert.deepEqual(lost.items.map((i) => i.verdict), ["inconclusive", "pass"])
})

test("the CLI previews, pins, runs and audits a suite from one file", async (t) => {
  const { calls, state } = await sites(t, "front", "back")
  const file = join(temp, "suite.json")
  const cli = (...args: string[]) =>
    new Promise<{ code: number; out: any }>((resolve) =>
      execFile(process.execPath, [join(root, "src/cli.ts"), "verify", ...args, "--json"], { cwd: root, timeout: 30000 },
        (error, stdout, stderr) => {
          let out: unknown = stderr
          try { out = JSON.parse(stdout) } catch { /* An error is plain text. */ }
          resolve({ code: Number(error?.code ?? 0), out })
        }))
  const input = suite({ environment: "front", release }, { environment: "back" })
  writeFileSync(file, JSON.stringify(input))
  const preview = await cli("--file", file, "--plan")
  assert.equal(preview.code, 0)
  assert.equal(preview.out.stamp, (await previewVerification(input)).stamp)
  assert.deepEqual(calls, [])
  const refused = await cli("--file", file, "--release", "rc-3", "--plan")
  assert.notEqual(refused.code, 0)
  const started = await cli("--file", file, "--expect", preview.out.stamp, "--background")
  assert.equal(started.code, 0)
  assert.equal(started.out.view, "#runs/report/" + started.out.id)
  const zip = join(temp, "suite.zip")
  const collected = await cli("--result", started.out.id, "--wait", "--out", zip)
  assert.equal(collected.code, 0, JSON.stringify(collected.out))
  assert.equal(collected.out.items.length, 2)
  assert.deepEqual(calls.splice(0), ["front /build", "front /health", "front /build", "back /health"])
  const audit = await cli("--audit", zip)
  assert.deepEqual([audit.code, audit.out.ready], [0, true])
  // The same file keeps reporting the site that cannot be verified.
  removeCase("back-health")
  const gap = await cli("--file", file, "--plan")
  assert.equal(gap.code, 2)
  const blocked = await cli("--file", file)
  assert.equal(blocked.code, 2)
  assert.deepEqual(blocked.out.items.map((i: { verdict: string }) => i.verdict), ["pass", "inconclusive"])
  state.front!.healthy = false
  assert.equal((await cli("--file", file)).code, 1)
  assert.equal(latestRecords(1)[0]!.targets.length, 2)
})
