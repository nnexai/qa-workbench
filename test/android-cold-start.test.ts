import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { runJourney } from "../src/android/driver.ts"
import { phoneDir } from "../src/android/evidence.ts"
import { pack, unpack } from "../src/proof-zip.ts"
import { brief as terminal } from "../src/verify/brief.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { junit } from "../src/verify/junit.ts"
import { comparePhones } from "../src/verify/phone-diff.ts"
import { reopen } from "../src/verify/reopen.ts"
import { checkedResult, type Verification } from "../src/verify/result.ts"
import { brief, overview } from "../src/verify/view.ts"
import { hash } from "../src/work/projects.ts"
import { phoneRun, type Mark } from "./phone-diff-fixture.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"

const stalled = String.raw`os.write(2, b"\0qa:problem:bootwait\0")`
const retry = "Trying one fresh phone"

async function boot(t: TestContext, exit: string, next?: "repaired" | "cancel" | "no tools") {
  simulatedPhone(undefined, t)
  const file = apk("retry")
  const script = join(temp, "sdk/emulator/phone.py")
  const working = readFileSync(script)
  writeFileSync(script, "import os, sys\n" + exit + "\nsys.exit(1)\n")
  const output = mkdtempSync(join(temp, "proof-"))
  const events: string[] = []
  const stop = new AbortController()
  let reads = 0
  const result = await runJourney({
    apk: file, output,
    journey: { title: "Open", package: "org.qa.notes", steps: [{ action: "visible", label: "Saved" }] },
    signal: AbortSignal.any([t.signal, stop.signal]),
    progress(text) {
      events.push(text)
      if (!text.includes(retry)) return
      if (next === "cancel") stop.abort()
      if (next === "no tools") rmSync(join(temp, "sdk/platform-tools/adb"))
      if (next === "repaired") {
        writeFileSync(script, working)
        // The original upload may have changed while Android was starting.
        writeFileSync(file, "changed")
      }
    },
    async readGuestJson() {
      reads++
      return Buffer.from('{"ok":true}')
    },
  })
  return {
    result, reads,
    starts: events.filter((s) => s.startsWith("Starting Android")).length,
    retries: events.filter((s) => s.includes(retry)).length,
  }
}

test("a cold boot can recover once using the same reviewed APK and one guest request", async (t) => {
  const { result, reads, starts, retries } = await boot(t, stalled, "repaired")
  assert.equal(starts, 2)
  assert.equal(retries, 1)
  assert.equal(result.error, undefined)
  assert.equal(result.bootRetry, true)
  assert.equal(reads, 1)
  assert.deepEqual(result.observations.map((o) => [o.status, o.reason]), [["pass", "Fresh phone."]])
})

test("a second timeout stops without installing or reading the endpoint", async (t) => {
  const { result, reads, starts, retries } = await boot(t, stalled)
  assert.deepEqual([starts, retries, reads], [2, 1, 0])
  assert.match(result.error!, /booting/)
  assert.equal(result.bootRetry, true)
  assert.deepEqual(result.observations, [])
})

test("cancelling between boot attempts prevents the second phone", async (t) => {
  const { result, starts, retries, reads } = await boot(t, stalled, "cancel")
  assert.deepEqual([starts, retries, reads], [1, 1, 0])
  assert.match(result.error!, /cancelled/)
  assert(!("bootRetry" in result))
})

test("a second phone that could not be launched is not recorded as tried", async (t) => {
  const { result, starts, retries, reads } = await boot(t, stalled, "no tools")
  assert.deepEqual([starts, retries, reads], [1, 1, 0])
  assert.ok(result.error)
  assert(!("bootRetry" in result))
})

for (const [name, exit] of [
  ["installation started", 'print(\'{"setup":"install"}\', flush=True)\n' + stalled],
  ["unexpected startup output", 'os.write(2, b"extra")\n' + stalled],
  ["wrong device", stalled.replace("bootwait", "device")],
  ["emulator exited", stalled.replace("bootwait", "boot")],
] as const) {
  test("never retry a phone after " + name, async (t) => {
    const { result, reads, starts, retries } = await boot(t, exit)
    assert.deepEqual([starts, retries, reads], [1, 0, 0])
    assert.ok(result.error)
    assert(!("bootRetry" in result))
    assert.deepEqual(result.observations, [])
  })
}

const note = "one fresh phone was tried"
const all: Mark[] = ["pass", "pass", "pass", "pass"]
const mentions = (v: Verification) => [terminal(v), brief(v), overview(v)].map((text) => text.split(note).length - 1)

test("a report names the second phone once without changing the measured result", () => {
  const cases: [Mark[], string, string?][] = [
    [all, "pass"], [["pass", "fail"], "fail"], [[], "inconclusive", "Android did not finish booting."],
  ]
  for (const [marks, verdict, error] of cases) {
    const usual = reopen(phoneRun({ marks, error }))
    const retried = reopen(phoneRun({ marks, error, bootRetry: true }))
    assert.equal(retried.result.verdict, verdict)
    assert.deepEqual(retried.result.summary, usual.result.summary)
    const { bootRetry, ...android } = retried.result.items[0]!.android!
    assert.equal(bootRetry, true)
    assert.deepEqual({ ...retried.result.items[0], android }, usual.result.items[0])
    assert.deepEqual([mentions(usual.result), mentions(retried.result)], [[0, 0, 0], [1, 1, 1]])

    const { xml: before, ...counts } = junit(usual)
    const { xml: after, ...same } = junit(retried)
    assert.deepEqual(same, counts)
    assert(!before.includes("boot-retry"))
    assert.match(after, /name="qa\.android\.boot-retry" value="true"/)

    // Without a retry, the evidence has the same fields as in older reports.
    const receipt = readFileSync(join(phoneDir(usual.result.id), "receipt.json"), "utf8")
    assert(!(receipt + JSON.stringify(usual.result)).includes("bootRetry"))
    for (const made of [usual, retried])
      for (const mode of ["summary", "evidence"] as const) assert(verifyPackage(makeBundle(made, mode)).intact)
  }
})

test("a second phone does not prevent a comparison with an earlier report", () => {
  const previous = phoneRun({ marks: all })
  const { diff } = comparePhones(phoneRun({ marks: all, previous, bootRetry: true }).id)
  assert(diff.state === "compared")
  assert.equal(diff.first, undefined)
})

test("an added, removed or altered boot fact is refused in the ZIP and the local receipt", () => {
  const receipt = "proof/01/receipt.json"
  const both = ["verification.json", receipt]
  function forge(zip: Buffer, value: unknown, documents: string[]) {
    const { files } = unpack(zip, () => true)
    const read = (name: string) => JSON.parse(Buffer.from(files[name]!).toString())
    for (const name of documents) {
      const doc = read(name)
      const { android } = name === receipt ? doc : doc.items[0]
      android.bootRetry = value
      files[name] = Buffer.from(JSON.stringify(doc))
    }
    const manifest = read("manifest.json")
    for (const f of manifest.files) Object.assign(f, { size: files[f.path]!.length, sha256: hash(Buffer.from(files[f.path]!)) })
    files["manifest.json"] = Buffer.from(JSON.stringify(manifest))
    return verifyPackage(pack(files)).intact
  }
  for (const [bootRetry, changed] of [[true, undefined], [undefined, true]] as const) {
    const result = phoneRun({ marks: all, bootRetry })
    const zip = makeBundle(reopen(result))
    assert.equal(forge(zip, bootRetry, both), true)
    for (const name of both) assert.equal(forge(zip, changed, [name]), false)
    for (const value of [false, 2, "Trying one fresh phone"]) assert.equal(forge(zip, value, both), false)

    const file = join(phoneDir(result.id), "receipt.json")
    const local = JSON.parse(readFileSync(file, "utf8"))
    local.android.bootRetry = changed
    writeFileSync(file, JSON.stringify(local))
    const lost = reopen(result)
    const item = lost.result.items[0]!
    assert.deepEqual([item.verdict, item.proof, item.android!.bootRetry], ["inconclusive", undefined, undefined])
    assert.deepEqual(mentions(lost.result), [0, 0, 0])
    assert(verifyPackage(makeBundle(lost)).intact)
    item.android!.bootRetry = true
    assert.throws(() => checkedResult(lost.result), /does not match its rows and proof/)
  }
})
