import { temp } from "./support.ts"
import { git, gitOnly, linux } from "./work-fixture.ts"
import { register, cli } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { verifyPackage } from "../src/verify/bundle.ts"
import { execute, prepareJob } from "../src/verify/jobs.ts"
import { checkedResult } from "../src/verify/result.ts"
import { inconsistent } from "../src/work/consistency.ts"
import { retry } from "../src/work/dispatch.ts"
import { changedFiles } from "../src/work/git.ts"
import { installProject, project, prepareWork, planWork } from "../src/work/projects.ts"
import { openRequests, revise } from "../src/work/requests.ts"
import { recent, work } from "../src/work/store.ts"

function fixture(id: string) {
  const source = register(id)
  const p = project(id)
  p.profile.changes = {
    tests: ["probe.mjs", "**/*.test.mjs"],
    suites: [
      { check: "persist", tests: ["probe.mjs"], partial: ["filtered.test.mjs"] },
      { check: "file", when: ["input", "migrations/**/*.sql"], requires: ["input"] },
    ],
    attention: [{ when: ["native/*"], reason: "Inspect on the device." }],
  }
  installProject(p, true)
  function add(name: string, content = "x") {
    writeFileSync(join(source.dir, name), content)
    git(source.dir, "add", "--", name)
    git(source.dir, "commit", "-qm", "add")
    return git(source.dir, "rev-parse", "HEAD")
  }
  return { ...source, add }
}

test("change selection is explicit, additive and never a criterion assignment", gitOnly, () => {
  const id = "routes"
  const { dir, base, commit, add } = fixture(id)
  const order = { project: id, affected: true }
  const before = git(dir, "status", "--porcelain")
  const initial = planWork(order)
  assert.equal(initial.changes?.from, "initial")
  assert.deepEqual(initial.changes?.tests.selected.examples, ["probe.mjs"])
  assert.deepEqual(
    initial.changes?.added.map((g) => g.check),
    ["file"],
  )
  assert.equal(git(dir, "status", "--porcelain"), before)
  const next = commit("no")
  add("notes")
  assert.equal(planWork({ project: id }).changes, undefined)
  assert.deepEqual(
    planWork(order).checks.map((c) => c.id),
    ["persist"],
  )
  const plan = planWork({ ...order, since: base, criteria: [{ text: "I can save a draft" }] })
  assert.equal(plan.reference, undefined)
  assert.deepEqual(
    plan.changes?.added.map((g) => g.check),
    ["file"],
  )
  assert.deepEqual(plan.gaps, ["I can save a draft"])
  assert.deepEqual(plan.changes?.added[0]?.files.examples, ["input"])
  assert.equal(planWork({ ...order, against: base }).changes?.from, "reference")
  assert.equal(planWork({ ...order, against: base, since: next }).changes?.files, 1)
  assert.equal(planWork({ ...order, checks: ["file"], since: base }).checks.length, 1)
  assert.throws(() => planWork({ ...order, since: "no-such-ref" }))
  assert.equal(planWork({ ...order, since: "HEAD" }).changes?.files, 0)
})

test(
  "real tracked and supplied patches use the private Git tree without adding files to a checkout",
  gitOnly,
  () => {
    const id = "routes-patch"
    const { dir, base } = fixture(id)
    writeFileSync(join(dir, "input"), "no\n")
    writeFileSync(join(dir, "untracked.test.mjs"), "do not include")
    const state = git(dir, "status", "--porcelain")
    const order = { project: id }
    const tracked = prepareWork(order, "tracked")
    assert.equal(tracked.plan.changes?.base, base)
    assert.equal(tracked.plan.changes?.files, 1)
    assert.equal(tracked.plan.changes?.from, "patch")
    assert.deepEqual(
      tracked.plan.changes?.added.map((g) => g.check),
      ["file"],
    )
    assert.equal(tracked.plan.reference?.commit, base)
    assert.equal(prepareWork({ ...order, checks: ["persist"] }, "tracked").plan.changes, undefined)
    assert.deepEqual(
      prepareWork({ ...order, checks: ["persist"], affected: true }, "tracked").plan.changes,
      tracked.plan.changes,
    )
    assert.throws(() => prepareWork({ ...order, since: base }, "tracked"), /base commit/)
    const bytes = Buffer.from("--- /dev/null\n+++ b/new.test.mjs\n@@ -0,0 +1 @@\n+test\n")
    const trial = prepareWork(order, { origin: "file", bytes })
    assert.deepEqual(trial.plan.changes?.tests.outside.examples, ["new.test.mjs"])
    assert.equal(trial.plan.changes?.review, true)
    assert.equal(git(dir, "status", "--porcelain"), state)
  },
)

test(
  "renames retain both paths, changed names are bounded and ambiguous names never disappear silently",
  gitOnly,
  () => {
    const id = "routes-rename"
    const { dir, add } = fixture(id)
    const first = add("filtered.test.mjs")
    const order = { project: id, affected: true }
    assert.equal(planWork(order).changes?.tests.partial.count, 1)
    git(dir, "mv", "filtered.test.mjs", "<not markup>.test.mjs")
    git(dir, "commit", "-qm", "rename test")
    const renamed = planWork(order)
    assert.deepEqual(renamed.changes?.tests.removed.examples, ["filtered.test.mjs"])
    assert.deepEqual(renamed.changes?.tests.outside.examples, ["<not markup>.test.mjs"])
    assert.equal(renamed.changes?.review, true)
    rmSync(join(dir, "input"))
    git(dir, "add", "-u")
    for (let i = 0; i < 11; i++) writeFileSync(join(dir, i + ".test.mjs"), "x")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "remove the prerequisite")
    const batch = planWork({ ...order, since: first })
    assert.equal(batch.changes?.tests.outside.count, 12)
    assert.equal(batch.changes?.tests.outside.examples.length, 8)
    assert.equal(batch.changes?.added.length, 0)
    assert.match(batch.changes?.attention[0]?.reason ?? "", /without input/)
    const bad = add("bad\nfile.test.mjs")
    assert.throws(() => changedFiles(dir, bad, first), /filename/)
  },
)

test(
  "a missing profile rule is an explicit review. A changed ref invalidates a preview without running anything",
  gitOnly,
  async () => {
    const id = "routes-generic"
    const { dir, base, commit } = register(id)
    git(dir, "branch", "earlier", base)
    const newHead = commit("no")
    const spec = { input: { format: "qa.verify/v1", projects: [{ project: id, since: "earlier" }] } }
    const preview = await prepareJob(spec)
    const s = preview.subjects[0]!
    assert.ok(s.kind === "project" && "plan" in s)
    assert.equal(s.plan.changes?.review, true)
    assert.match(s.plan.changes?.attention[0]!.reason ?? "", /does not declare/)
    git(dir, "branch", "-f", "earlier", newHead)
    await assert.rejects(execute({ ...spec, expect: preview.stamp }), /changed/)
    assert.equal(recent(id).length, 0)
  },
)

test(
  "passing checks leave uncovered files open on a repeat, at the work desk and in the audited ZIP",
  { ...linux, timeout: 60000 },
  async () => {
    const id = "routes-hold"
    const { base, add, dir } = fixture(id)
    add("<unclaimed>.test.mjs")
    const brief = join(temp, "todo-changes.md")
    writeFileSync(brief, "- [persist] A reviewer can save\n")
    const args = [id, "--since", "HEAD~1", "--requirement", brief]
    const preview = cli([...args, "--plan"], 3)
    const out = join(temp, "change-report.zip")
    const run = cli([...args, "--expect", preview.stamp, "--out", out], 3)
    const item = run.items[0]
    assert.equal(item.rows[0].status, "pass")
    assert.equal(item.verdict, "review")
    assert.equal(item.changes.base, base)
    assert.equal(run.ready, false)
    assert.equal(work(item.work).plan.changes?.review, true)
    assert.equal(openRequests(id)[0]?.action, "review")
    const raw = readFileSync(out)
    const audit = verifyPackage(raw)
    assert.equal(audit.intact, true, JSON.stringify(audit))
    assert.equal(audit.ready, false)
    const files = unzipSync(raw)
    for (const name of ["index.html", "proof/01/index.html"]) {
      const html = Buffer.from(files[name]!).toString()
      assert.match(html, /&lt;unclaimed&gt;/)
      assert.doesNotMatch(html, /<unclaimed>/)
    }
    const broken = structuredClone(run)
    broken.items[0].changes.review = false
    assert.throws(() => checkedResult(broken))
    const clean = cli(["--result", run.id], 3)
    assert.deepEqual(clean.items[0].changes, item.changes)
    add("manual.md")
    const repeated = cli(["--repeat", run.id, "--plan"], 3)
    assert.equal(repeated.subjects[0].plan.changes.base, base)
    assert.equal(repeated.subjects[0].plan.changes.tests.outside.count, 1)
    assert.equal(repeated.subjects[0].plan.changes.files, 2)
    const revised = revise(item.work, {
      ref: "HEAD",
      criteria: item.criteria.map(({ text, checks }: { text: string; checks: string[] }) => ({
        text,
        checks,
      })),
    })
    assert.equal(planWork(revised.order).changes?.base, base)
    assert.equal((await retry(item.work, "HEAD", undefined, true)).verdict, "review")
    assert.equal(git(dir, "status", "--porcelain"), "")
  },
)

test(
  "an initial snapshot stays in scope. Added suites have to run and the evidence must agree",
  { ...linux, timeout: 60000 },
  async () => {
    const id = "routes-first"
    const { add } = fixture(id)
    const { result } = await execute({
      input: { format: "qa.verify/v1", projects: [{ project: id, affected: true }] },
    })
    const item = result.items[0]!
    assert.equal(result.ready, true, JSON.stringify(item))
    assert.deepEqual(
      item.rows.map((r) => r.id),
      ["persist", "file"],
    )
    assert.equal(item.changes?.from, "initial")
    const broken = structuredClone(result)
    broken.items[0]!.changes!.added[0]!.check = "bogus"
    assert.throws(() => checkedResult(broken))
    const prior = work(item.work!)
    prior.plan.changes!.added[0]!.check = "bogus"
    assert.deepEqual(inconsistent(prior), ["selection"])
    add("another-file")
    const repeat = await prepareJob({ repeat: result.id })
    const s = repeat.subjects[0]!
    assert.ok(s.kind === "project" && "plan" in s)
    assert.equal(s.plan.changes?.from, "snapshot")
    assert.equal(s.plan.changes?.tests.selected.count, 1)
    assert.equal(s.plan.changes?.files, 3)
    assert.deepEqual(
      s.plan.checks.map((c) => c.id),
      ["persist", "file"],
    )
  },
)
