import "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { storeTest } from "../src/collections.ts"
import { init, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan, frozen } from "../src/plan.ts"
import { serve } from "../src/server.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open, prepareJob } from "../src/verify/jobs.ts"
import { checkedResult } from "../src/verify/result.ts"
import { accessible, fits } from "./web-checks.ts"

const release = { source: "build", path: "/version", expected: "rc-2" }
async function deploy(t: TestContext, environment: string) {
  init()
  const calls: string[] = []
  const builds: string[] = []
  const state = { healthy: true }
  const server = createServer((req, res) => {
    calls.push(req.url!)
    res.setHeader("Content-Type","application/json")
    res.end(JSON.stringify(req.url === "/build" ? { version: builds.shift() ?? "rc-2", extra: "PrivateCanary" } : state))
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.closeAllConnections(); server.close() })
  const addr = server.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port + "/health"
  saveConfig(configSchema.parse({ environments: {
    [environment]: { url, sources: { build: { kind: "http", path: "/build", title: "Build id", format: "json" } } },
  } }))
  const p = await plan({
    target: environment, goal: "Check service health", usePi: false, environmentData: false,
    probes: [{ id: "health", title: "Healthy", read: { source: "entry", path: "/healthy", op: "equals", value: true } }],
  })
  storeTest([environment + "-health", frozen(p), p.revision])
  return { calls, builds, state, input: { format: "qa.verify/v1", environment, release } }
}

test("a required release is checked on both sides of the actual API request, including repeats", async (t) => {
  const { calls, builds, state, input } = await deploy(t, "rollout")
  const preview = await prepareJob({input})
  assert.deepEqual(calls, [])
  const { stamp } = preview
  const another = { ...input, release: { ...release, expected: "rc-3" } }
  await assert.rejects(execute({input: another, expect: stamp}), /changed/)
  assert.deepEqual(calls, [])
  const stable = await execute({ input, expect: stamp })
  assert.equal(stable.result.verdict, "pass", JSON.stringify(stable.result))
  assert.deepEqual(calls.splice(0), ["/build", "/health", "/build"])
  assert.equal(stable.result.items[0]?.release?.after?.status, "match")
  assert.equal(stable.result.items[0]?.rows[0]?.site?.requests.length, 1)
  assert.equal(stable.result.items[0]?.rows[0]?.site?.requests[0]?.status, 200)
  const archive = makeBundle(stable, "evidence")
  assert(verifyPackage(archive).intact)
  assert(!archive.toString().includes("PrivateCanary"))
  const broken = structuredClone(stable.result)
  delete broken.items[0]!.release!.after
  assert.throws(() => checkedResult(broken))
  builds.push("rc-2", "PrivateCanary")
  const changed = await execute({ repeat: stable.result.id })
  assert.equal(changed.result.verdict, "inconclusive")
  assert.equal(changed.result.items[0]?.release?.after?.status, "mismatch")
  assert.equal(changed.result.items[0]?.rows[0]?.status, "pass")
  assert(!JSON.stringify(changed.result).includes("PrivateCanary"))
  assert(verifyPackage(makeBundle(changed)).intact)
  assert.deepEqual(calls.splice(0), ["/build", "/health", "/build"])
  builds.push("rc-1")
  const wrong = await execute({ input })
  assert.equal(wrong.result.verdict, "inconclusive")
  assert.equal(wrong.result.items[0]?.release?.before.status, "mismatch")
  assert(!wrong.result.items[0]?.rows[0]?.run)
  assert(verifyPackage(makeBundle(wrong)).intact)
  assert.deepEqual(calls.splice(0), ["/build"])
  const rerun = { repeat: wrong.result.id, release: "rc-3" }
  const updated = await prepareJob(rerun)
  builds.push("rc-3","rc-3")
  const verified = await execute({ ...rerun, expect: updated.stamp })
  assert.equal(verified.result.verdict, "pass")
  assert.equal(verified.result.previous?.targets[0]?.release,"rc-2")
  assert.equal(verified.result.items[0]?.release?.plan.expected,"rc-3")
  assert.deepEqual(calls.splice(0), ["/build", "/health", "/build"])
  state.healthy = false
  builds.push("rc-2","rc-4")
  const failed = await execute({ input })
  assert.equal(failed.result.verdict, "fail")
  assert(failed.result.items[0]?.rows[0]?.site?.attention[0]?.includes("Healthy"))
  assert.deepEqual(calls.splice(0), ["/build","/health","/build"])
  assert.equal((await open(stable.result.id)).verified?.result.verdict, "pass")
  assert.deepEqual(calls, [])
})

test("only readiness is retried and stopping a wait never opens the test endpoint", async (t) => {
  const { calls, builds, input } = await deploy(t, "waiting")
  const job = { input: { ...input, waitSeconds: 30 } }
  builds.push("rc-1","rc-2")
  const allowed = await execute(job)
  assert.equal(allowed.result.items[0]?.release?.attempts, 2)
  assert.equal(allowed.result.verdict, "pass")
  assert.deepEqual(calls.splice(0), ["/build", "/build", "/health", "/build"])
  builds.push("rc-1")
  const controller = new AbortController()
  const timer = setInterval(() => { if (calls.length) controller.abort() }, 20)
  t.after(() => clearInterval(timer))
  const stopped = await execute(job, {signal: controller.signal})
  assert.equal(stopped.result.verdict, "cancelled")
  assert.deepEqual(calls, ["/build"])
})

test("a phone-sized operator can pin the deployed release from Runs before starting real work", async (t) => {
  const { calls } = await deploy(t, "pinned")
  const ui = await serve(0)
  t.after(() => ui.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } })
  page.setDefaultTimeout(10500)
  await page.goto(ui.url + "/#runs/deployment/pinned")
  const go = page.getByRole("button", {name: "Run checks"})
  await page.getByText("1 of 1 ready").waitFor()
  await page.getByLabel("Check the release ID").check()
  assert(await go.isDisabled())
  await page.getByLabel("Release endpoint").selectOption("build")
  await page.getByLabel("Expected release ID").fill("rc-2")
  await page.getByText("1 of 1 ready").waitFor()
  await page.evaluate(axe.source)
  await accessible(page)
  await fits(page)
  assert.deepEqual(calls, [])
  await go.click()
  await page.waitForURL(/#runs\/report\//)
  await page.getByText(/After · The deployment reported the expected release/).waitFor()
  await page.getByText(/entry · HTTP 200/).waitFor()
  await accessible(page)
  await fits(page)
  assert.deepEqual(calls, ["/build","/health","/build"])
  const report = new URL(page.url()).hash
  await page.goto(ui.url + "/#runs/site/pinned")
  const results = page.getByRole("region", { name: "Results" })
  await results.locator('.result-link[href="' + report + '"]').getByText(/^Release rc-2 · /).waitFor()
  await results.getByLabel("Search results").fill("rc-2")
  assert.equal(await results.locator(".result-link").count(), 1)
  await fits(page)
  assert.equal(calls.length, 3)
})
