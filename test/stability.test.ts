import { temp } from "./support.ts"
import { cli, deploy } from "./stability-fixture.ts"
import assert from "node:assert/strict"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { storeTest } from "../src/collections.ts"
import { runPath, saveConfig } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { measureSeries, savedSeries } from "../src/stability/series.ts"
import { planSeries } from "../src/stability/scope.ts"
import { summarize } from "../src/stability/summary.ts"
import { brief, page } from "../src/stability/view.ts"
import { execute } from "../src/verify/jobs.ts"
import { forget, latestRecords, requestStop } from "../src/verify/records.ts"

const up = { body: { ready: true, extra: "PrivateCanary" } }
const down = { status: 503, body: { ready: false } }
const stale = { body: { ready: false } }
const measured = () => latestRecords().filter((r) => r.recorded).length

test("the CLI previews without contact, then runs exactly the reviewed number of ordinary reports", async (t) => {
  const { calls, api } = await deploy(t, "steady", { "/health": [up] })
  await api("steady-health")
  const base = ["--environment", "steady", "--tests", "steady-health"]
  const preview = await cli([...base, "--runs", "2", "--plan"])
  assert.equal(preview.code, 0, preview.stderr)
  const plan = preview.json()
  assert.equal(plan.executions, 2)
  assert.deepEqual(plan.tests.map((t: { name: string }) => t.name), ["steady-health"])
  const refused = await Promise.all([
    cli([...base, "--runs", "2"]),
    cli([...base, "--runs", "3", "--expect", plan.stamp]),
    cli([...base, "--runs", "1", "--plan"]),
    cli([...base, "--runs", "6", "--plan"]),
    cli([...base, "--runs", "2", "--expect", plan.stamp, "--out", join(temp, "a.txt")]),
    cli([...base, "--runs", "2", "--expect", plan.stamp, "--out", temp + "/none/a.md"]),
    cli([...base, "--runs", "2", "--runs", "3", "--plan"]),
    cli(["--environment", "steady", "--tests", "unknown", "--plan"]),
  ])
  assert.deepEqual(refused.map((r) => r.code), refused.map(() => 2))
  assert.match(refused[0]!.stderr, /Preview with --plan/)
  assert.match(refused[1]!.stderr, /selection changed/)
  assert.deepEqual(calls, [])
  assert.equal(measured(), 0)

  const out = join(temp, "steady.html")
  const done = await cli([...base, "--runs", "2", "--expect", plan.stamp, "--out", out])
  assert.equal(done.code, 0, done.stderr + done.stdout)
  const s = done.json()
  assert.equal(s.finding, "stable")
  assert.equal(s.ready, true)
  assert.equal(s.headline, "The test passed in all 2 runs.")
  assert.match(s.limits[0], /64% of the time/)
  assert.deepEqual(calls, ["/health", "/health"])
  const ids = s.measurements.map((m: { id: string }) => m.id)
  assert.deepEqual(latestRecords().map((r) => r.id).reverse(), ids)
  for (const id of ids) assert(done.stderr.includes(id))
  assert.equal(new Set(s.tests[0].results.map((r: { run: string }) => r.run)).size, 2)
  assert(existsSync(out))
  assert(!(done.stdout + readFileSync(out, "utf8")).includes("PrivateCanary"))
})

test("an intermittent API stays unstable, keeps every reading and cannot be trimmed to its passes", async (t) => {
  const { calls, api } = await deploy(t, "flaky", { "/health": [up, down, up, up] })
  await api("flaky-health")
  const request = { environment: "flaky" }
  const plan = await planSeries(request, 3)
  const series = await measureSeries(request, 3, plan.stamp)
  assert.equal(calls.length, 3)
  const s = await summarize(series)
  assert.equal(s.finding, "unstable")
  assert.equal(s.verdict, "fail")
  assert.equal(s.ready, false)
  const [result] = s.tests
  assert(result)
  assert.equal(result.agreement, "contradictory")
  assert.deepEqual(result.results.map((r) => r.status), ["pass", "fail", "pass"])
  const status = result.checks.find((c) => c.title === "Service answers")!
  assert.deepEqual(status.readings.map((r) => r.http), [200, 503, 200])
  assert(status.differs)
  assert.match(result.next.join(" "), /HTTP 200 and 503.*--release.*Do not add a retry/)
  const markdown = brief(s)
  for (const m of s.measurements) assert(markdown.includes(m.id!) && page(s).includes(m.id!))

  const ids = s.measurements.map((m) => m.id!)
  const trimmed = await summarize(savedSeries([ids[0]!, ids[2]!]))
  assert.equal(trimmed.finding, "unconfirmed")
  assert.equal(trimmed.verdict, "inconclusive")
  assert.match(trimmed.issues.join(" "), /1 other report .* not included/)

  // A later green series is accurate about itself and still names the failure.
  const later = await summarize(await measureSeries(request, 2, (await planSeries(request, 2)).stamp))
  assert.equal(later.finding, "stable")
  assert.equal(later.outside?.failed, 1)
  assert.equal(later.outside?.total, 3)
  assert.match(later.next.join(" "), /do not explain it/)
  assert.equal(calls.length, 5)
})

test("a steady failure and a changing value lead to different advice", async (t) => {
  const { api } = await deploy(t, "values", { "/health": [stale, stale, up, stale] })
  await api("values-health")
  const request = { environment: "values" }
  const { stamp } = await planSeries(request, 2)
  const failing = await summarize(await measureSeries(request, 2, stamp))
  assert.equal(failing.finding, "failing")
  assert.equal(failing.headline, "The test failed in all 2 runs.")
  assert.equal(failing.tests[0]?.agreement, "same")
  assert.match(failing.tests[0]!.next[0]!, /Service is ready.*rerun will not settle it/)
  const changing = await summarize(await measureSeries(request, 2, stamp))
  assert.equal(changing.finding, "unstable")
  assert.match(changing.tests[0]!.next[0]!, /request succeeded but Service is ready/)
})

test("stopping keeps the finished result, lists unmeasured runs and starts nothing else", async (t) => {
  let release = () => {}
  const hold = new Promise<void>((resolve) => (release = resolve))
  t.after(() => release())
  const { calls, api } = await deploy(t, "halted", { "/health": [down, { ...up, hold }] })
  await api("halted-health")
  const { stamp } = await planSeries({ environment: "halted" }, 4)
  const args = ["--environment", "halted", "--runs", "4", "--expect", stamp]
  const stopped = await cli(args, (line, stop) => {
    if (!/Measurement 2 of 4 · [0-9a-f]{8}-/.test(line)) return
    const timer = setInterval(() => {
      if (calls.length < 2) return
      clearInterval(timer)
      stop()
    }, 20)
  })
  assert.equal(stopped.code, 130, stopped.stderr)
  const s = stopped.json()
  assert.deepEqual(s.measurements.map((m: { state: string }) => m.state), ["finished", "finished", "not-run", "not-run"])
  assert.deepEqual(s.tests[0].results.map((r: { status: string }) => r.status), ["fail", "cancelled", "missing", "missing"])
  assert.equal(s.tests[0].agreement, "incomplete")
  assert.equal(s.finding, "unconfirmed")
  assert.match(s.headline, /failed each time measured/)
  assert.equal(calls.length, 2)
  const ids = s.measurements.flatMap((m: { id?: string }) => m.id ?? [])
  const again = await cli(["--results", ids.join(","), "--runs", "4", "--brief"])
  assert.equal(again.code, 130)
  assert.match(again.stdout, /3 \*\*Not run\*\*/)
  assert.equal(calls.length, 2)
})

test("a killed series can be collected from its printed IDs without hiding the lost measurement", async (t) => {
  let release = () => {}
  const hold = new Promise<void>((resolve) => (release = resolve))
  t.after(() => release())
  const { calls, api } = await deploy(t, "killed", { "/health": [up, { ...up, hold }] })
  await api("killed-health")
  const { stamp } = await planSeries({ environment: "killed" }, 3)
  const killed = await cli(["--environment", "killed", "--expect", stamp], (line, stop) => {
    if (!/Measurement 2 of 3/.test(line)) return
    const timer = setInterval(() => {
      if (calls.length < 2) return
      clearInterval(timer)
      stop("SIGKILL")
    }, 20)
  })
  assert.equal(killed.stdout, "")
  const ids = [...new Set(killed.stderr.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g))]
  assert.equal(ids.length, 2)
  const s = await summarize(savedSeries(ids, 3))
  assert.deepEqual(s.measurements.map((m) => m.state), ["finished", "interrupted", "not-run"])
  assert.equal(s.finding, "unconfirmed")
  assert.equal(s.verdict, "inconclusive")
  assert.equal(s.ready, false)
})

test("stopping one report from Runs ends the series", async (t) => {
  let release = () => {}
  const hold = new Promise<void>((resolve) => (release = resolve))
  t.after(() => release())
  const { calls, api } = await deploy(t, "runs", { "/health": [{ ...up, hold }] })
  await api("runs-health")
  const { stamp } = await planSeries({ environment: "runs" }, 3)
  const s = await summarize(
    await measureSeries({ environment: "runs" }, 3, stamp, { started: (_, id) => void requestStop(id) }),
  )
  assert.equal(s.verdict, "cancelled")
  assert.deepEqual(s.measurements.map((m) => m.state), ["finished", "not-run", "not-run"])
  assert(calls.length <= 1)
})

test("a changed test ends the series and takes earlier passes with it", async (t) => {
  const { calls, api, draft } = await deploy(t, "edited", { "/health": [up] })
  await api("edited-health")
  const request = { environment: "edited" }
  const { stamp } = await planSeries(request, 3)
  // The full environment was selected, so a new test changes its scope.
  const series = await measureSeries(request, 3, stamp, { finished: await draft("edited-other") })
  assert.deepEqual(calls, ["/health"])
  const s = await summarize(series)
  assert.deepEqual(s.measurements.map((m) => m.state), ["finished", "not-run", "not-run"])
  assert.equal(s.finding, "unconfirmed")
  assert.equal(s.verdict, "inconclusive")
  assert.match(s.issues.join(" "), /changed after these measurements/)
  await assert.rejects(measureSeries(request, 3, stamp), /selection changed/)

  const narrow = { environment: "edited", tests: ["edited-health"] }
  const kept = await measureSeries(narrow, 2, (await planSeries(narrow, 2)).stamp)
  assert.equal((await summarize(kept)).finding, "stable")
  await api("edited-health", false)
  const outdated = await summarize(kept)
  assert.equal(outdated.verdict, "inconclusive")
  assert.deepEqual(outdated.tests[0]?.results.map((r) => [r.status, r.recorded]), [
    ["inconclusive", "pass"],
    ["inconclusive", "pass"],
  ])
})

test("a release change ends the series and an earlier failure of the same build stays in dispute", async (t) => {
  const build = (version: string) => ({ body: { version } })
  const replies: Record<string, object[]> = { "/health": [up], "/build": [build("rc-2"), build("rc-2"), build("rc-2"), build("rc-3")] }
  const { calls, api } = await deploy(t, "rollout", replies)
  await api("rollout-health")
  const request = {
    environment: "rollout",
    release: { source: "build", path: "/version", expected: "rc-2" },
  }
  const { stamp } = await planSeries(request, 3)
  const s = await summarize(await measureSeries(request, 3, stamp))
  assert.deepEqual(calls.splice(0), ["/build", "/health", "/build", "/build", "/health", "/build"])
  assert.deepEqual(s.measurements.map((m) => m.state), ["finished", "finished", "not-run"])
  assert.deepEqual(s.tests[0]?.results.map((r) => r.status), ["pass", "inconclusive", "missing"])
  assert.equal(s.finding, "unconfirmed")
  assert.match(s.next.join(" "), /rollout is finished/)

  replies["/build"] = [build("rc-2")]
  replies["/health"] = [down, up]
  await execute({ input: { format: "qa.verify/v1", title: "Nightly", ...request } })
  const steady = await planSeries(request, 2)
  const disputed = await summarize(await measureSeries(request, 2, steady.stamp))
  assert.equal(disputed.verdict, "review")
  assert.equal(disputed.finding, "review")
  assert.match(disputed.headline, /another report of this release failed/)
  assert.equal(disputed.outside?.failed, 1)
  // A new build is a separate scope and does not inherit that failure.
  replies["/build"] = [build("rc-4")]
  const next = { ...request, release: { ...request.release, expected: "rc-4" } }
  const fixed = await summarize(await measureSeries(next, 2, (await planSeries(next, 2)).stamp))
  assert.equal(fixed.finding, "stable")
  assert.equal(fixed.outside, undefined)
})

test("lost evidence, removed reports and mixed scopes cannot support a pass", async (t) => {
  const { calls, api } = await deploy(t, "proofs", { "/health": [up] })
  await api("proofs-a")
  await api("proofs-b")
  const both = { environment: "proofs" }
  const series = await measureSeries(both, 2, (await planSeries(both, 2)).stamp)
  const one = { environment: "proofs", tests: ["proofs-a"] }
  const { result } = await execute({ input: { format: "qa.verify/v1", ...one } })
  const ids = series.attempts.map((a) => a.id!)
  assert.throws(() => savedSeries([ids[0]!, result.id]), /cannot be compared/)
  assert.throws(() => savedSeries(["latest"]), /report IDs/)
  const s = await summarize(savedSeries(ids))
  assert.equal(s.finding, "stable")
  assert.equal(s.outside, undefined)
  const short = await summarize(savedSeries(ids, 3))
  assert.equal(short.verdict, "inconclusive")
  assert.equal(short.finished, 2)
  assert.match(short.measurements[2]!.issues[0]!, /No report was supplied/)

  const total = calls.length
  rmSync(runPath(s.tests[0]!.results[1]!.run!), { recursive: true })
  const lost = await summarize(savedSeries(ids))
  assert.equal(lost.finding, "unconfirmed")
  assert.equal(lost.measurements[1]?.recorded, "pass")
  assert.equal(lost.tests[0]?.results[1]?.recorded, "pass")
  forget(ids[1]!)
  const removed = await summarize(savedSeries(ids))
  assert.equal(removed.measurements[1]?.state, "unavailable")
  assert.equal(removed.verdict, "inconclusive")
  assert.equal(calls.length, total)
})

test("blocked, signed-in, submitting and model selections are refused before any request", async (t) => {
  const { calls, api } = await deploy(t, "blocked", { "/health": [up] })
  await api("blocked-health")
  const request = { environment: "blocked" }
  const { stamp, ready } = await planSeries(request, 2)
  assert(ready)
  // The saved plan no longer matches the environment it was reviewed for.
  saveConfig(
    configSchema.parse({ environments: { blocked: { url: "http://127.0.0.1:9/", sources: {} } } }),
  )
  const changed = await planSeries(request, 2)
  assert.equal(changed.ready, false)
  assert(changed.blockers.length)
  await assert.rejects(measureSeries(request, 2, stamp), /selection changed/)
  await assert.rejects(measureSeries(request, 2, changed.stamp), /cannot be measured/)
  const unsafe = { target: "blocked", goal: "Place an order", usePi: false }
  storeTest(["blocked-account", { ...unsafe, account: "buyer" }, "unused"])
  storeTest(["blocked-submit", unsafe, "unused", undefined, true])
  storeTest(["blocked-model", { ...unsafe, usePi: true }, "unused"])
  for (const [name, reason] of [
    ["blocked-account", /Signed-in tests are not supported/],
    ["blocked-submit", /submits data/],
    ["blocked-model", /model/],
  ] as const) {
    const only = { environment: "blocked", tests: [name] }
    const refused = await planSeries(only, 2)
    assert.equal(refused.ready, false)
    assert.match(refused.blockers.join(" "), reason)
    await assert.rejects(measureSeries(only, 2, refused.stamp), /cannot be measured/)
  }
  const missing = await planSeries({ environment: "nowhere" }, 2)
  assert.equal(missing.ready, false)
  const file = join(temp, "existing.md")
  writeFileSync(file, "mine")
  const kept = await cli(["--environment", "blocked", "--expect", stamp, "--out", file])
  assert.equal(kept.code, 2)
  assert.equal(readFileSync(file, "utf8"), "mine")
  assert.deepEqual(calls, [])
})
