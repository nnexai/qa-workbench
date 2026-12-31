import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { runJourney } from "../src/android/driver.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"

const stalled = String.raw`os.write(2, b"\0qa:problem:bootwait\0")`
const retry = "Trying one fresh phone"

async function boot(t: TestContext, exit: string, next?: "repaired" | "cancel") {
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
  assert.equal(reads, 1)
  assert.deepEqual(result.observations.map((o) => [o.status, o.reason]), [["pass", "Fresh phone."]])
})

test("a second timeout stops without installing or reading the endpoint", async (t) => {
  const { result, reads, starts, retries } = await boot(t, stalled)
  assert.deepEqual([starts, retries, reads], [2, 1, 0])
  assert.match(result.error!, /booting/)
  assert.deepEqual(result.observations, [])
})

test("cancelling between boot attempts prevents the second phone", async (t) => {
  const { result, starts, retries, reads } = await boot(t, stalled, "cancel")
  assert.deepEqual([starts, retries, reads], [1, 1, 0])
  assert.match(result.error!, /cancelled/)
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
    assert.deepEqual(result.observations, [])
  })
}
