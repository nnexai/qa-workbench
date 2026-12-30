import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { androidCommand } from "../src/android/cli.ts"
import { exploration, stagedExplorer } from "../src/android/explore-agent.ts"
import { discoveryAccess } from "../src/android/explore-staging.ts"
import { androidList, configured } from "../src/android/registry.ts"
import { bindStaging } from "../src/android/staging.ts"
import { cleanupPlan, pendingCleanups, retryCleanup } from "../src/android/staging-cleanup.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { prepareJob } from "../src/verify/jobs.ts"
import { verify } from "../src/verify/run.ts"
import { apk, simulatedPhone } from "./phone-suite-fixture.ts"

const policy = {
  format: "qa.android.staging/v1",
  routes: [{ method: "POST", path: "/reserve" }],
  verify: { path: "/state", pointer: "/reserved", equals: true },
  cleanup: { path: "/release", verify: { path: "/state", pointer: "/reserved", equals: false } },
}
const configure = (url: string) => saveConfig(configSchema.parse({ environments: {
  desk: { url, agentCommitPaths: ["/reserve", "/release"] },
} }))

test("staged discovery allows no implicit consent, model, duplicate labels or mixed modes", () => {
  const valid = { "may-tap": "Browse spaces,Reserve", plan: true }
  assert.equal(discoveryAccess({}), undefined)
  assert.deepEqual(discoveryAccess(valid)?.mayTap, ["Browse spaces", "Reserve"])
  for (const extra of [
    { model: "remote" }, { "may-tap": "Order,Order" }, { "may-tap": "Allow,,Order" }, { "may-tap": "Unstable  spacing" },
    { "may-tap": Array.from({ length: 13 }, (_, i) => "Action " + i).join(",") },
    { plan: false }, { apk: "test.apk" }, { environment: "desk" }, { staging: "policy.json" },
    { expect: "abc" }, { "allow-commit": true },
  ]) assert.throws(() => discoveryAccess({ ...valid, ...extra }))
})

test("only an unused label on a reviewed page can become a staging action", async () => {
  init()
  configure("https://desk.example")
  const pin = bindStaging({ environment: "desk", staging: policy })
  const tap = { action: "tap", label: "Browse" }
  const webTap = { action: "webTap", origin: 0, path: "/reserve", id: "reserve", label: "Reserve" }
  const agent = stagedExplorer(3, "Desk", ["Browse", "Reserve"], pin)
  const offer = (...choices: unknown[]) => agent.receive({ choices }, (s) => assert.equal(s, "0\n"), assert.fail)
  for (const bad of [
    { action: "back" }, { action: "tap", id: "browse" }, { ...tap, label: "Browse all" },
    { ...webTap, label: "Other" }, { ...webTap, origin: 1 }, { ...webTap, path: "/other" },
    { ...webTap, id: "a b" }, { ...webTap, path: "/reserve?secret" },
  ]) assert.throws(() => offer(bad))
  assert.throws(() => offer(webTap, { ...tap, label: "Reserve" }))
  const offline = exploration(2, async () => 0)
  assert.throws(() => offline.receive({ choices: [webTap] }, assert.fail, assert.fail))
  for (const choice of [tap, webTap]) {
    offer(choice)
    await new Promise((resolve) => setImmediate(resolve))
    agent.receive({ acted: 0 }, assert.fail, assert.fail)
    assert.throws(() => offer(choice))
  }
  agent.receive({ found: true }, assert.fail, assert.fail)
  assert.deepEqual(agent.path, [tap, webTap])
})

test("each way a web tap can stop has its own public reason, and only one admits a sent tap", () => {
  const pin = bindStaging({ environment: "desk", staging: policy })
  const reason = (stopped: string) => {
    const agent = stagedExplorer(3, "Desk", ["Reserve"], pin)
    agent.receive({ stopped }, assert.fail, assert.fail)
    assert.equal(agent.path, undefined)
    return agent.error!
  }
  const unsent = ["webview", "elsewhere", "loading", "duplicate", "changed", "covered", "moved", "left", "lost", "unread"].map(reason)
  for (const text of unsent) assert.match(text, /No tap was sent\.$/)
  assert.match(reason("unproven"), /may have been sent/)
  assert.equal(new Set([...unsent, reason("unproven"), reason("stale"), reason("unstable")]).size, unsent.length + 3)
  assert.throws(() => reason("private detail"))
})

test("an approved discovery makes one reservation, verifies cleanup and saves only an unverified route", { timeout: 90_000 }, async (t) => {
  const prev = process.exitCode
  t.after(() => { process.exitCode = prev })
  simulatedPhone("POST /reserve", t)
  const script = join(temp, "sdk/emulator/phone.py")
  writeFileSync(script, readFileSync(script, "utf8").replace("for index, step in enumerate", String.raw`
if plan.get("explore"):
    assert plan["explore"]["pages"] == [dict(origin=0, path="/reserve")]
    assert "staging" in plan and not plan["guest"]
    assert plan["explore"]["mayTap"] == ["Reserve", "Browse"]
    out(choices=[dict(action="tap",label="Browse")])
    assert input()=="0"
    out(acted=0)
    out(choices=[dict(action="webTap",origin=0,path="/reserve",id="reserve-button",label="Reserve")])
    assert input()=="0"
    read()
    out(acted=0)
    out(found=True)
    out(done=True)
    raise SystemExit(0)
for index, step in enumerate`))
  const calls: string[] = []
  let release = true, reserved = false, mismatch = false
  const site = createServer((req, res) => {
    calls.push(req.method + " " + req.url)
    if (req.url === "/reserve") reserved = true
    if (req.url === "/release" && release) reserved = false
    if (req.url === "/release" && !release && mismatch) res.statusCode = 503
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ reserved: reserved && !mismatch }))
  }).listen(0, "127.0.0.1")
  await once(site, "listening")
  t.after(() => { site.closeAllConnections(); site.close() })
  const addr = site.address()
  assert.ok(addr && typeof addr !== "string")
  configure("http://127.0.0.1:" + addr.port)
  const file = join(temp, "policy.json")
  writeFileSync(file, JSON.stringify(policy))
  const fresh = ["--apk", apk("1"), "--environment", "desk", "--staging", file]
  const discover = (source: string[], ...args: string[]) => androidCommand(
    ["explore", "--agent", ...source, "--visible", "Desk reserved", "--may-tap", "Reserve,Browse", ...args]) as Promise<any>
  const save = ["--save-as", "saved"]
  const { stamp } = await discover(fresh, ...save, "--plan")
  assert.equal(stamp.length, 64)
  await assert.rejects(discover(fresh, ...save, "--expect", stamp), /allow-commit/)
  const approval = ["--expect", stamp, "--allow-commit"]
  await assert.rejects(discover(fresh, ...approval), /changed/)
  await assert.rejects(discover(fresh, ...save, ...approval, "--hint", "change"), /changed/)
  await assert.rejects(discover(fresh, ...save, ...approval, "--max-steps", "4"), /changed/)
  await assert.rejects(discover(fresh, ...save, ...approval, "--model", "external"), /local/)
  assert.deepEqual(calls, [])
  const route = await discover(fresh, ...save, ...approval)
  assert.equal(route.status, "saved")
  assert.equal(route.verdict, undefined)
  assert.equal(route.staging.verification, "matched")
  assert.equal(route.staging.cleanup, "verified")
  assert.deepEqual(configured("saved").journey.steps, [
    { action: "tap", label: "Browse", timeoutMs: 30_000 },
    { action: "webTap", origin: 0, path: "/reserve", id: "reserve-button", label: "Reserve", timeoutMs: 30_000 },
    { action: "visible", label: "Desk reserved", timeoutMs: 30_000 },
  ])
  const input = { format: "qa.verify/v1", android: "saved" }
  const replay = await prepareJob({ input })
  assert.notEqual(replay.stamp, stamp)
  await assert.rejects(verify(input, { expect: stamp, allowCommit: true }), /changed/)
  await assert.rejects(verify(input, { expect: replay.stamp }), /allow-commit/)
  assert.deepEqual(calls, ["POST /reserve", "GET /state", "POST /release", "GET /state"])
  assert.equal(reserved, false)
  const same = ["saved"]
  const next = ["--save-as", "later"]
  const repeat = await discover(same, ...next, "--plan")
  const run = () => discover(same, ...next, "--expect", repeat.stamp, "--allow-commit")
  mismatch = true
  const wrong = await run()
  assert.equal(wrong.saved, false)
  assert.equal(wrong.staging.verification, "mismatch")
  assert.equal(wrong.staging.cleanup, "verified")
  mismatch = release = false
  const dirty = await run()
  assert.equal(dirty.status, "inconclusive")
  assert.equal(dirty.saved, false)
  assert.equal(dirty.staging.cleanup, "unconfirmed")
  assert.equal(reserved, true)
  const { run: id } = pendingCleanups().outstanding[0]!
  assert.match(dirty.reason, /reached the goal.+unconfirmed/)
  assert.ok(dirty.reason.includes("qa android cleanup " + id + " --plan"))
  assert.equal(androidList().journeys.length, 1)
  release = true
  await retryCleanup(id, cleanupPlan(id).stamp)
  assert.equal(reserved, false)
  // Preserve the cause of the stop beside the command to recover this run.
  release = false
  mismatch = true
  const both = await run()
  assert.equal(both.saved, false)
  assert.equal(both.staging.verification, "mismatch")
  assert.equal(both.staging.cleanup, "unconfirmed")
  assert.match(both.reason, /expected backend result was not confirmed/i)
  assert.ok(both.reason.includes("qa android cleanup " + both.staging.run + " --plan"))
  release = true
  mismatch = false
  await retryCleanup(both.staging.run, cleanupPlan(both.staging.run).stamp)
  assert.equal(reserved, false)
  assert.deepEqual(pendingCleanups().outstanding, [])
})
