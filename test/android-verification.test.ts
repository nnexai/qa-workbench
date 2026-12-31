import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PNG } from "pngjs"
import { unzipSync } from "fflate"
import axe from "axe-core"
import type { AndroidPlan } from "../src/android/registry.ts"
import type { JourneyResult } from "../src/android/driver.ts"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { hash } from "../src/work/projects.ts"
import { pack, type Files } from "../src/proof-zip.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { checkedResult, totals, type Verification } from "../src/verify/result.ts"
import { previewVerification, verificationSchema } from "../src/verify/plan.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { junit } from "../src/verify/junit.ts"
import { finishRecord, forget, startRecord } from "../src/verify/records.ts"
import { accessible, fits } from "./web-checks.ts"

const plan: AndroidPlan = {
  name: "notes", title: "Keep a note", package: "org.qa.notes", version: "2.0", size: 34567,
  identity: hash("journey"), sha256: hash("build"),
  steps: [{ action: "tap", title: "Save" }, { action: "visible", title: "Saved note" }],
}

// The separate driver tests cover the emulator. These use known, distinct
// images to exercise all result paths even on machines without a phone SDK.
function fixture(status: "pass" | "cancelled" | "fail" | "incomplete" = "pass", reads?: number, bootRetry?: true) {
  const id = randomUUID()
  const started = new Date().toISOString()
  const folder = phoneDir(id)
  mkdirSync(folder, { recursive: true })
  const data: JourneyResult = { observations: [], bootRetry }
  for (const [index, step] of plan.steps.entries()) {
    if (index && (status === "cancelled" || status === "fail" || status === "incomplete")) break
    const png = new PNG({ width: 540, height: 1140 })
    png.data.fill(index ? 0x55 : 0x33)
    const image = "0" + (index + 1) + ".png"
    writeFileSync(join(folder, image), PNG.sync.write(png))
    data.observations.push({
      index, title: step.title, status: status === "fail" ? "fail" : "pass", image,
      reason: status === "fail" ? "Save did not appear." : "Observed control.",
    })
  }
  const expected = { ...plan }
  if (reads !== undefined) {
    expected.guest = { environment: "team", source: "news", host: "staging.example.org", binding: hash("source") }
    data.guest = { requests: reads, delivered: reads, bytes: 42 * reads }
  }
  const { target, proof } = phoneResult(id, expected, data, "proof/01/", status === "cancelled")
  const result: Verification = {
    format: "qa.verification/v1", id, started, title: plan.title, stamp: hash(id),
    ended: new Date().toISOString(), ...totals([target]), items: [target],
  }
  startRecord({
    id, started, title: plan.title, stamp: result.stamp,
    targets: [{ id: plan.name, kind: "android", title: plan.title, phase: status === "cancelled" ? "cancelled" : "measured" }],
  })
  finishRecord(id, result)
  return { result, proofs: [proof] }
}

test("A guest Android success needs complete deliveries and a matching source receipt", async () => {
  const noRead = fixture("pass", 0)
  assert.equal(noRead.result.verdict, "inconclusive")
  assert.equal(noRead.result.items[0]?.rows[1]?.status, "pass")
  assert.equal(verifyPackage(makeBundle(noRead, "evidence")).intact, true)
  const fresh = fixture("pass", 2)
  assert.equal(fresh.result.verdict, "pass")
  assert.equal(verifyPackage(makeBundle(fresh, "evidence")).intact, true)
  const { xml } = junit(fresh)
  assert.match(xml, /qa\.android\.guest\.delivered" value="2"/)
  assert(!xml.includes("staging.example.org"))
  assert.equal(junit(noRead).errors, 1)
  for (const patch of [{ delivered: 1 }, { delivered: 3 }, { bytes: 0 }, { requests: 9 }, { bytes: 524289 }]) {
    const changed = structuredClone(fresh.result)
    Object.assign(changed.items[0]!.android!.guest!, patch)
    assert.throws(() => checkedResult(changed))
  }
  const receipt = join(phoneDir(fresh.result.id), "receipt.json")
  writeFileSync(receipt, readFileSync(receipt, "utf8").replace("staging.example.org", "other.example.org"))
  assert.equal((await open(fresh.result.id)).verified!.result.verdict, "inconclusive")
})

test("Android selection is explicit and a missing app cannot initiate an emulator or pass", async () => {
  const input = { format: "qa.verify/v1", android: "unknown-app" }
  for (const invalid of [{ apk: "/client/code.apk" }, { android: "../app" }, { environment: "web" },
    { tests: ["probe"] }, { projects: [{ project: "repo" }] }, { collections: ["mix"] }])
    assert.equal(verificationSchema.safeParse({ ...input, ...invalid }).success, false)
  const preview = await previewVerification(input)
  assert("blocked" in preview.subjects[0]!)
  const { result } = await execute({ input, expect: preview.stamp })
  assert.equal(result.verdict, "inconclusive")
  assert.equal(result.items[0]?.proof, undefined)
  assert(!existsSync(phoneDir(result.id)))
})

test("Android proof is bound to the step, build, verification and exact PNG even after rezipping", async () => {
  const fresh = fixture()
  const id = fresh.result.id
  const bundle = makeBundle(fresh, "evidence")
  assert.equal(verifyPackage(bundle).intact, true)
  const images = unzipSync(bundle)
  const reduced = makeBundle(fresh)
  assert(verifyPackage(reduced).intact)
  const summary = unzipSync(reduced)
  assert(!Object.keys(summary).some((n) => /\.apk$|\.png$/.test(n)))
  assert(!Buffer.from(summary["index.html"]!).toString().includes("01.png"))
  assert(Buffer.from(images["index.html"]!).toString().includes("proof/01/01.png"))
  assert(Buffer.from(summary["brief.md"]!).toString().includes(plan.sha256))
  function rehash(files: Files) {
    const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString())
    for (const entry of manifest.files) {
      const file = Buffer.from(files[entry.path]!)
      entry.sha256 = hash(file)
      entry.size = file.length
    }
    files["manifest.json"] = Buffer.from(JSON.stringify(manifest))
    return pack(files)
  }
  const swapped = { ...images, "proof/01/02.png": images["proof/01/01.png"]! }
  assert(!verifyPackage(rehash(swapped)).intact)
  const changed = structuredClone(fresh.result)
  changed.items[0]!.android!.sha256 = hash("different build")
  assert(!verifyPackage(rehash({ ...images, "verification.json": Buffer.from(JSON.stringify(changed)) })).intact)
  changed.items[0]!.rows.pop()
  assert.throws(() => checkedResult(changed))
  const reopened = await open(id)
  assert.equal(reopened.verified?.result.verdict, "pass")
  const first = join(phoneDir(id), "01.png")
  writeFileSync(first, images["proof/01/02.png"]!)
  const lost = (await open(id)).verified!
  assert.equal(lost.result.verdict, "inconclusive")
  assert(!lost.result.items[0]!.proof)
  assert(lost.result.items[0]!.rows.every((r) => r.status === "inconclusive"))
  assert(verifyPackage(makeBundle(lost)).intact)
  forget(id)
  assert(!existsSync(phoneDir(id)))
})

test("An interrupted phone cannot pass a partial journey or turn a real mismatch into a skip", async () => {
  for (const status of ["fail", "incomplete", "cancelled"] as const) {
    const { result } = fixture(status)
    assert.equal(result.verdict, status === "incomplete" ? "inconclusive" : status)
    assert.equal(result.items[0]!.rows[1]?.status, status === "cancelled" ? "cancelled" : "inconclusive")
    const v = (await open(result.id)).verified!
    assert(verifyPackage(makeBundle(v, "evidence")).intact)
    rmSync(join(phoneDir(result.id), "receipt.json"))
    assert.equal((await open(result.id)).verified?.result.verdict, result.verdict)
    forget(result.id)
  }
})

test("Runs opens a phone report, serves only its verified images and degrades when evidence is lost", async (t) => {
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(9000)
  const { result: { id } } = fixture("pass", undefined, true)
  const retried = page.getByText(/one fresh phone was tried/)
  await page.goto(ui.url + "/#runs")
  const link = page.locator('a[href="#runs/report/' + id + '"]')
  await link.click()
  await page.locator(".phone-screen img").last().scrollIntoViewIfNeeded()
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".phone-screen img")].every((i) => i.naturalWidth === 540))
  assert.equal(await retried.count(), 1)
  await page.evaluate(axe.source)
  await fits(page)
  await accessible(page)
  const get = async (name: string) => page.evaluate(async (path) => (await fetch(path)).status, "/api/verify/" + id + "/images/" + name)
  assert.equal(await get("01.png"), 200)
  assert.equal(await get("03.png"), 400)
  assert.equal(await get("receipt.json"), 400)
  const path = join(phoneDir(id), "01.png")
  assert(readFileSync(path).length > 100)
  writeFileSync(path, "missing")
  assert.equal(await get("01.png"), 400)
  await page.getByRole("button", { name: "Recheck evidence" }).click()
  await page.getByText(/The original Android evidence is missing/).waitFor()
  assert.equal(await page.locator(".phone-screen").count(), 0)
  assert.equal(await retried.count(), 0)
})
