import "./support.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { start } from "../examples/android/hybrid/server.ts"
import { registerAndroid } from "../src/android/registry.ts"
import { pendingCleanups } from "../src/android/staging-cleanup.ts"
import { completeTraffic } from "../src/android/staging-spec.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"

// Use only a trusted build of examples/android/hybrid. The ordinary suite
// exercises the gateway and the pages without installing an APK.
const apk = process.env.QA_TEST_HYBRID_APK
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL("../examples/android/hybrid/" + name + ".json", import.meta.url), "utf8"))

if (apk) for (const scenario of ["pass", "fail", "declined"] as const) {
  test("Quiet Hours on a real emulator checks state and cleans up · " + scenario, { timeout: 660_000 }, async (t) => {
    init()
    const deskTaken = scenario === "declined"
    const outcome = scenario === "fail" ? "fail" : "pass"
    const sandbox = await start(0, { deskTaken })
    t.after(() => sandbox.close())
    saveConfig(configSchema.parse({ environments: {
      demo: { url: sandbox.origin, screenshots: true, agentCommitPaths: ["/authorize", "/token", "/reserve", "/release"] },
    } }))
    const journey = fixture("journey")
    // Break only the final assertion, after a real reservation has been made.
    if (outcome === "fail") journey.steps.at(-1).label = "Nothing was reserved"
    const staging = fixture("policy")
    if (deskTaken) {
      journey.steps.splice(-2, 2, { action: "webVisible", id: "status", path: "/catalog", label: "Someone else reserved this desk." })
      staging.routes = staging.routes.filter((r: { path: string }) => r.path !== "/reservation")
      staging.routes.at(-1).expectStatus = 409
      staging.verify.equals = 0
    }
    const android = "quiet-" + scenario
    await registerAndroid(android, apk, journey, false, { environment: "demo", staging })
    const input = { format: "qa.verify/v1", android }
    const { stamp } = await prepareJob({ input })
    const { result } = await execute({ input, expect: stamp, allowCommit: true }, { signal: t.signal })
    const item = result.items[0]!
    const stage = item.android?.staging
    assert.ok(stage, item.issues.join(", "))
    assert.equal(result.verdict, outcome, item.issues.join(", "))
    assert.equal(item.rows.length, deskTaken ? 10 : 11)
    assert.ok(item.rows.slice(0, -1).every((row) => row.status === "pass"))
    assert.equal(item.rows.at(-1)?.status, outcome)
    assert.ok(item.rows.every((row) => row.screen))
    assert.ok(completeTraffic(stage))
    assert.equal(stage.traffic.reduce((count, row) => count + row.delivered, 0), deskTaken ? 8 : 9)
    assert.equal(stage.verification, outcome === "pass" ? "matched" : "not run")
    assert.equal(stage.cleanup, "verified")
    const response = await fetch(sandbox.origin + "/state", { headers: { "X-QA-Run-Id": stage.run }, signal: t.signal })
    assert.deepEqual(await response.json(), { reservations: 0, clean: true })
    assert.deepEqual(pendingCleanups().outstanding, [])
    const { verified } = await open(result.id, true)
    assert.ok(verified)
    const audit = verifyPackage(makeBundle(verified, "evidence"))
    assert.ok(audit.intact, audit.reasons.join(", "))
    assert.equal(audit.verdict, outcome)
  })
}
