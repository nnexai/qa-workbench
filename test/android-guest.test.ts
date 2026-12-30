import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { test } from "node:test"
import { guestPipe, type GuestReader } from "../src/android/device/guest.ts"
import { runJourney } from "../src/android/driver.ts"
import { root } from "../src/local.ts"

function fixture(read: GuestReader) {
  const writes: string[] = []
  const errors: string[] = []
  const pipe = guestPipe(
    read,
    (line) => writes.push(line),
    (reason) => errors.push(reason),
  )
  return { writes, errors, ...pipe }
}

test("An Android guest must request and receive a complete JSON reply before the proof can pass", async () => {
  const content = Buffer.from('{"name":"synthetic"}')
  const noRequest = fixture(async () => content)
  assert.match(noRequest.finish()!, /did not read/)
  const incomplete = fixture(async () => content)
  incomplete.event("get")
  await setImmediate()
  assert.match(incomplete.finish()!, /not delivered/)
  assert.equal(incomplete.proof.delivered, 0)
  const p = fixture(async () => content)
  for (let i = 0; i < 2; i++) {
    p.event("get")
    await setImmediate()
    assert.equal(p.writes[i], content.toString("base64") + "\n")
    assert.equal(p.proof.delivered, i)
    p.event("sent")
  }
  assert.equal(p.finish(), undefined)
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.proof, { requests: 2, delivered: 2, bytes: 2 * content.length })
})

test("Reject guest protocol violations and cap reads before invoking the host", async () => {
  let calls = 0
  const read = async () => {
    calls++
    return Buffer.from("true")
  }
  for (const kind of ["sent", "failed", "http://not-a-route.invalid", { get: "/path" }]) {
    const p = fixture(read)
    p.event(kind)
    assert.equal(p.errors.length, 1)
  }
  assert.equal(calls, 0)
  const duplicate = fixture(read)
  duplicate.event("get")
  duplicate.event("get")
  await setImmediate()
  assert.equal(calls, 1)
  assert.deepEqual(duplicate.writes, [])
  assert.equal(duplicate.errors.length, 1)
  const capped = fixture(read)
  for (let i = 0; i < 8; i++) {
    capped.event("get")
    await setImmediate()
    capped.event("sent")
  }
  capped.event("get")
  assert.equal(calls, 9)
  assert.match(capped.errors[0]!, /eight/)
})

test("Failures and invalid or oversized host data never reach the Android client or logs", async () => {
  for (const body of [
    Buffer.alloc(0),
    Buffer.from([34, 255, 34]),
    Buffer.alloc(256 * 1024 + 1, 49),
    Buffer.from("not JSON"),
    undefined,
  ]) {
    const p = fixture(async () => {
      if (!body) throw new Error("sensitive source detail")
      return body
    })
    p.event("get")
    await setImmediate()
    assert.equal(p.errors.length, 1)
    assert.doesNotMatch(p.errors[0]!, /sensitive/)
    assert.equal(p.proof.delivered, 0)
    assert.deepEqual(p.writes, [])
  }
})

test("Closing a live guest aborts its read and prevents a late write", async () => {
  let signal: AbortSignal | undefined
  let resolve!: (body: Buffer) => void
  const p = fixture(async (s) => {
    signal = s
    return new Promise<Buffer>((done) => {
      resolve = done
    })
  })
  p.event("get")
  p.close()
  assert.ok(signal?.aborted)
  resolve(Buffer.from("true"))
  await setImmediate()
  assert.deepEqual(p.writes, [])
  assert.equal(p.proof.delivered, 0)
})

test(
  "Guest JSON accepts phone loopback on both backends and the legacy alias only inside a Linux namespace",
  { skip: process.platform !== "linux" && process.platform !== "darwin" },
  () => {
    const script = String.raw`
import runpy
module = runpy.run_path("src/android/device/guest.py")
ok=module["permitted"]
valid=b"GET /qa-data HTTP/1.1\r\nHost: 10.0.2.2:18765\r\nAccept: application/json"
portable=valid.replace(b"10.0.2.2",b"127.0.0.1")
assert ok(valid, legacy=True)
assert not ok(valid, legacy=False)
assert ok(portable, legacy=False)
assert ok(portable, legacy=True)
for bad in [valid.replace(b"GET",b"POST"), valid.replace(b"/qa-data",b"/other"),
            valid.replace(b"/qa-data",b"/qa-data?value=1"),
            valid.replace(b"10.0.2.2",b"localhost"),
            valid+b"\r\nContent-Length: 1", valid+b"\r\nHost: 10.0.2.2:18765",
            valid+b"\r\nTransfer-Encoding: chunked", valid+b"\r\nExpect: 100-continue",
            valid+b"\r\nUpgrade: websocket"]:
    assert not ok(bad, legacy=True)
    assert not ok(bad.replace(b"10.0.2.2",b"127.0.0.1"), legacy=False)
# Exercise the guard without creating a socket.
sock=module["socket"]
sock.if_nameindex=lambda: [(1,"lo"),(2,"eth0")]
sock.socket=lambda *a,**kw: (_ for _ in ()).throw(AssertionError("unexpected listener"))
try:
    with module["serve"](lambda **kw:None): pass
except RuntimeError: pass
else: raise AssertionError("network interface accepted")
`
    const p = spawnSync("python3", ["-ISB", "-c", script], { cwd: root, encoding: "utf8", timeout: 5000 })
    assert.equal(p.status, 0, p.stderr)
  },
)

const apk = process.env.QA_TEST_ANDROID_GUEST_APK
if (apk)
  test("A debug Android client displays two different host JSON replies", { timeout: 660_000 }, async (t) => {
    const output = mkdtempSync(join(temp, "guest-phone-"))
    const labels = [randomUUID(), randomUUID()]
    let calls = 0
    const replies = labels.map((message) => Buffer.from(JSON.stringify({ message })))
    const result = await runJourney({
      apk,
      output,
      signal: t.signal,
      journey: {
        title: "Guest reads",
        package: "org.qa.bridge",
        steps: [
          { action: "visible", label: labels[0] },
          { action: "tap", id: "refresh" },
          { action: "visible", label: labels[1] },
        ],
      },
      readGuestJson: async () => replies[calls++]!,
    })
    assert.equal(result.error, undefined)
    assert.deepEqual(
      result.observations.map((o) => o.status),
      ["pass", "pass", "pass"],
    )
    assert.deepEqual(result.guest, {
      requests: 2,
      delivered: 2,
      bytes: replies[0]!.length + replies[1]!.length,
    })
  })
