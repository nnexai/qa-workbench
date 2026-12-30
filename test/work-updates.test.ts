import "./support.ts"
import { git, linux } from "./work-fixture.ts"
import { register } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { root } from "../src/local.ts"
import { execute } from "../src/verify/jobs.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { retry, submit } from "../src/work/dispatch.ts"
import { installProject, project } from "../src/work/projects.ts"
import { deleteWork, recent } from "../src/work/store.ts"
import { sweep } from "../src/work/sweep.ts"

const opts = { ...linux, timeout: 60000 }

function fixture(id: string, value = "yes") {
  const repo = register(id, value)
  const p = project(id)
  p.profile.defaults = ["file"]
  p.profile.changes = {
    tests: ["probe.mjs", "*.test.mjs"],
    suites: [{ check: "persist", tests: ["probe.mjs"], when: ["input"] }],
  }
  installProject(p, true)
  function add(name: string) {
    writeFileSync(join(repo.dir, name), "fixture")
    git(repo.dir, "add", name)
    git(repo.dir, "commit", "-qm", "add " + name)
    return git(repo.dir, "rev-parse", "HEAD")
  }
  const preview = () => sweep({ mode: "updates", projects: [id], plan: true }, false)
  const update = (expect?: string) => sweep({ mode: "updates", projects: [id], expect }, false)
  const defaults = (extra = {}) => submit({ project: id, ...extra }, undefined, true)
  return { ...repo, add, preview, update, defaults }
}

function cli(id: string, expected: number, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [join(root, "src/cli.ts"), "work", "sweep", "--mode", "updates", "--project", id, "--json", ...args],
    { encoding: "utf8", timeout: 30000 },
  )
  assert.equal(result.status, expected, result.stderr + result.stdout.slice(0, 1000))
  return JSON.parse(result.stdout) as Awaited<ReturnType<typeof sweep>>
}

test(
  "an empty tree diff advances a generic project while unmapped changes still need review",
  opts,
  async () => {
    const id = "metadata"
    const { base, dir, commit } = register(id)
    const baseline = await submit({ project: id }, undefined, true)
    assert.equal(baseline.verdict, "pass")
    git(dir, "commit", "--allow-empty", "-qm", "metadata only")
    const metadata = git(dir, "rev-parse", "HEAD")
    const run = cli(id, 0)
    assert.equal(run.plans[0]?.changes?.base, base)
    assert.equal(run.plans[0]?.changes?.files, 0)
    assert.equal(run.items[0]?.verdict, "pass")
    assert.equal(cli(id, 0).skipped[0]?.work, run.items[0]?.id)
    commit("yes ")
    const changed = cli(id, 3)
    assert.equal(changed.plans[0]?.changes?.base, metadata)
    assert.equal(changed.plans[0]?.changes?.files, 1)
    assert.equal(changed.items[0]?.verdict, "review")
  },
)

test("updates span a missed commit even after narrower green runs and a docs-only pass", opts, async () => {
  const id = "missed"
  const { base, commit, add, preview, update, defaults } = fixture(id)
  const initial = await defaults()
  assert.equal((await preview()).plans.length, 0)
  commit("no")
  await defaults()
  const docs = add("README")
  assert.equal((await defaults({ affected: true })).verdict, "pass")
  const before = recent(id).length
  const plan = await preview()
  assert.equal(recent(id).length, before)
  assert.deepEqual(plan.plans[0]?.anchor, { work: initial.id, commit: base })
  assert.equal(plan.plans[0]?.origin, "range")
  assert.equal(plan.plans[0]?.changes?.base, base)
  assert.equal(plan.plans[0]?.commit, docs)
  assert.deepEqual(plan.plans[0]?.changes?.added[0]?.files.examples, ["input"])
  assert.deepEqual(plan.plans[0]?.checks, ["persist", "file"])
  add("notes")
  await assert.rejects(update(plan.stamp), /sweep changed/)
  assert.equal(recent(id).length, before)
  const failed = cli(id, 1, "--expect", (await preview()).stamp)
  assert.equal(failed.items[0]?.verdict, "fail")
  const same = cli(id, 1)
  assert.equal(same.items.length, 0)
  assert.equal(same.held?.[0]?.work, failed.items[0]?.id)
  const fix = commit("yes")
  const next = await preview()
  assert.equal(next.plans[0]?.changes?.base, base)
  assert.deepEqual(next.plans[0]?.changes?.added, [])
  assert.deepEqual(next.plans[0]?.rechecks, ["persist"])
  assert.deepEqual(next.plans[0]?.checks, ["persist", "file"])
  const done = cli(id, 0)
  assert.equal(done.items[0]?.verdict, "pass")
  assert.equal(cli(id, 0).items.length, 0)
  add("more-notes")
  const fresh = await preview()
  assert.deepEqual(fresh.plans[0]?.anchor, { work: done.items[0]?.id, commit: fix })
  assert.deepEqual(fresh.plans[0]?.checks, ["file"])
})

test(
  "a coverage review survives a clean default board and does not rerun at the same tip",
  opts,
  async () => {
    const id = "outside"
    const { base, add, defaults } = fixture(id)
    await defaults()
    add("outside.test.mjs")
    const review = cli(id, 3)
    assert.equal(review.items[0]?.verdict, "review")
    assert.equal(review.status?.[0]?.verdict, "pass")
    await defaults()
    const same = cli(id, 3)
    assert.equal(same.items.length, 0)
    assert.equal(same.held?.[0]?.work, review.items[0]?.id)
    assert.deepEqual(same.held?.[0]?.changes?.tests.outside.examples, ["outside.test.mjs"])
    add("README")
    assert.equal((await defaults({ affected: true })).verdict, "pass")
    const next = cli(id, 0, "--plan")
    assert.equal(next.plans[0]?.changes?.base, base)
    assert.equal(next.plans[0]?.changes?.review, true)
    assert.equal(cli(id, 3).items[0]?.verdict, "review")
  },
)

test("a damaged or lost baseline and divergent history never imply whole-tree coverage", opts, async () => {
  const id = "orphan"
  const { base, dir, add, defaults, update, preview } = fixture(id)
  const initial = await defaults()
  add("intervening")
  await defaults()
  add("README")
  assert.equal((await update()).items[0]?.verdict, "pass")
  rmSync(evidenceDir(initial.id), { recursive: true })
  assert.equal((await preview()).plans.length, 0)
  assert.match(cli(id, 2).blocked[0]!.reason, /baseline evidence/)
  deleteWork(initial.id)
  assert.match((await preview()).blocked[0]!.reason, new RegExp(base))
  await defaults({ ref: base })
  assert.equal((await update()).items[0]?.verdict, "pass")
  git(dir, "checkout", "-q", "--detach", base)
  add("different")
  const fork = cli(id, 2)
  assert.equal(fork.items.length, 0)
  assert.match(fork.blocked[0]!.reason, /does not advance/)
})

test("a pinned retry can replace a damaged first-parent measurement", opts, async () => {
  const { add, defaults, preview } = fixture("recovered")
  add("notes")
  const first = await defaults({ affected: true })
  rmSync(evidenceDir(first.id), { recursive: true })
  assert.match((await preview()).blocked[0]!.reason, /baseline evidence/)
  const measured = await retry(first.id, undefined, undefined, true)
  assert.equal(measured.plan.changes?.from, "since")
  assert.equal((await preview()).skipped[0]?.work, measured.id)
})

test("the first plain pass cannot hide an explicit coverage review on the same commit", opts, async () => {
  const { base, add, defaults, preview, update } = fixture("same-tip")
  add("outside.test.mjs")
  await defaults()
  const measured = await defaults({ affected: true })
  assert.equal(measured.verdict, "review")
  assert.equal((await preview()).held?.[0]?.work, measured.id)
  add("README")
  const next = await preview()
  assert.equal(next.plans[0]?.changes?.base, base)
  assert.equal(next.plans[0]?.changes?.review, true)
  const reviewed = await update(next.stamp)
  assert.deepEqual(reviewed.blocked, [])
  assert.equal((await preview()).held?.[0]?.work, reviewed.items[0]?.id)
})

test(
  "a failed first observation keeps its checks without implicitly widening to the whole tree",
  opts,
  async () => {
    const { base, commit, preview, update } = fixture("first", "no")
    const p = project("first")
    p.profile.defaults = ["persist"]
    p.profile.changes!.suites.push({ check: "file", when: ["probe.mjs"] })
    installProject(p, true)
    const start = await preview()
    assert.equal(start.plans[0]?.origin, "baseline")
    assert.equal(start.plans[0]?.changes?.from, "initial")
    const failed = await update(start.stamp)
    assert.equal(failed.items[0]?.verdict, "fail")
    commit("yes")
    const fix = await preview()
    assert.equal(fix.plans[0]?.origin, "baseline")
    assert.equal(fix.plans[0]?.changes?.from, "since")
    assert.equal(fix.plans[0]?.changes?.base, base)
    assert.deepEqual(fix.plans[0]?.changes?.added, [])
    assert.deepEqual(fix.plans[0]?.checks, ["persist", "file"])
    assert.equal((await update(fix.stamp)).items[0]?.verdict, "pass")
    assert.equal((await preview()).plans.length, 0)
  },
)

test("an unresolved initial snapshot requires explicit whole-tree verification", opts, async () => {
  const { dir, commit, preview, update, defaults } = fixture("initial-review")
  const outside = join(dir, "outside.test.mjs")
  writeFileSync(outside, "// uncovered")
  git(dir, "add", ".")
  git(dir, "commit", "-q", "--amend", "--no-edit")
  assert.equal((await update()).items[0]?.verdict, "review")
  rmSync(outside)
  commit("yes ")
  const stopped = await preview()
  assert.equal(stopped.plans.length, 0)
  assert.match(stopped.blocked[0]!.reason, /initial snapshot/)
  const proof = await defaults({ since: ":empty" })
  assert.equal(proof.verdict, "pass")
  assert.equal((await preview()).skipped[0]?.work, proof.id)
})

test(
  "a complete unlinked challenge can establish progress while a missed fault still blocks",
  opts,
  async () => {
    const id = "qualified"
    const { base, commit } = register(id)
    const p = project(id)
    p.profile.controls = [
      {
        id: "deny",
        title: "Deny save",
        check: "persist",
        path: "input",
        before: "yes",
        after: "no",
        failure: "The reviewer <can> save",
      },
    ]
    p.profile.changes = { tests: ["probe.mjs"], suites: [{ check: "persist", tests: ["probe.mjs"] }] }
    installProject(p, true)
    const input = { format: "qa.verify/v1", projects: [{ project: id, challenge: true }] }
    const clean = await execute({ input })
    assert.equal(clean.result.ready, true)
    assert.equal(cli(id, 0).items.length, 0)
    commit("yes ")
    assert.equal(cli(id, 0, "--plan").plans[0]?.changes?.base, base)
    p.profile.controls[0]!.after = " yes"
    installProject(p, true)
    const missed = await execute({ input })
    assert.equal(missed.result.verdict, "review")
    const stopped = cli(id, 2)
    assert.equal(stopped.items.length, 0)
    assert.match(stopped.blocked[0]!.reason, /missed a deliberate fault/)
    p.profile.controls[0]!.after = "no"
    installProject(p, true)
    assert.equal((await execute({ input })).result.ready, true)
    assert.equal(cli(id, 0, "--plan").plans[0]?.changes?.base, base)
  },
)

test("a missing ticket proof stays in the updates preview after an independent pass", opts, async () => {
  const id = "unverified-ticket"
  register(id)
  const ticket = await submit(
    {
      project: id,
      criteria: [{ text: "A reviewer can save", checks: ["persist"] }],
    },
    undefined,
    true,
  )
  assert.equal(ticket.verdict, "pass")
  rmSync(evidenceDir(ticket.id), { recursive: true })
  const ordinary = await submit({ project: id }, undefined, true)
  assert.equal(ordinary.verdict, "pass")
  const preview = cli(id, 2, "--plan")
  assert.equal(preview.plans.length, 0)
  assert.deepEqual(
    preview.skipped.map((s) => s.work),
    [ordinary.id],
  )
  assert.equal(preview.held?.[0]?.origin, "request")
  assert.equal(preview.held?.[0]?.work, ticket.id)
  assert.equal(preview.held?.[0]?.verdict, "inconclusive")
  const same = cli(id, 2, "--expect", preview.stamp)
  assert.equal(same.status?.[0]?.verdict, "pass")
  assert.equal(same.remaining?.[0]?.id, ticket.id)
  assert.deepEqual(same.held, preview.held)
  assert.equal(same.items.length, 0)
})
