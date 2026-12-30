import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { androidCommand } from "../src/android/cli.ts"
import { androidList, configured, describe } from "../src/android/registry.ts"
import { pendingCleanups } from "../src/android/staging-cleanup.ts"
import { init, root, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { prepareJob } from "../src/verify/jobs.ts"
import { addJourney, apk, simulatedPhone } from "./phone-suite-fixture.ts"

// The app's first request changes staging. Hold the phone open while the
// controlling terminal goes away, then require release before process exit.
for (const mode of ["ui", "explore", "verify"] as const) {
  test("a terminal hangup drains Android staging cleanup · " + mode, { timeout: 45_000 }, async (t) => {
    init()
    const preload = simulatedPhone("POST /reserve", t)
    const script = join(temp, "sdk/emulator/phone.py")
    writeFileSync(script, readFileSync(script, "utf8").replace("for index, step in enumerate", String.raw`
if plan.get("explore"):
    out(choices=[dict(action="tap",label="Browse")])
    assert input()=="0"
    out(acted=0)
    read()
    time.sleep(60)
for index, step in enumerate`))
    let booked = false
    const calls: string[] = []
    const site = createServer((req, res) => {
      calls.push(req.method + " " + req.url)
      if (req.url === "/reserve") booked = true
      if (req.url === "/release") booked = false
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify({ booked }))
    }).listen(0, "127.0.0.1")
    await once(site, "listening")
    t.after(() => { site.closeAllConnections(); site.close() })
    const addr = site.address()
    assert.ok(addr && typeof addr !== "string")
    saveConfig(configSchema.parse({ environments: {
      desk: { url: "http://127.0.0.1:" + addr.port, agentCommitPaths: ["/reserve", "/release"] },
    } }))
    const app = "hold-" + mode
    await addJourney(app, apk("1"), ["Hold"], {
      environment: "desk", staging: {
        format: "qa.android.staging/v1", routes: [{ method: "POST", path: "/reserve" }],
        cleanup: { path: "/release", verify: { path: "/state", pointer: "/booked", equals: false } },
      },
    })
    const route = ["explore", app, "--agent", "--visible", "Done", "--may-tap", "Browse", "--save-as", "candidate"]
    const args = ["ui", "--port", "0"]
    if (mode === "explore") {
      const plan = await androidCommand([...route, "--plan"]) as { stamp: string }
      args.splice(0, args.length, "android", ...route, "--expect", plan.stamp, "--allow-commit")
    }
    if (mode === "verify") {
      const plan = await prepareJob({ input: { format: "qa.verify/v1", android: app } })
      args.splice(0, args.length, "verify", "--android", app, "--expect", plan.stamp, "--allow-commit")
    }
    const proc = spawn(process.execPath, [...preload, join(root, "src/cli.ts"), ...args, "--json"], { signal: t.signal })
    t.after(() => { if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGTERM") })
    const ended = once(proc, "close")
    let stderr = ""
    proc.stderr.on("data", (chunk) => { stderr += chunk })
    let request: Promise<unknown> | undefined
    if (mode === "ui") {
      const [first] = await Promise.race([once(proc.stdout, "data"), ended])
      assert.ok(Buffer.isBuffer(first), stderr)
      const { url } = JSON.parse(first.toString())
      const key = /name="qa-key" content="([^"]+)"/.exec(await (await fetch(url)).text())![1]!
      const post = (path: string, value: unknown) => fetch(url + "/api/android/discovery/" + path, {
        method: "POST", body: JSON.stringify(value), headers: { Origin: url, "X-QA-Key": key, "Content-Type": "application/json" },
      })
      const { name, identity, sha256 } = describe(configured(app))
      const input = { source: { name, identity, sha256 }, name: "candidate", label: "Done", mayTap: ["Browse"] }
      const { stamp } = await (await post("plan", input)).json() as { stamp: string }
      request = post("start", { input, expect: stamp, allowCommit: true }).catch(() => undefined)
    }
    proc.stdout.resume()
    const until = Date.now() + 15_000
    while (!booked && proc.exitCode === null && Date.now() < until) await delay(25)
    assert.ok(booked, stderr)
    assert.ok(proc.kill("SIGHUP"))
    const [exit, signal] = await ended
    await request
    assert.equal(signal, null, stderr)
    assert.equal(exit, mode === "ui" ? 0 : 130, stderr)
    assert.deepEqual(calls, ["POST /reserve", "POST /release", "GET /state"])
    assert.equal(booked, false)
    assert.deepEqual(pendingCleanups().outstanding, [])
    assert.ok(!androidList().journeys.some((j) => j.name === "candidate"))
  })
}
