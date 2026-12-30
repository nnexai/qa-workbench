import "./support.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { launch } from "../src/browser.ts"
import {
  collectionHandoff,
  exportArchive,
  exportMarkdown,
  savedTestsHandoff,
} from "../src/collection-handoff.ts"
import { editCollection, getCollection, storeTest } from "../src/collections.ts"
import { handoff } from "../src/handoff.ts"
import { rateLab, readEvaluation, resolveLab } from "../src/lab-store.ts"
import { evaluationHint, labSummary } from "../src/lab-summary.ts"
import { getRun, init, root, runPath, write } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { plan, frozen } from "../src/plan.ts"
import { history, start } from "../src/run.ts"
import { serve } from "../src/server.ts"

init()
const note = "PrivateFeedbackCanary"
async function setup(group: string) {
  editCollection({ op: "create", title: group })
  const p = await plan({
    target: "control",
    goal: "Check the page heading.",
    checks: ["render"],
    widths: [390],
  })
  storeTest([group, frozen(p), p.revision], [group])
  const run = await start(p, { saved: group }).done
  assert.equal(run.verdict, "pass")
  const report = () => savedTestsHandoff(getCollection(group))
  const rate = (rating: string) =>
    rateLab({ id: run.id, subject: "run", revision: readEvaluation(run).revision, rating, note })
  return { run, report, rate }
}
function cli(code: number, ...args: string[]) {
  const r = spawnSync(process.execPath, ["src/cli.ts", ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 15000,
  })
  assert.equal(r.status, code, r.stderr + r.stdout.slice(0, 300))
  return JSON.parse(r.stdout)
}

test("open judgments hold saved proof without exposing feedback or rewriting recorded verdicts", async () => {
  const { run, report, rate } = await setup("release")
  const { id } = run
  const before = readFileSync(join(runPath(id), "run.json"))
  const historyView = () => collectionHandoff(getCollection("release"), history())
  const exported = historyView()
  const measured = handoff(run)
  assert.equal(report().ready, true)
  const rated = cli(0, "lab", "rate", id, "misleading", "--note", note)
  const summary = cli(0, "lab", "list", "--collection", "release")
  assert.deepEqual(summary.followUp, [{ id, verdict: "pass", rating: "misleading", at: rated.feedback.at }])
  assert(!JSON.stringify(summary).includes(note))
  assert.match(evaluationHint(run)!.text, /Misleading result/)
  const b = cli(3, "collection", "export", "release", "--saved")
  assert.equal(b.ready, false)
  assert.equal(b.summary.passed, 1)
  assert.equal(b.summary.needsRecheck, 1)
  assert.deepEqual(b.tests, [{ name: "release", status: "pass", run: id, needsRecheck: true }])
  assert.equal(b.results[0].result.run.verdict, "pass")
  assert.match(exportMarkdown(b), /Recheck required/)
  const zip = unzipSync(exportArchive(b))
  assert.match(Buffer.from(zip["runs/" + id + "/brief.md"]!).toString(), /Recheck required/)
  for (const bytes of Object.values(zip))
    assert.doesNotMatch(Buffer.from(bytes).toString(), /PrivateFeedbackCanary|misleading|resolvedAt/)
  assert.deepEqual(historyView(), exported)
  assert.deepEqual(handoff(getRun(id)), measured)

  const accepted = cli(0, "lab", "resolve", id, "--revision", rated.revision)
  assert(accepted.feedback.resolvedAt)
  assert.equal(accepted.feedback.note, note)
  assert.equal(evaluationHint(run), null)
  assert.deepEqual(labSummary(history()).followUp, [])
  assert.equal(labSummary(history()).ratings.misleading, 1)
  assert.equal(report().ready, true)
  assert.equal(report().summary.needsRecheck, undefined)
  assert.match(cli(2, "lab", "reopen", id, "--revision", rated.revision).error, /changed/)
  const reopened = cli(0, "lab", "reopen", id)
  assert.equal(reopened.feedback.resolvedAt, undefined)
  assert.equal(report().ready, false)
  resolveLab({ id, revision: reopened.revision, resolved: true })
  rate("incomplete")
  assert.equal(report().ready, false)
  rate("blocked")
  assert.equal(report().ready, false)
  editMarker({ id, correction: { reason: "wrong-expectation" } })
  assert.deepEqual(labSummary(history()).followUp, [])
  assert.equal(report().tests[0]?.status, "withdrawn")
  editMarker({ id, correction: null })
  assert.equal(labSummary(history()).followUp[0]?.rating, "blocked")
  rate("useful")
  assert.equal(report().ready, true)
  const revision = readEvaluation(run).revision
  assert.throws(() => resolveLab({ id, revision, resolved: true }), /no evidence/)
  write(join(runPath(id), "lab.json"), { invalid: note })
  assert.equal(report().summary.needsRecheck, 1)
  assert.equal(report().ready, false)
  assert(!JSON.stringify(report()).includes(note))
  assert.deepEqual(readFileSync(join(runPath(id), "run.json")), before)
})

test("phone feedback links to the evidence, a clean draft and reversible human resolution", async (t) => {
  const { run, report, rate } = await setup("mobile")
  const { id } = run
  const count = history().length
  rate("incomplete")
  const app = await serve(0)
  t.after(() => app.close())
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 840 } })
  page.setDefaultTimeout(7500)
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const feedback = page.locator(".review-stats")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(app.url + "/#collections/mobile")
  await page.getByText("Run insights", { exact: true }).click()
  await feedback.getByText("Open feedback · 1").waitFor()
  const saved = "/api/collections/mobile/saved/"
  const snapshot = await page.evaluate(async (path) => {
    const response = await fetch(path + "brief.md")
    return response.headers.get("X-QA-Snapshot")
  }, saved)
  assert(snapshot)
  resolveLab({ id, revision: readEvaluation(run).revision, resolved: true })
  const download = saved + "findings.json?snapshot=" + snapshot
  assert.equal(await page.evaluate(async (url) => (await fetch(url)).status, download), 409)
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await feedback.getByText("Open feedback · 1").waitFor({ state: "detached" })
  rate("incomplete")
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await feedback.getByText("Open feedback · 1").waitFor()
  assert(!((await feedback.textContent()) ?? "").includes(note))
  const inspect = feedback.getByRole("link", { name: "Inspect evidence" })
  assert.equal(await inspect.getAttribute("href"), "#runs/" + id)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  // Give the editor a synthetic past approval without signing in or
  // executing an action. No setup from that run belongs in the new request.
  const file = join(runPath(id), "run.json")
  const previous = {
    account: "private-login",
    fixture: "private-data",
    environmentData: true,
    allowSimulation: true,
    scripts: true,
    readPaths: ["/private"],
  }
  write(file, {
    ...run,
    plan: { ...run.plan, ...previous, effect: "commit", request: { ...run.plan.request, ...previous } },
  })
  await feedback.getByRole("button", { name: "Replan" }).click()
  assert.equal(await page.locator("#requirement").inputValue(), run.plan.goal)
  write(file, run)
  assert(!((await page.getByRole("dialog").textContent()) ?? "").includes(note))
  await button("JSON").click()
  const draft = JSON.parse(await page.getByLabel("Structured request").inputValue())
  assert.deepEqual(draft.widths, [390])
  assert.equal(draft.goal, run.plan.goal)
  assert.equal(draft.environmentData, false)
  const permissions = ["account", "fixture", "allowSimulation", "allowCommit", "readPaths"]
  for (const key of [...permissions, "checks", "recording", "agentPlan"])
    assert.equal(draft[key], undefined)
  assert(!JSON.stringify(draft).includes(note))
  await button("Cancel").click()
  await inspect.click()
  await page.getByText(/Your feedback · Missing evidence/).waitFor()
  await button("See evaluation").click()
  await button("Resolve feedback").click()
  await button("Reopen feedback").waitFor()
  assert.equal(report().ready, true)
  assert.equal(readEvaluation(run).feedback?.note, note)
  await button("Reopen feedback").click()
  await button("Resolve feedback").waitFor()
  assert.equal(report().ready, false)
  await page.getByRole("button", { name: "Workspace" }).click()
  await page.getByRole("link", { name: "Model settings" }).click()
  await feedback.getByRole("link", { name: "Review feedback" }).click()
  await button("Resolve feedback").waitFor()
  assert.equal(history().length, count)
  assert.deepEqual(errors, [])
})
