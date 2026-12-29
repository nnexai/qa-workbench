import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import { launch } from "../src/browser.ts"
import { editCollection } from "../src/collections.ts"
import { init, root, runPath, write } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { aggregate } from "../src/metrics.ts"
import type { Outcome, Run } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { summary } from "../src/results.ts"
import { serve } from "../src/server.ts"

init()
const setup = await plan({ target: "sample", goal: "Private goal", checks: ["layout"], widths: [320] })
function attempt(n: number, status: Outcome = "fail"): Run {
  const time = Date.UTC(2026, 0, 1, n)
  return {
    id: randomUUID(), plan: setup, started: new Date(time).toISOString(),
    ended: new Date(time + 1000).toISOString(), verdict: status,
    rows: [{
      check: "layout", id: "layout", width: 320, title: "Toolbar layout", status, time,
      expected: "Private rule", actual: "Private reading",
    }],
    coverage: { required: 1, reached: 1, missing: [] }, events: [], notes: {},
  }
}

test("repeated check IDs and blocked paths stay local to the target, runner errors span targets", () => {
  const a = attempt(1), b = attempt(2), c = attempt(3)
  for (const r of [a, b, c]) {
    r.rows[0]!.blockedDetails = ["GET /status"]
    r.trace = [{ kind: "tool", at: 1, ms: 10, ok: false, problem: "tool_error" }]
  }
  c.plan = { ...setup, target: "control" }
  assert.deepEqual(aggregate([a, c]).recurring, [{ issue: "tool_error", count: 2, runs: [a.id, c.id] }])
  const data = aggregate([a, b, c, a, { ...attempt(4), verdict: "cancelled" }])
  assert.equal(data.samples, 4)
  assert.deepEqual(data.recurring.slice(1), [
    { issue: "blocked · GET /status", target: "sample", count: 2, runs: [a.id, b.id] },
    { issue: "failed · layout/layout", target: "sample", count: 2, runs: [a.id, b.id] },
  ])
  assert.equal(data.followUp.length, 0)
})

test("compare each width with its last measured outcome and retire a later verified pass", () => {
  const earlier = attempt(1, "pass"), latest = attempt(3), recovered = attempt(4, "pass")
  for (const r of [earlier, latest, recovered]) {
    r.plan = { ...setup, widths: [320, 1280] }
    r.rows.push({ ...r.rows[0]!, width: 1280, status: r === recovered ? "pass" : "fail" })
    r.coverage = { required: 2, reached: 2, missing: [] }
  }
  const report = aggregate([latest, earlier, latest])
  assert.deepEqual(report.followUp.map((f) => [f.change, f.width, f.earlier.ref, f.latest.ref]), [
    ["newFailure", 320, "layout/layout@320", "layout/layout@320"],
    ["stillFailing", 1280, "layout/layout@1280", "layout/layout@1280"],
  ])
  assert.equal(report.followUp[0]!.earlier.id, earlier.id)
  assert.equal(report.followUp[0]!.latest.id, latest.id)
  assert.doesNotMatch(JSON.stringify(report), /Private/)
  assert.deepEqual(aggregate([latest, recovered, earlier]).followUp, [])
})

test("a missing or uncertain measurement cannot clear an earlier failure or repeat it", () => {
  const earlier = attempt(1)
  const gap = { ...attempt(2, "inconclusive"), rows: [] }
  const later = attempt(3)
  const missing = { required: 1, reached: 0, missing: ["layout/layout @ 320px"] }
  const examples: [Run, string][] = [
    [{ ...later, rows: [] }, "missing"],
    [{ ...later, rows: [later.rows[0]!, later.rows[0]!] }, "missing"],
    [{ ...later, coverage: missing }, "inconclusive"],
    [{ ...later, rows: [{ ...later.rows[0]!, blockedBy: "dependency" }] }, "blocked"],
    [attempt(3, "review"), "review"],
    [{ ...attempt(3, "pass"), stopReason: "timeout" }, "interrupted"],
    [{ ...attempt(3, "pass"), dataRevision: "new" }, "differentData"],
    [{ ...later, dataUsed: ["private-entry"] }, "differentData"],
  ]
  for (const [run, reason] of examples) {
    const [item] = aggregate([gap, earlier, run]).followUp
    assert.equal(item?.change, "unverified")
    assert.equal(item.earlier.id, earlier.id)
    assert.equal(item.latest.status, reason)
    if (!run.rows.length) assert.equal(item.latest.ref, undefined)
  }
  assert.equal(aggregate([earlier, gap, later]).followUp[0]!.change, "stillFailing")
  assert.deepEqual(aggregate([earlier, attempt(2, "pass"), { ...later, rows: [] }]).followUp, [])
  assert.deepEqual(aggregate([earlier, later, attempt(3, "pass")]).followUp, [])
})

test("titles cannot connect different scopes, expectations, incidental warnings or cancelled attempts", () => {
  const a = attempt(1), b = attempt(2)
  for (const plan of [
    { ...setup, revision: "other" }, { ...setup, contextRevision: undefined },
    { ...setup, account: "other" }, { ...setup, inputKeys: ["temporary"] },
    { ...setup, goal: "Other" }, { ...setup, widths: [1280] },
  ]) assert.deepEqual(aggregate([a, { ...b, plan }]).followUp, [])
  for (const row of [
    { ...b.rows[0]!, expected: "Different rule" },
    { ...b.rows[0]!, quality: true as const }, { ...b.rows[0]!, source: "completion" as const },
  ]) assert.deepEqual(aggregate([{ ...a, rows: [row] }, b]).followUp, [])
  assert.deepEqual(aggregate([a, { ...b, saved: "another-test" }]).followUp, [])
  assert.deepEqual(aggregate([a, { ...b, verdict: "cancelled" }]).followUp, [])
  assert.deepEqual(aggregate([a, { ...b, ended: undefined }]).followUp, [])
})

test("collection insights and the CLI link the same evidence and respect a withdrawn expectation", { timeout: 30000 }, async (t) => {
  const runs = [attempt(1), attempt(2), attempt(3)]
  for (const r of runs) {
    write(join(runPath(r.id), "run.json"), r)
    write(join(runPath(r.id), "summary.json"), summary(r))
  }
  editCollection({ op: "create", title: "Feedback", runs: runs.map((r) => r.id) })
  const cli = () => JSON.parse(execFileSync(process.execPath, [
    join(root, "src/cli.ts"), "metrics", "--collection", "feedback", "--json",
  ], { cwd: temp, encoding: "utf8", timeout: 10000 }))
  const app = await serve(0)
  t.after(() => app.close())
  const data = cli()
  assert.equal(data.followUp.length, 1)
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.goto(app.url + "/#collections/feedback")
  const api = () => page.evaluate(async () => (await fetch("/api/collections/feedback/metrics.json")).json())
  assert.deepEqual(await api(), data)
  await page.getByText("Run insights", { exact: true }).click()
  const panel = page.getByRole("region", { name: "Checks to follow up" })
  await panel.getByText("Failed again", { exact: true }).waitFor()
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  }
  const latest = panel.getByRole("link", { name: "Latest · Failed" })
  const earlier = panel.getByRole("link", { name: "Earlier · Failed" })
  const link = (r: Run) => "#runs/" + r.id + "/layout%2Flayout%40320"
  assert.equal(await latest.getAttribute("href"), link(runs[2]!))
  assert.equal(await earlier.getAttribute("href"), link(runs[1]!))
  await earlier.click()
  await page.waitForURL(app.url + "/" + link(runs[1]!))
  await page.locator(".finding-title:focus").filter({ hasText: "Toolbar layout" }).waitFor()

  editMarker({ id: runs[2]!.id, correction: { reason: "wrong-expectation" }, note: "Private note" })
  const after = cli()
  assert.deepEqual(await api(), after)
  assert.deepEqual(after.followUp, [])
  assert.equal(after.verdicts.fail, 3)
  assert.equal(after.signals[0].sources.length, 2)
  assert.equal(after.recurring[0].count, 2)
  assert.doesNotMatch(JSON.stringify(after), /Private/)
})
