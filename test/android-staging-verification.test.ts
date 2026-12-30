import { temp } from "./support.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { phoneDir } from "../src/android/evidence.ts"
import { registerAndroid } from "../src/android/registry.ts"
import { cleanupPlan, pendingCleanups, retryCleanup } from "../src/android/staging-cleanup.ts"
import { saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { brief } from "../src/verify/brief.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { verify } from "../src/verify/run.ts"

test("the reviewed APK still owes cleanup after evidence loss, and a repeat needs a new grant", { timeout: 60000 }, async (t) => {
  simulatedPhone()
  const file = join(temp, "sdk/emulator/phone.py")
  const script = readFileSync(file, "utf8")
  writeFileSync(file, script.replace("for index, step in enumerate", String.raw`
import socket
with socket.socket(socket.AF_UNIX) as gateway:
    gateway.connect("/bench/stage/0")
    gateway.sendall(b"POST /reserve HTTP/1.1\r\nHost: 127.0.0.1:18766\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    assert b"200 OK" in gateway.recv(1024)
for index, step in enumerate`))
  let release = false, reserved = false
  const calls: string[] = []
  const backend = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.url === "/reserve") reserved = true
    if (req.url === "/release" && release) reserved = false
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ reserved }))
  }).listen(0, "127.0.0.1")
  await once(backend, "listening")
  t.after(() => { backend.closeAllConnections(); backend.close() })
  const addr = backend.address()
  assert.ok(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  saveConfig(configSchema.parse({ environments: {
    desk: { url, agentCommitPaths: ["/reserve", "/release"], screenshots: true },
  } }))
  const state = { path: "/state", pointer: "/reserved" }
  await registerAndroid("booking", apk("1"), {
    title: "Reserve desk", package: "org.qa.notes", steps: [{ action: "visible", label: "Reserved" }],
  }, false, { environment: "desk", staging: {
    format: "qa.android.staging/v1", screenshots: true,
    routes: [{ method: "POST", path: "/reserve" }],
    verify: { ...state, equals: true }, cleanup: { path: "/release", verify: { ...state, equals: false } },
  } })
  const input = { format: "qa.verify/v1", android: "booking" }
  const { stamp } = await prepareJob({ input })
  await assert.rejects(verify(input, { allowCommit: true }), /expect/)
  await assert.rejects(verify(input, { expect: stamp }), /allow-commit/)
  await assert.rejects(verify(input, { expect: "0".repeat(64), allowCommit: true }), /changed/)
  assert.deepEqual(calls, [])
  const { result } = await verify(input, {
    expect: stamp, allowCommit: true,
    progress: (p) => {
      if (p.targets[0]?.phase === "measured") rmSync(join(phoneDir(p.id), "01.png"), { force: true })
    },
  })
  assert.equal(result.verdict, "inconclusive")
  const pending = pendingCleanups().outstanding
  assert.equal(pending.length, 1)
  const { run } = pending[0]!
  assert.equal(reserved, true)
  assert.equal(result.items[0]?.proof, undefined)
  assert.ok(brief(result).includes("qa android cleanup " + run + " --plan"), brief(result))
  assert.match(brief(result), /After the cleanup is confirmed/)
  assert.ok(!JSON.stringify(result).includes(temp))
  assert.deepEqual(calls, ["POST /reserve", "GET /state", "POST /release", "GET /state"])
  release = true
  const done = await retryCleanup(run, cleanupPlan(run).stamp)
  assert.equal(done.cleanup, "verified")
  assert.equal(reserved, false)
  assert.deepEqual(pendingCleanups().outstanding, [])

  const next = await execute({ input, expect: stamp, allowCommit: true })
  assert.equal(next.result.verdict, "pass")
  const repeat = { repeat: next.result.id }
  const review = await prepareJob(repeat)
  const before = calls.length
  await assert.rejects(execute({ ...repeat, expect: review.stamp }), /allow-commit/)
  assert.equal(calls.length, before)
  assert.equal((await open(next.result.id, true)).verified?.result.verdict, "pass")
})
