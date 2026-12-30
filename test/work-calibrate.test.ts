import "./support.ts"
import { measure } from "./work-records.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { init } from "../src/local.ts"
import { evidenceDir, workDir } from "../src/work/artifacts.ts"
import { calibrate } from "../src/work/calibrate.ts"
import { controlResult, demonstratedFault } from "../src/work/control-result.ts"
import { retry, submit } from "../src/work/dispatch.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { board } from "../src/work/insights.ts"
import { draft } from "../src/work/intake.ts"
import { inspectProject, installProject, planWork, project as registration } from "../src/work/projects.ts"
import { openRequests } from "../src/work/requests.ts"
import { receipt } from "../src/work/summary.ts"
import { deleteWork, enqueue, projectHistory, recent, stopWork, work } from "../src/work/store.ts"
import type { Control } from "../src/work/types.ts"

const wrong: Control = {
  id: "amount",
  check: "balances",
  title: "Increase the first amount",
  path: "values.mjs",
  before: "amount=10",
  after: "amount=11",
  failure: "correct amount",
}
const controls: Control[] = [
  wrong,
  {
    ...wrong,
    id: "miss",
    title: "Ignore stricter formatting",
    before: "currency='EUR'",
    after: "currency='€'",
  },
  { ...wrong, id: "another", title: "Change the second amount", before: "tax=2", after: "tax=3" },
  {
    ...wrong,
    id: "multiple",
    title: "Change both amounts",
    before: "amount=10,tax=2",
    after: "amount=11,tax=4",
  },
  { ...wrong, id: "obsolete", title: "An obsolete change", before: "doesNotExist" },
  { ...wrong, id: "renamed", title: "An obsolete test", failure: "retired assertion" },
]

function checkout(id: string, pinned: Control[] = [wrong], initial = 10) {
  init()
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "values.mjs"), "export const amount=" + initial + ",tax=2,currency='EUR'\n")
  writeFileSync(
    join(dir, "balances.test.mjs"),
    [
      'import {test} from "node:test"',
      'import assert from "node:assert/strict"',
      'import {amount,tax} from "./values.mjs"',
      'test("correct amount",()=>assert.equal(amount,10))',
      'test("correct tax",()=>assert.equal(tax,2))',
    ].join("\n"),
  )
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "Pin")
  const install = (controls: Control[], replace = false) =>
    installProject(
      inspectProject(dir, {
        id,
        profile: {
          format: "qa.project/v1",
          name: "Pricing",
          checks: [
            {
              id: "balances",
              report: "tap",
              title: "Correct invoice",
              command: ["node", "--test", "--test-reporter=tap"],
            },
          ],
          controls,
        },
      }).project,
      replace,
    )
  install(pinned)
  const status = () => board().projects.find((p) => p.id === id)!
  return { dir, install, status }
}

test("a calibration preview binds the revision and reports obsolete edits separately", gitOnly, async () => {
  const project = "preview-drift"
  const { dir } = checkout(project, [wrong, { ...wrong, id: "obsolete", before: "amount=42" }])
  const preview = () => calibrate({ project, plan: true })
  const before = await preview()
  assert.deepEqual(before.plans.map((p) => p.control.id), ["amount"])
  assert.deepEqual(before.blocked.map((b) => b.control), ["obsolete"])
  assert.equal((await preview()).stamp, before.stamp)
  git(dir, "commit", "--allow-empty", "-qm", "New revision")
  const after = await preview()
  assert.equal(before.plans[0]!.patch, after.plans[0]!.patch)
  assert.notEqual(before.stamp, after.stamp)
  writeFileSync(join(dir, "values.mjs"), "export const amount=42,tax=2,currency='EUR'\n")
  git(dir, "commit", "-qam", "Replace constant")
  const moved = await preview()
  assert.deepEqual(moved.plans.map((p) => p.control.id), ["obsolete"])
  assert.deepEqual(moved.blocked.map((b) => b.control), ["amount"])
  assert.deepEqual(recent(project), [])
})

test("a named fault needs the same suite on the passing reference", gitOnly, () => {
  const { dir } = checkout("reference-scope")
  const { check, failure, before, after } = wrong
  const attempt = (kind: "candidate" | "confirmation" | "reference") => measure(dir, check, kind, failure)
  const result = { id: check, outcome: "fail", confirmation: "reproduced", comparison: "regression" } as const
  const reference = attempt("reference")
  const path = join(dir, "values.mjs")
  const clean = readFileSync(path, "utf8")
  writeFileSync(path, clean.replace(before, after))
  const candidate = attempt("candidate")
  const confirmation = attempt("confirmation")
  assert(demonstratedFault(result, [candidate, confirmation, reference]))
  assert(!demonstratedFault(result, [candidate, reference]))
  writeFileSync(path, clean)
  const tests = join(dir, "balances.test.mjs")
  writeFileSync(tests, readFileSync(tests, "utf8").replace("correct tax", "different test"))
  const renamed = attempt("reference")
  assert.equal(renamed.tests?.expected, "pass")
  assert.equal(renamed.tests?.passed, reference.tests?.passed)
  assert(!demonstratedFault(result, [candidate, confirmation, renamed]))
})

test("a known fault needs just the expected regression twice and a passing original", linux, async () => {
  const project = "measure"
  const { dir, status } = checkout(project, controls)
  writeFileSync(join(dir, "values.mjs"), "private draft")
  const before = await calibrate({ project, plan: true })
  assert.equal(before.plans.length, 5)
  assert.equal(before.blocked.length, 1)
  assert.match(before.blocked[0]!.reason, /missing or ambiguous/)
  assert.equal(recent(project).length, 0)
  assert.doesNotMatch(JSON.stringify(before), /amount=11|values\.mjs|private draft/)
  const report = await calibrate({ project, expect: before.stamp })
  assert.equal(report.total, 6)
  assert.equal(report.caught, 1)
  assert.deepEqual(
    report.items.map((r) => r.calibration.state),
    ["caught", "missed", "different", "different", "inconclusive"],
  )
  assert.equal(readFileSync(join(dir, "values.mjs"), "utf8"), "private draft")
  const id = report.items[0]!.id
  const w = work(id)
  assert.equal(w.verdict, "fail")
  assert.equal(receipt(w).calibration?.state, "caught")
  assert.deepEqual(
    w.results[0]!.attempts.map((a) => [a.kind, a.tests?.expected]),
    [
      ["candidate", "fail"],
      ["confirmation", "fail"],
      ["reference", "pass"],
    ],
  )
  assert.equal(w.patchIntact, true)
  assert.throws(() => retry(id), /calibrate/)
  assert.equal(status().attempts, 0)
  assert.equal(status().verdict, "untested")
  assert.equal(status().controls[0]!.state, "caught")
  assert.equal(status().controls[4]!.state, "untested")
  assert.ok(!board().history.some((r) => r.project === project))
  assert.equal(recent(project).length, 5)
  assert.ok(recent(project).every((r) => r.control))
  const bundle = exportBundle(w, "evidence")
  assert.equal(verifyBundle(bundle).intact, true)
  const files = unzipSync(bundle)
  for (const name of ["brief.md", "index.html", "receipt.json"]) {
    const text = Buffer.from(files[name]!).toString()
    assert.match(text, /caught/)
    assert.match(text, /correct amount/)
    assert.doesNotMatch(text, /private draft|amount=11/)
  }
  for (const mutate of ["skipped", "incomplete", "different", "unstable", "unpaired", "missing"]) {
    const copy = structuredClone(w)
    const result = copy.results[0]!
    switch (mutate) {
      case "skipped":
        result.attempts[2]!.tests!.skipped = 1
        break
      case "incomplete":
        result.attempts[1]!.artifacts = []
        break
      case "different":
        result.attempts[1]!.tests!.namesHash = "new"
        break
      case "unstable":
        result.confirmation = "changed"
        break
      case "unpaired":
        copy.plan.reference!.commit = "wrong"
        break
      case "missing":
        result.attempts.pop()
        break
    }
    assert.equal(controlResult(copy)?.state, "inconclusive", mutate)
  }
  const ordinary = await submit({ project }, undefined, true)
  assert.equal(ordinary.verdict, "pass")
  assert.equal(status().verdict, "pass")
  assert.equal(status().attempts, 1)
  const rerun = await calibrate({ project, plan: true })
  assert.equal(rerun.plans.length, 4)
  assert.equal(rerun.retained[0]!.id, id)
  const again = await calibrate({ project, plan: true, again: true, controls: ["amount"] })
  assert.equal(again.plans.length, 1)
  assert.equal(again.retained.length, 0)
  assert.equal((await calibrate({ project, controls: ["amount"] })).items.length, 0)
  rmSync(evidenceDir(id), { recursive: true })
  assert.equal(status().controls[0]?.state, "inconclusive")
  assert.equal((await calibrate({ project, plan: true, controls: ["amount"] })).plans.length, 1)
  assert.equal(status().verdict, "pass")
})

test("a stale calibration cannot silently change the commit, test, patch, or evidence", linux, async () => {
  const project = "reliable"
  const { dir, install, status } = checkout(project)
  const plan = await calibrate({ project, plan: true })
  git(dir, "commit", "--allow-empty", "-qm", "Move")
  await assert.rejects(calibrate({ project, expect: plan.stamp }), /changed/)
  assert.equal(recent(project).length, 0)
  const result = await calibrate({ project })
  const id = result.items[0]!.id
  assert.equal(result.caught, 1)
  const replacement = { ...wrong, after: "amount=9" }
  install([replacement], true)
  assert.equal(status().controls[0]!.state, "untested")
  const next = await calibrate({ project, plan: true })
  assert.equal(next.retained.length, 0)
  install([wrong], true)
  await assert.rejects(calibrate({ project, expect: next.stamp }), /changed/)
  assert.equal(status().controls[0]!.state, "caught")
  const db = new DatabaseSync(join(workDir, "queue.sqlite"))
  try {
    db.prepare("DELETE FROM patches WHERE id=?").run(id)
  } finally {
    db.close()
  }
  assert.equal(status().controls[0]!.state, "inconclusive")
  assert.equal((await calibrate({ project, plan: true })).plans.length, 1)
  deleteWork(id)
  assert.equal(status().controls[0]!.state, "untested")
  assert.equal(status().controls[0]!.work, undefined)
})

test("calibration rechecks retained evidence after waiting without repeating earlier trials", linux, async () => {
  const project = "keep-proof"
  const lost = { ...wrong, id: "lost", after: "amount=9" }
  const fresh = { ...wrong, id: "fresh", after: "amount=12" }
  checkout(project, [wrong, lost, fresh])
  const before = await calibrate({ project, controls: [wrong.id, lost.id] })
  assert.equal(before.caught, 2)
  const removed = before.items[0]!.id
  const damaged = before.items[1]!.id

  const pending = calibrate({ project })
  deleteWork(removed)
  rmSync(evidenceDir(damaged), { recursive: true })
  const result = await pending
  assert.equal(result.total, 3)
  assert.equal(result.caught, 1)
  assert.deepEqual(result.retained, [])
  assert.deepEqual(result.items.map((w) => w.calibration.id), [fresh.id])
  assert.equal(result.blocked.length, 2)
  assert.match(result.blocked.find((b) => b.work === removed)!.reason, /not found/)
  assert.match(result.blocked.find((b) => b.work === damaged)!.reason, /missing evidence/)
  assert.deepEqual(recent(project).map((w) => w.id), [result.items[0]!.id, damaged])
})

test("foreground calibration notices a changed commit or fault while retaining pinned proof", linux, async () => {
  const project = "moving-control"
  const next = { ...wrong, id: "next", after: "amount=9" }
  const { dir, install, status } = checkout(project, [wrong, next])
  const first = await calibrate({ project, controls: [wrong.id] })
  const pending = calibrate({ project })
  git(dir, "commit", "--allow-empty", "-qm", "Advance while queued")
  const moved = await pending
  assert.equal(moved.caught, 0)
  assert.equal(moved.total, 2)
  assert.equal(moved.blocked.length, 2)
  assert.ok(moved.blocked.some((b) => b.work === first.items[0]!.id))
  for (const b of moved.blocked) {
    assert.match(b.reason, /changed during calibration/)
    assert.equal(controlResult(work(b.work!))?.state, "caught")
  }
  assert.ok(status().controls.every((c) => c.state === "untested"))

  const changing = calibrate({ project, controls: [wrong.id] })
  install([{ ...wrong, after: "amount=12" }, next], true)
  const replaced = await changing
  assert.equal(replaced.caught, 0)
  assert.equal(replaced.total, 1)
  assert.match(replaced.blocked[0]!.reason, /changed during calibration/)
  assert.equal(controlResult(work(replaced.blocked[0]!.work!))?.state, "caught")
  assert.equal(status().controls[0]!.state, "untested")
  assert.equal(recent(project).length, 3)
})

test("calibration only uses registered faults and never borrows a broken reference", linux, async () => {
  const project = "red"
  checkout(project, [{ ...wrong, before: "amount=8" }], 8)
  for (const extra of [
    { controls: [] },
    { controls: ["amount", "amount"] },
    { path: "/tmp/other" },
    { after: "//" },
    { controls: [wrong] },
    { patch: "input" },
    { ref: "test" },
    { plan: true, expect: "1".repeat(64) },
  ]) {
    await assert.rejects(calibrate({ project, ...extra }))
  }
  await assert.rejects(calibrate({ controls: ["amount"] }), /Choose a project/)
  const missing = await calibrate({ project, controls: ["unknown"] })
  assert.match(missing.blocked[0]!.reason, /registered/)
  assert.equal(recent(project).length, 0)
  const other = enqueue(planWork({ project }))
  assert.match((await calibrate({ project })).blocked[0]!.reason, /pending/)
  stopWork(other.id)
  const report = await calibrate({ project })
  assert.equal(report.items[0]!.calibration.state, "inconclusive")
  assert.match(report.items[0]!.calibration.reason, /unchanged/)
  assert.equal(report.caught, 0)
})

test("a missed calibration holds title and learned links without reopening an ordinary request", linux, async () => {
  const project = "independent-control"
  const miss = controls[1]!
  checkout(project, [miss, wrong])
  const p = registration(project)
  p.profile.checks[0]!.cases = [{ id: "amount", title: "Invoice amount", test: "correct amount" }]
  p.profile.checks.push({
    id: "file", report: "exit", timeout: 10, title: "Source present", command: ["test", "-f", "values.mjs"],
  })
  installProject(p, true)
  const brief = "# Invoice\n- Check line items\n- Keep the source"
  const hints = (text: string) => draft({ project, brief: text }).mappings
  const pass = await submit({
    project, brief,
    criteria: [
      { text: "Check line items", checks: ["balances/amount"] },
      { text: "Keep the source", checks: ["file"] },
    ],
  }, undefined, true)
  assert.equal(pass.verdict, "pass")
  assert.equal(hints("Invoice amount")[0]!.basis, "title")
  assert.deepEqual(hints(brief).map((m) => m.basis), ["previous", "previous"])

  const trial = (await calibrate({ project, controls: [miss.id] })).items[0]!
  assert.equal(trial.calibration.state, "missed")
  assert.equal(work(pass.id).verdict, "pass")
  assert.deepEqual(openRequests(project), [])
  assert.deepEqual(hints(brief).map((m) => m.basis), ["unmapped", "previous"])
  assert.equal(hints("Correct invoice")[0]!.basis, "unmapped")
  assert.equal(hints("Source present")[0]!.basis, "title")
  assert.equal(hints("Invoice amount")[0]!.checks, undefined)
  const explicit = hints("[balances/amount] Require this case")[0]!
  assert.equal(explicit.basis, "explicit")
  assert.deepEqual(explicit.checks, ["balances/amount"])
  assert.equal(explicit.challenge?.view, "#projects/" + trial.id)
  assert.equal(explicit.challenge?.control, miss.id)
  assert.equal(explicit.challenge?.repeat, "qa work calibrate independent-control --controls miss --again")
  assert.match(explicit.challenge!.reason, /missed a deliberate fault/)
  // A catch of a different control on this same check is not sufficient.
  assert.equal((await calibrate({ project, controls: [wrong.id] })).caught, 1)
  assert.equal(hints("Correct invoice")[0]!.basis, "unmapped")
  const inferred = draft({ project, brief: "Correct invoice" })
  assert.equal((await submit(inferred.order, undefined, true)).verdict, "inconclusive")
})

test("calibration recovery requires retained proof between the miss and the requested ref", {
  ...linux, timeout: 60_000,
}, async () => {
  const project = "control-path"
  const { dir, status } = checkout(project)
  const path = join(dir, "balances.test.mjs")
  const strong = readFileSync(path, "utf8")
  const base = git(dir, "rev-parse", "HEAD")
  const review = (ref?: string) => draft({ project, brief: "Correct invoice" }, ref).mappings[0]!
  const trial = async (state: string) => {
    const item = (await calibrate({ project, again: true })).items[0]!
    assert.equal(item.calibration.state, state)
    return item
  }
  writeFileSync(path, strong.replace("equal(amount,10)", "equal(tax,2)"))
  git(dir, "commit", "-qam", "Losing the original assertion")
  const missed = await trial("missed")
  git(dir, "checkout", "-q", "--detach", base)
  await trial("caught")
  assert.equal(review().basis, "unmapped")
  git(dir, "checkout", "-qb", "sibling")
  git(dir, "commit", "--allow-empty", "-qm", "Another branch")
  const sibling = await trial("caught")
  assert.equal(review().basis, "unmapped")
  assert.equal(review().challenge?.repeat, undefined)
  assert.match(review().challenge!.reason, /revision containing/)
  git(dir, "checkout", "-q", "--detach", missed.commit)
  writeFileSync(path, strong)
  git(dir, "commit", "-qam", "Restore the assertion")
  const fixed = await trial("caught")
  git(dir, "commit", "--allow-empty", "-qm", "A later revision")
  assert.equal(review().basis, "title")
  assert.equal(review(missed.commit).basis, "unmapped")
  assert.equal(draft({ project, brief: "Correct invoice" }, missed.commit).order.ref, missed.commit)
  assert.equal(review(sibling.commit).basis, "unmapped")

  rmSync(evidenceDir(fixed.id), { recursive: true })
  assert.equal(review().basis, "unmapped")
  const second = await trial("caught")
  assert.equal(review().basis, "title")
  deleteWork(second.id)
  assert.equal(review().basis, "unmapped")
  deleteWork(missed.id)
  const marker = projectHistory(project, true).find((w) => w.id === missed.id)!
  assert.equal(marker.withdrawnControl?.id, wrong.id)
  assert.deepEqual(marker.results, [])
  assert.doesNotMatch(JSON.stringify(marker), /values\.mjs|amount=11|correct amount|Increase the first amount/)
  deleteWork(fixed.id)
  assert.equal(review().challenge?.view, undefined)
  assert.match(review().challenge!.reason, /removed/)
  assert.equal(status().problem, undefined)
  assert.deepEqual(openRequests(project), [])
  await trial("caught")
  assert.equal(review().basis, "title")
})

test("a changed control cannot borrow a different catch or erase a prior calibration warning", linux, async () => {
  const project = "changed-fault"
  const miss = controls[1]!
  const { install } = checkout(project, [miss])
  const title = () => draft({ project, brief: "Correct invoice" }).mappings[0]!
  const old = (await calibrate({ project })).items[0]!
  assert.equal(old.calibration.state, "missed")
  rmSync(evidenceDir(old.id), { recursive: true })
  assert.equal(title().basis, "unmapped")
  install([wrong], true)
  assert.equal((await calibrate({ project })).caught, 1)
  assert.equal(title().basis, "unmapped")
  assert.equal(title().challenge?.repeat, undefined)
  const replacement = { ...wrong, id: miss.id }
  install([replacement], true)
  assert.equal(title().basis, "unmapped")
  assert.equal((await calibrate({ project })).caught, 1)
  assert.equal(title().basis, "title")
  install([{ ...replacement, after: "amount=12" }], true)
  assert.equal(title().basis, "unmapped")
  assert.equal((await calibrate({ project })).caught, 1)
  assert.equal(title().basis, "title")
})


test("an inconclusive control creates no hold but a repeatably different failure does", linux, async () => {
  const project = "wrong-detection"
  const another = controls[2]!
  const retired = controls[5]!
  checkout(project, [another, retired])
  const title = () => draft({ project, brief: "Correct invoice" }).mappings[0]!
  const run = async (id: string) => (await calibrate({ project, controls: [id] })).items[0]!.calibration.state
  assert.equal(await run(retired.id), "inconclusive")
  assert.equal(title().basis, "title")
  assert.equal(await run(another.id), "different")
  assert.equal(title().basis, "unmapped")
  assert.match(title().challenge!.reason, /expected failure/)
})
