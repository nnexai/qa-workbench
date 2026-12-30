import { temp } from "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { init } from "../src/local.ts"
import { auditEvidence, evidence, workDir } from "../src/work/artifacts.ts"
import { retry, submit, wait } from "../src/work/dispatch.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { patchLimit } from "../src/work/git.ts"
import { board } from "../src/work/insights.ts"
import { hash, inspectProject, installProject, prepareWork, project } from "../src/work/projects.ts"
import { deleteWork, enqueue, patchFor, recent, work } from "../src/work/store.ts"

init()
function fixture(id: string) {
  const dir = directory()
  git(dir, "init", "-q")
  writeFileSync(join(dir, "task"), "unfinished\n")
  writeFileSync(
    join(dir, "case.py"),
    [
      "from pathlib import Path",
      "import unittest",
      "class Feature(unittest.TestCase):",
      "  def test_done(self):",
      "    self.assertFalse(Path('untracked').exists())",
      "    self.assertEqual(Path('task').read_text(), 'done\\n')",
      "    self.assertEqual(Path('staged').read_text(), 'submitted\\n')",
    ].join("\n"),
  )
  git(dir, "add", ".")
  git(dir, "commit", "-qm", "red")
  const base = git(dir, "rev-parse", "HEAD")
  const profile = {
    format: "qa.project/v1",
    name: "Trial",
    checks: [
      {
        id: "feature",
        title: "Complete a task",
        report: "unittest",
        command: ["python3", "-m", "unittest", "-v", "case"],
      },
    ],
  }
  installProject(inspectProject(dir, { id, profile }).project)
  writeFileSync(join(dir, "staged"), "submitted\n")
  git(dir, "add", "staged")
  writeFileSync(join(dir, "task"), "done\n")
  writeFileSync(join(dir, "untracked"), "private-untracked-sentinel")
  return { dir, base }
}

test("retries keep the measured command even if an installed check reuses its name", linux, async () => {
  const id = "scope"
  fixture(id)
  const original = project(id)
  const order = { project: id, criteria: [{ text: "The task is done", checks: ["feature"] }] }
  const base = await submit(order, undefined, true)
  const trial = await submit(order, undefined, true, "tracked")
  const unassigned = await submit({ project: id }, undefined, true)
  assert.equal(base.verdict, "fail")
  assert.equal(trial.verdict, "pass")
  const changed = structuredClone(original)
  changed.profile.checks[0]!.command.push("-k", "different")
  installProject(changed, true)
  for (const w of [trial, base, unassigned])
    await assert.rejects(retry(w.id), /profile changed.*fresh assignments/)
  assert.equal(recent(id).length, 3)
  original.profile.controls = [
    {
      id: "miss",
      check: "feature",
      title: "Keep it open",
      path: "task",
      before: "done",
      after: "open",
      failure: "test_done",
    },
  ]
  installProject(original, true)
  const repeated = await retry(trial.id, undefined, undefined, true)
  assert.equal(repeated.verdict, "pass")
  assert.equal(repeated.plan.profile, trial.plan.profile)
  assert.deepEqual(repeated.plan.source.patch, trial.plan.source.patch)
})

test(
  "tracked edits are frozen before execution, compare with the original commit and never sign it off",
  linux,
  async () => {
    const project = "trial"
    const { dir, base } = fixture(project)
    const red = await submit({ project }, undefined, true)
    assert.equal(red.verdict, "fail")
    const index = readFileSync(join(dir, ".git/index"))
    const files = readdirSync(join(dir, ".git/objects"), { recursive: true }).sort()
    const ref = git(dir, "rev-parse", "HEAD")
    const order = { project, key: "patch-one" }
    const { plan, input } = prepareWork(order, "tracked")
    assert.equal(plan.source.commit, base)
    assert.equal(plan.source.patch?.files, 2)
    assert.equal(plan.source.patch?.sha256, hash(input!.bytes))
    assert.equal(plan.reference?.commit, base)
    assert.equal(plan.reference?.patch, undefined)
    assert.equal(JSON.stringify(plan).includes("submitted"), false)
    assert.equal(input!.bytes.toString().includes("private-untracked-sentinel"), false)
    assert.throws(() => enqueue(plan), /patch changed/)
    assert.equal(recent(project).length, 1)
    const w = enqueue(plan, undefined, false, input!.bytes)
    writeFileSync(join(dir, "task"), "changed after enqueue\n")
    const trial = await wait(w.id)
    assert.equal(trial.verdict, "pass")
    assert.equal(trial.results[0]!.comparison, "improved")
    assert.equal(auditEvidence(trial).intact, true)
    const [candidate, reference] = trial.results[0]!.attempts
    assert.deepEqual(JSON.parse(evidence(w.id, candidate!, 0).toString()).patch, plan.source.patch)
    assert.equal(JSON.parse(evidence(w.id, reference!, 0).toString()).patch, undefined)
    const status = board().projects.find((p) => p.id === project)!
    assert.equal(status.verdict, "fail")
    assert.equal(status.checks[0]!.work, red.id)
    assert.equal(status.checks[0]!.lesson?.kind, "reproduced")
    const bundle = exportBundle(trial)
    assert.equal(verifyBundle(bundle).intact, true)
    assert.ok(!bundle.includes(input!.bytes))
    const zip = unzipSync(bundle)
    for (const name of ["brief.md", "receipt.json", "index.html"]) {
      assert.ok(Buffer.from(zip[name]!).includes(plan.source.patch!.sha256))
      assert.ok(!Buffer.from(zip[name]!).includes("Only committed files were tested"))
    }
    assert.deepEqual(patchFor(trial), input)
    const again = await retry(trial.id, undefined, undefined, true)
    assert.equal(again.previous, w.id)
    assert.equal(again.verdict, "pass")
    assert.deepEqual(again.plan.source.patch, plan.source.patch)
    assert.deepEqual(readFileSync(join(dir, ".git/index")), index)
    assert.deepEqual(readdirSync(join(dir, ".git/objects"), { recursive: true }).sort(), files)
    assert.equal(git(dir, "rev-parse", "HEAD"), ref)
    assert.equal(readFileSync(join(dir, "task"), "utf8"), "changed after enqueue\n")
    assert.equal(readFileSync(join(dir, "staged"), "utf8"), "submitted\n")
    assert.equal(readFileSync(join(dir, "untracked"), "utf8"), "private-untracked-sentinel")
    await assert.rejects(submit(order), /different work order/)
    await assert.rejects(submit(order, undefined, true, "tracked"), /different work order/)
    deleteWork(w.id)
    assert.throws(() => patchFor(trial), /unavailable/)
    assert.deepEqual(patchFor(again), input)
    assert.equal(auditEvidence(work(again.id)).patchIntact, true)
    const db = new DatabaseSync(join(workDir, "queue.sqlite"))
    try {
      db.prepare("DELETE FROM patches WHERE id=?").run(again.id)
    } finally {
      db.close()
    }
    const retained = work(again.id)
    assert.equal(retained.verdict, "pass")
    assert.equal(retained.patchIntact, false)
    assert.equal(auditEvidence(retained).intact, false)
    assert.deepEqual(auditEvidence(retained).damaged, ["stored patch"])
    assert.throws(() => exportBundle(retained))
    assert.throws(() => retry(retained.id), /unavailable/)
  },
)

test("a modified patch payload stops before any check starts", gitOnly, async () => {
  const project = "corrupt-patch"
  fixture(project)
  const { plan, input } = prepareWork({ project }, "tracked")
  const w = enqueue(plan, undefined, false, input!.bytes)
  const db = new DatabaseSync(join(workDir, "queue.sqlite"))
  try {
    db.prepare("UPDATE patches SET bytes=? WHERE id=?").run(Buffer.alloc(input!.bytes.length), w.id)
  } finally {
    db.close()
  }
  const invalid = await wait(w.id)
  assert.equal(invalid.verdict, "inconclusive")
  assert.match(invalid.error!, /original patch/)
  assert.equal(work(w.id).results.length, 0)
})

test("invalid, ambiguous, binary or outside changes cannot write files or create work", gitOnly, () => {
  const project = "reject-patch"
  const { dir } = fixture(project)
  const order = { project }
  const input = (bytes: string | Buffer) => ({ origin: "file" as const, bytes: Buffer.from(bytes) })
  const check = (v: string | Buffer) => prepareWork(order, input(v))
  assert.throws(() => check(""), /No changes/)
  assert.throws(() => check("nonsense"), /cleanly/)
  assert.throws(() => check("a\0b"), /text patch/)
  assert.throws(() => check(Buffer.alloc(patchLimit + 1, 65)), /text patch/)
  assert.throws(() => check("--- /dev/null\n+++ b/../escaped\n@@ -0,0 +1 @@\n+data\n"), /cleanly/)
  assert.equal(existsSync(join(temp, "escaped")), false)
  assert.throws(() => prepareWork({ ...order, against: "HEAD" }, "tracked"), /Omit --against/)
  git(dir, "add", "task")
  git(dir, "commit", "-qm", "green")
  assert.throws(() => prepareWork({ ...order, ref: "HEAD~1" }, "tracked"), /checked-out commit/)
  assert.throws(() => prepareWork(order, "tracked"), /No changes/)
  assert.equal(recent(project).length, 0)
})
