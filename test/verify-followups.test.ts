import { temp } from "./support.ts"
import { invoice } from "./work-invoice.ts"
import { git, linux } from "./work-fixture.ts"
import { accessible, fits } from "./web-checks.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import axe from "axe-core"
import { launch } from "../src/browser.ts"
import { root } from "../src/local.ts"
import { serve } from "../src/server.ts"
import { execute } from "../src/verify/jobs.ts"
import { followups } from "../src/verify/followups.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { retry, submitTrial, wait } from "../src/work/dispatch.ts"
import { openRequests, revise } from "../src/work/requests.ts"
import { recent, work } from "../src/work/store.ts"
import { prepareTrial } from "../src/work/trial.ts"

const opts = { ...linux, timeout: 85000 }
function cli(args: string[], status = 0) {
  const cmd = spawnSync(process.execPath, [join(root, "src/cli.ts"), ...args], {
    cwd: temp,
    encoding: "utf8",
    timeout: 35000,
  })
  assert.equal(cmd.status, status, cmd.stderr + cmd.stdout.slice(0, 600))
  return args.includes("--brief") ? cmd.stdout : JSON.parse(cmd.stdout)
}
async function start(project: string, ticket = true) {
  const repo = invoice(project)
  const input = {
    format: "qa.verify/v1",
    projects: [ticket ? repo.order : { project, checks: repo.order.checks }],
  }
  const verified = await execute({ input })
  const report = verified.result
  assert.equal(report.verdict, "fail")
  assert.equal(followups(verified), undefined)
  const original = report.items[0]!.work!
  repo.fix()
  const trial = await submitTrial(original, "tracked")
  assert.equal(trial.verdict, "pass")
  git(repo.dir, "restore", "invoice.json")
  const collect = (...args: string[]) => cli(["verify", "--result", report.id, ...args], 1)
  return { ...repo, report, original, trial, collect, verified }
}

test(
  "a second reader can find, recheck and follow a tested fix without changing the historical verdict or ZIP",
  opts,
  async () => {
    const project = "second-reader"
    const { dir, report, original, trial, collect, order, bad, fix, commit } = await start(project)
    const file = join(temp, "original.zip")
    const first = collect("--out", file)
    assert.equal(first.followups[0].candidate.work, trial.id)
    assert.equal(first.ready, false)
    assert.equal(first.verdict, "fail")
    assert.equal(first.bundle.intact, true)
    assert.equal(readFileSync(file).includes(trial.id), false)
    assert.match(collect("--brief"), new RegExp("qa work patch " + trial.id))
    assert.doesNotMatch(collect("--brief"), /--patch FILE/)
    assert.equal(cli(["work", "show", original, "--summary"]).followup.candidate.work, trial.id)
    const latest = (await execute({ repeat: report.id })).result.items[0]!.work!
    const history = collect().followups[0]
    assert.equal(history.work, latest)
    assert.equal(history.verdict, "fail")
    assert.equal(history.candidate, undefined)
    assert.equal(history.earlierCandidate.work, trial.id)
    assert.equal(history.earlierCandidate.commit, bad)
    assert.equal(openRequests(project)[0]!.earlierCandidate?.original, original)
    const handoff = collect("--brief")
    assert.match(handoff, new RegExp("qa work trial " + latest + " --from-trial " + trial.id + " --plan"))
    assert.doesNotMatch(handoff, new RegExp("qa work trial " + original))
    assert.throws(() => revise(original, { criteria: order.criteria }), new RegExp(latest))
    const preview = cli(history.earlierCandidate.recheck.split(" ").slice(1))
    assert.equal(preview.trial.id, latest)
    assert.equal(preview.source.patch.sha256, trial.plan.source.patch!.sha256)
    assert.equal(preview.reference.commit, bad)
    const fresh = cli([
      "work",
      "trial",
      latest,
      "--from-trial",
      trial.id,
      "--summary",
      "--expect",
      preview.stamp,
    ])
    assert.equal(fresh.verdict, "pass")
    assert.equal(fresh.trial.id, latest)
    assert.equal(openRequests(project)[0]?.candidate?.work, fresh.id)
    assert.equal(collect().followups[0].candidate.work, fresh.id)
    assert.throws(() => prepareTrial(latest, { fromTrial: trial.id }), /intact earlier/)
    assert.equal(git(dir, "status", "--porcelain"), "")
    fix()
    const head = commit("Correct the product on its own branch")
    const fixed = (await execute({ repeat: report.id })).result
    assert.equal(fixed.verdict, "pass")
    const after = collect()
    assert.equal(after.verdict, "fail")
    assert.equal(after.followups[0].commit, head)
    assert.equal(after.followups[0].verdict, "pass")
    assert.match(collect("--brief"), /Latest linked request · pass/)
    assert.doesNotMatch(collect("--brief"), /qa work trial|qa work patch/)
    rmSync(evidenceDir(fixed.items[0]!.work!), { recursive: true })
    assert.equal(collect().followups[0].verdict, "inconclusive")
  },
)

test(
  "a prior trial needs its own retained evidence, request chain and latest intact patch",
  opts,
  async () => {
    const a = await start("followup-a")
    const b = await start("followup-b")
    const latest = await retry(a.original, "HEAD", undefined, true)
    assert.throws(() => prepareTrial(latest.id, { fromTrial: b.trial.id }), /earlier trial/)
    assert.match(
      cli(["work", "trial", latest.id, "--from-trial", a.trial.id, "--tracked", "--json"], 2).error,
      /one source/,
    )
    const preview = prepareTrial(latest.id, { fromTrial: a.trial.id })
    assert.equal(a.collect().followups[0].earlierCandidate.work, a.trial.id)
    rmSync(evidenceDir(a.trial.id), { recursive: true })
    await assert.rejects(
      submitTrial(latest.id, { fromTrial: a.trial.id }, { expect: preview.plan.stamp }),
      /intact earlier/,
    )
    assert.equal(a.collect().followups[0].earlierCandidate, undefined)
    assert.equal(b.collect().followups[0].candidate.work, b.trial.id)
    rmSync(evidenceDir(b.original), { recursive: true })
    assert.equal(b.collect().followups, undefined)
  },
)

test("a trial can follow ordinary failed work without being mistaken for a ticket", opts, async () => {
  const { collect, trial, original } = await start("ordinary-work", false)
  assert.equal(collect().followups[0].candidate.work, trial.id)
  assert.equal(work(original).request, undefined)
  assert.deepEqual(openRequests("ordinary-work"), [])
})

test(
  "Chrome links the latest request and previews a retained patch on a newer Git commit",
  opts,
  async (t) => {
    const project = "linked-browser"
    const { dir, report, original, trial } = await start(project)
    const server = await serve(0)
    t.after(() => server.close())
    const browser = await launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
    page.setDefaultTimeout(10000)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(e.message))
    await page.goto(server.url + "/#projects/verify/" + report.id)
    const tested = page.getByRole("link", { name: /Review tested patch/ })
    assert.equal(await tested.getAttribute("href"), "#projects/" + trial.id)
    await fits(page)
    await page.evaluate(axe.source)
    await accessible(page)
    await button("Repeat verification").click()
    const repeatDialog = page.getByRole("dialog", { name: "Repeat verification" })
    assert.equal(
      await repeatDialog.getByRole("link", { name: /private patch tested on/ }).getAttribute("href"),
      "#projects/" + trial.id,
    )
    await repeatDialog.getByRole("button", { name: "Cancel" }).click()
    git(dir, "commit", "-qm", "Later commit", "--allow-empty")
    const next = await retry(original, "HEAD", undefined, true)
    await page.reload()
    await page.evaluate(axe.source)
    const revised = page.getByRole("link", { name: /Latest linked request/ })
    assert.equal(await revised.getAttribute("href"), "#projects/" + next.id)
    assert.equal(await tested.count(), 0)
    await page.getByRole("link", { name: /Inspect project work/ }).click()
    const open = page.getByRole("link", { name: "Open latest request" })
    await open.waitFor()
    assert.equal(await button("Update coverage").count(), 0)
    assert.equal(await button("Test a private fix").count(), 0)
    await open.click()
    await button("Recheck earlier patch").click()
    const preview = page.getByRole("region", { name: "Trial preview" })
    await preview.getByText("Earlier patch", { exact: false }).first().waitFor()
    assert.equal(recent(project).length, 3)
    await fits(page)
    await accessible(page)
    await button("Run trial").click()
    await page.waitForURL((u) => u.hash.startsWith("#projects/") && !u.hash.includes(next.id))
    const fresh = await wait(recent(project)[0]!.id)
    assert.equal(fresh.plan.trial?.id, next.id)
    assert.equal(fresh.plan.source.commit, next.plan.source.commit)
    assert.equal(fresh.plan.source.patch?.sha256, trial.plan.source.patch?.sha256)
    assert.equal(fresh.verdict, "pass")
    assert.deepEqual(errors, [])
  },
)
