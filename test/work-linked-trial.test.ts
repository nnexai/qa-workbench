import { temp } from "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { invoice } from "./work-invoice.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { serve } from "../src/server.ts"
import { accessible, fits } from "./web-checks.ts"
import { root } from "../src/local.ts"
import { execute } from "../src/verify/jobs.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { retry, submit, submitTrial, wait } from "../src/work/dispatch.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { workPost } from "../src/work/http.ts"
import { board } from "../src/work/insights.ts"
import { installProject, project } from "../src/work/projects.ts"
import { openRequests } from "../src/work/requests.ts"
import { deleteWork, enqueue, recent, work } from "../src/work/store.ts"
import { prepareTrial } from "../src/work/trial.ts"

const options = { ...linux, timeout: 90000 }
function cli(args: string[], status = 0) {
  const cmd = spawnSync(process.execPath, [join(root, "src/cli.ts"), "work", ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 40000,
  })
  assert.equal(cmd.status, status, cmd.stderr + cmd.stdout.slice(0, 800))
  return JSON.parse(cmd.stdout)
}
test(
  "a private fix keeps the ticket and its optional checks without closing it before a committed repeat",
  options,
  async () => {
    const project = "commission"
    const { dir, good, bad, order, partial, fix, commit } = invoice(project)
    const { result: report } = await execute({ input: { format: "qa.verify/v1", projects: [order] } })
    assert.equal(report.verdict, "fail")
    const id = report.items[0]!.work!
    assert.equal(openRequests(project)[0]!.id, id)
    partial()
    const plan = cli(["trial", id, "--tracked", "--plan"])
    assert.equal(plan.source.commit, bad)
    assert.equal(plan.reference.commit, bad)
    assert.equal(plan.trial.id, id)
    assert.equal(plan.trial.reference, good)
    assert.equal(plan.order.budget, order.budget)
    assert.deepEqual(plan.order.criteria, order.criteria)
    assert.equal(plan.order.brief, order.brief)
    assert.deepEqual(
      plan.checks.map((c: { id: string }) => c.id),
      order.checks,
    )
    assert.equal(recent(project).length, 1)
    const attempted = cli(["trial", id, "--tracked", "--summary", "--expect", plan.stamp], 1)
    assert.equal(attempted.trial.id, id)
    assert.equal(attempted.previous, id)
    assert.equal(attempted.request, undefined)
    assert.deepEqual(attempted.tests, { passed: 2, failed: 2, skipped: 0 })
    assert.deepEqual(attempted.checks[1].movement, {
      nowPassing: ["total"],
      stillFailing: ["tax"],
      newFailures: ["refund"],
    })
    assert.equal(attempted.checks[1].comparison, "uncertain")
    assert.equal(openRequests(project)[0]!.candidate, undefined)
    assert.equal(verifyBundle(exportBundle(work(attempted.id))).intact, true)
    const patch = join(temp, "linked.patch")
    fix()
    writeFileSync(patch, git(dir, "diff", "--binary", "HEAD") + "\n")
    assert.match(cli(["trial", id, "--tracked", "--expect", plan.stamp], 2).error, /changed/)
    const ready = cli(["trial", id, "--patch", patch, "--budget", "120", "--plan"])
    const pending = cli([
      "trial",
      id,
      "--patch",
      patch,
      "--budget",
      "120",
      "--background",
      "--expect",
      ready.stamp,
    ])
    assert.equal(pending.trial, id)
    const checked = await wait(pending.id)
    assert.equal(checked.verdict, "pass")
    assert.equal(checked.results[1]?.comparison, "improved")
    assert.equal(checked.plan.order.budget, 120)
    const candidate = cli(["list", "--open", "--project", project])[0].candidate
    assert.equal(candidate.work, checked.id)
    assert.equal(candidate.commit, bad)
    assert.equal(candidate.recovered, 2)
    assert.equal(candidate.passed, 4)
    assert.equal(candidate.sha256, checked.plan.source.patch!.sha256)
    const zip = exportBundle(checked)
    assert.equal(verifyBundle(zip).intact, true)
    assert.match(Buffer.from(unzipSync(zip)["brief.md"]!).toString(), new RegExp(id))
    const again = await retry(checked.id, undefined, undefined, true)
    assert.equal(again.previous, checked.id)
    assert.equal(again.plan.stamp, checked.plan.stamp)
    assert.deepEqual(again.plan.trial, checked.plan.trial)
    assert.equal(again.verdict, "pass")
    assert.equal(board().requests.find((r) => r.id === id)?.candidate?.work, again.id)
    rmSync(evidenceDir(again.id), { recursive: true })
    assert.equal(openRequests(project)[0]!.candidate, undefined)
    assert.throws(() => retry(checked.id, "HEAD"), /exact original/)
    assert.equal(openRequests(project)[0]!.id, id)
    assert.equal(
      board()
        .projects.find((p) => p.id === project)!
        .checks.find((c) => c.id === "amounts")?.outcome,
      "fail",
    )
    assert.equal(git(dir, "rev-parse", "HEAD"), bad)
    assert.equal(
      readFileSync(join(dir, "invoice.json"), "utf8"),
      '{"total":2500,"tax":250,"refund":-2500,"currency":"EUR"}\n',
    )
    const fixed = commit("Correct all four cases")
    const { result } = await execute({ repeat: report.id })
    assert.equal(result.ready, true)
    assert.equal(result.items[0]!.commit, fixed)
    assert.equal(result.items[0]!.reference, good)
    assert.deepEqual(openRequests(project), [])
    assert.throws(() => prepareTrial(id, "tracked"), /newer measurement/)
    const replayed = await retry(checked.id, undefined, undefined, true)
    assert.equal(replayed.plan.stamp, checked.plan.stamp)
    assert.equal(replayed.verdict, "pass")
    deleteWork(id)
    assert.equal(work(replayed.id).trialRemoved, true)
    assert.equal(work(replayed.id).previousRemoved, undefined)
    assert.throws(() => retry(replayed.id), /original work was removed/)
  },
)

test(
  "an earlier fix can be rechecked only while the newest failed revision has its own proof",
  options,
  async () => {
    const project = "trial-baseline"
    const { dir, order, fix, commit } = invoice(project)
    const original = await submit(order, undefined, true)
    fix()
    const trial = await submitTrial(original.id, "tracked")
    assert.equal(trial.verdict, "pass")
    git(dir, "restore", "invoice.json")
    writeFileSync(join(dir, "README.md"), "Invoice amounts\n")
    const head = commit("Document the invoice without fixing it")
    const latest = await retry(original.id, "HEAD", undefined, true)
    assert.equal(latest.verdict, "fail")
    assert.notEqual(latest.plan.source.commit, original.plan.source.commit)
    const request = () => openRequests(project)[0]!
    const change = { fromTrial: trial.id }
    assert.equal(request().earlierCandidate?.work, trial.id)
    const { plan } = prepareTrial(latest.id, change)
    assert.equal(plan.reference?.commit, head)

    const proof = evidenceDir(latest.id)
    const backup = join(temp, "missing-baseline")
    renameSync(proof, backup)
    try {
      assert.ok(work(latest.id).integrity)
      assert.equal(request().verdict, "fail")
      assert.equal(request().earlierCandidate, undefined)
      const next = cli(["show", original.id, "--summary"]).followup
      assert.equal(next.work, latest.id)
      assert.equal(next.earlierCandidate, undefined)
      assert.throws(() => prepareTrial(latest.id, change), /proof is unavailable/)
    } finally {
      renameSync(backup, proof)
    }

    assert.equal(request().earlierCandidate?.work, trial.id)
    const repeated = await submitTrial(latest.id, change, { expect: plan.stamp })
    assert.equal(repeated.verdict, "pass")
    assert.equal(request().candidate?.work, repeated.id)
  },
)

test(
  "trial inputs cannot narrow or rebase a ticket, retest a trial, or use stale evidence",
  options,
  async () => {
    const id = "bound-trial"
    const { dir, order, fix, commit } = invoice(id)
    const base = await submit(order, undefined, true)
    fix()
    for (const flags of [
      [],
      ["--tracked", "--checks", "smoke"],
      ["--tracked", "--ref", "HEAD"],
      ["--tracked", "--no-confirm"],
      ["--plan", "--tracked", "--background"],
      ["--tracked", "--patch", "missing"],
    ])
      assert.ok(cli(["trial", base.id, ...flags], 2).error)
    const { plan, bytes } = prepareTrial(base.id, "tracked")
    assert.equal(plan.order.confirm, true)
    const data = { id: base.id, change: { patch: bytes.toString("base64") } }
    await assert.rejects(workPost("/api/work/trial", { ...data, ref: "HEAD" }))
    await assert.rejects(workPost("/api/work/trial", { ...data, stamp: plan.stamp }), /changed/)
    assert.equal(recent(id).length, 1)
    const preview = (await workPost("/api/work/trial", data)) as typeof plan
    assert.notEqual(preview.stamp, plan.stamp)
    const queued = (await workPost("/api/work/trial", { ...data, stamp: preview.stamp })) as { id: string }
    const done = await wait(queued.id)
    assert.equal(done.verdict, "pass")
    assert.throws(() => prepareTrial(done.id, "tracked"), /original committed/)
    commit("Newer checkout")
    assert.throws(() => prepareTrial(base.id, "tracked"), /checked-out/)
    // A file still applies on the pinned commit when the caller's HEAD moved.
    const pinned = await submitTrial(base.id, { origin: "file", bytes })
    assert.equal(pinned.verdict, "pass")
    assert.equal(pinned.plan.source.commit, base.plan.source.commit)
    assert.notEqual(pinned.plan.source.checkout, pinned.plan.source.commit)
    assert.equal(openRequests(id)[0]!.candidate?.work, pinned.id)
    const original = project(id)
    const changed = structuredClone(original)
    changed.profile.checks[0]!.command = ["test", "-f", "invoice.json"]
    installProject(changed, true)
    assert.throws(() => prepareTrial(base.id, { origin: "file", bytes }), /profile changed/)
    installProject(original, true)
    rmSync(evidenceDir(base.id), { recursive: true })
    assert.equal(openRequests(id)[0]!.candidate, undefined)
    assert.throws(() => prepareTrial(base.id, { origin: "file", bytes }), /proof is unavailable/)
    assert.equal(git(dir, "status", "--porcelain"), "")
  },
)

test("a passing patch cannot resolve a different original failure on the same suite", options, async () => {
  const { order, fix } = invoice("unstable-trial")
  const base = await submit(order, undefined, true)
  fix()
  const { plan, bytes } = prepareTrial(base.id, "tracked")
  // Simulate an earlier observation with a different failing example.
  plan.trial!.checks[1]!.failures = "0".repeat(64)
  const done = await wait(enqueue(plan, base.id, false, bytes).id)
  assert.equal(done.verdict, "review")
  assert.equal(done.results[1]!.comparison, "uncertain")
  assert.match(done.results[1]!.reason, /original observation/)
  assert.equal(verifyBundle(exportBundle(done)).intact, true)
  const altered = structuredClone(done)
  altered.verdict = "pass"
  altered.results[1]!.outcome = "pass"
  altered.results[1]!.comparison = "improved"
  altered.results[1]!.reason = altered.results[1]!.attempts[0]!.reason
  assert.throws(() => exportBundle(altered))
})

test(
  "Chrome previews a private fix, rejects changed edits, accepts a chosen file and shows individual changes",
  options,
  async (t) => {
    const { dir, order, partial, fix } = invoice("trial-web")
    const original = await submit(order, undefined, true)
    partial()
    const buffer = Buffer.from(git(dir, "diff", "--binary", "HEAD") + "\n")
    const ui = await serve(0)
    t.after(() => ui.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    page.setDefaultTimeout(16000)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const modal = page.getByRole("dialog")
    await page.goto(ui.url + "/#projects/" + original.id)
    await button("Test a private fix").click()
    await page.evaluate(axe.source)
    assert.ok(await button("Run trial").isDisabled())
    await button("Use tracked edits").click()
    await modal.getByText("Tracked edits", { exact: true }).waitFor()
    await modal.getByText(/smoke, amounts/).waitFor()
    await fits(page)
    await accessible(page)
    assert.equal(recent("trial-web").length, 1)
    fix()
    await button("Run trial").click()
    await modal.getByText(/Review the trial again/).waitFor()
    assert.equal(recent("trial-web").length, 1)
    assert.ok(await button("Run trial").isDisabled())
    const [dialog] = await Promise.all([
      page.waitForEvent("filechooser"),
      button("Choose patch file").click(),
    ])
    await dialog.setFiles([{ name: "invoice-fix.patch", mimeType: "text/plain", buffer }])
    await modal.getByText("invoice-fix.patch", { exact: true }).waitFor()
    await fits(page)
    await accessible(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await button("Run trial").click()
    await page.getByText("Still failing", { exact: true }).waitFor()
    for (const [label, name] of [
      ["New failures", "refund"],
      ["Still failing", "tax"],
      ["Now passing", "total"],
    ]) {
      const group = page.locator(".test-changes > div").filter({ hasText: label })
      assert.equal(await group.locator("li").textContent(), name)
    }
    await fits(page)
    await accessible(page)
    const item = work(recent("trial-web")[0]!.id)
    assert.equal(item.plan.trial!.id, original.id)
    assert.equal(item.plan.source.patch!.origin, "file")
    await button("View changes").click()
    await modal.locator(".patch-added").first().waitFor()
    assert.equal(await modal.locator("pre").textContent(), buffer.toString())
    await fits(page)
    await accessible(page)
    await page.keyboard.press("Escape")
    await modal.waitFor({ state: "detached" })
    const download = page.waitForEvent("download")
    await page.getByRole("link", { name: "Download tested patch" }).click()
    assert.deepEqual(readFileSync(await (await download).path()), buffer)
    await page.getByRole("link", { name: "Original work", exact: true }).click()
    await button("Test a private fix").waitFor()
    assert.equal(openRequests("trial-web")[0]!.id, original.id)
    const passed = await submitTrial(original.id, "tracked")
    assert.equal(passed.verdict, "pass")
    await page.goto(ui.url + "/#projects")
    const proposal = page.getByRole("link", { name: /Review tested patch · 2 tests now pass/ })
    await proposal.waitFor()
    assert.equal(await proposal.getAttribute("href"), "#projects/" + passed.id)
    await fits(page)
    await accessible(page)
    await proposal.click()
    await page.getByRole("link", { name: "Download tested patch" }).waitFor()
    assert.deepEqual(
      await page.evaluate(
        async (path) => {
          const request = await fetch(path)
          return { ok: request.ok, hash: request.headers.get("X-QA-SHA256") }
        },
        "/api/work/" + passed.id + "/change.patch",
      ),
      { ok: true, hash: passed.plan.source.patch!.sha256 },
    )
    assert.deepEqual(errors, [])
  },
)
