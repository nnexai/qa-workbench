import "./support.ts"
import { directory, git, gitOnly, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { init } from "../src/local.ts"
import { auditEvidence, evidence } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { projectDoctor } from "../src/work/doctor.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { source, trackedPatch } from "../src/work/git.ts"
import { inspectProject, installProject, planWork, prepareWork } from "../src/work/projects.ts"
import { recent } from "../src/work/store.ts"
import type { Work } from "../src/work/types.ts"

init()
function fixture(id: string, marker = "pyproject.toml") {
  const dir = directory()
  git(dir, "init", "-q")
  function put(path: string, text = "") {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  put(marker)
  put("pricing.py", "def fee(total): return 0 if total >= 50 else 499\n")
  function probe(path: string, expected = 0) {
    put(
      path,
      `import unittest
from pathlib import Path
from pricing import fee

class Shipping(unittest.TestCase):
    def test_boundary(self):
        """Check the fee exactly at the threshold."""
        Path(__file__ + ".ran").touch(exist_ok=False)
        self.assertEqual(fee(50), ${expected})
`,
    )
  }
  function commit() {
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "test layout")
    return git(dir, "rev-parse", "HEAD")
  }
  const inspect = () => inspectProject(dir, { id }).project
  return { dir, put, probe, commit, inspect }
}

function log(w: Work, index: number) {
  const a = w.results[index]!.attempts[0]!
  return evidence(
    w.id,
    a,
    a.artifacts.findIndex((f) => f.name === "stderr.log"),
  ).toString()
}

test(
  "unittest enters a non-package tests directory and discovers nested packages exactly once",
  linux,
  async () => {
    const project = "python-basic"
    const { dir, put, probe, commit, inspect } = fixture(project)
    probe("tests/test_price.py")
    put("tests/rules/__init__.py")
    probe("tests/rules/test_price.py")
    commit()
    const p = inspect()
    assert.equal(p.detectedUnittest, true)
    const fault = {
      id: "boundary",
      title: "Exclude the boundary",
      check: "test",
      path: "pricing.py",
      before: ">= 50",
      after: "> 50",
      failure: "test_boundary (test_price.Shipping.test_boundary)",
    }
    const customized = (controls: unknown) => inspectProject(dir, { id: project, controls }).project
    const proposed = customized([fault])
    assert.equal(proposed.detectedUnittest, true)
    assert.deepEqual(proposed.profile.checks, p.profile.checks)
    assert.deepEqual(proposed.profile.controls, [fault])
    assert.throws(() => customized(fault), /nonempty JSON array/)
    assert.throws(() => customized([]), /nonempty JSON array/)
    assert.throws(() => customized([fault, fault]))
    assert.throws(() => customized([{ ...fault, check: "other" }]))
    assert.match(p.profile.description!, /unittest only.*pytest/)
    assert.equal(p.profile.checks[0]!.title, "Python unittest only")
    assert.deepEqual(
      p.profile.checks.map((c) => c.id),
      ["test"],
    )
    assert.deepEqual(p.profile.checks[0]!.command.slice(-2), ["-s", "tests"])
    installProject(p)
    const w = await submit({ project }, undefined, true)
    assert.equal(w.verdict, "pass")
    assert.equal(w.results[0]!.attempts[0]!.tests?.passed, 2)
    assert.match(log(w, 0), /test_boundary \(test_price\.Shipping\.test_boundary\)/)
    assert.match(log(w, 0), /test_boundary \(rules\.test_price\.Shipping\.test_boundary\)/)

    put("tests/__init__.py")
    commit()
    const total = inspect()
    assert.deepEqual(
      total.profile.checks.map((c) => c.command),
      [["python3", "-B", "-m", "unittest", "discover", "-v"]],
    )
    installProject(total, true)
    const packaged = await submit({ project }, undefined, true)
    assert.equal(packaged.verdict, "pass")
    assert.equal(packaged.results[0]!.attempts[0]!.tests?.passed, 2)
    assert.match(log(packaged, 0), /test_boundary \(tests\.rules\.test_price\.Shipping\.test_boundary\)/)
  },
)

test(
  "mixed unittest roots isolate same-named modules and a root smoke test cannot hide a failure",
  linux,
  async () => {
    const project = "python-mixed"
    const { probe, commit, inspect } = fixture(project, "setup.py")
    probe("test_price.py")
    probe("tests/test_price.py")
    probe("tests/unit/test_price.py", 499)
    commit()
    const p = inspect()
    const checks = ["python-root", "python-tests", "python-tests-unit"]
    assert.deepEqual(
      p.profile.checks.map((c) => c.id),
      checks,
    )
    installProject(p)
    assert.throws(
      () => planWork({ project, criteria: [{ text: "Pricing", checks: ["test"] }] }),
      /registered checks/,
    )
    const w = await submit({ project, criteria: [{ text: "Pricing", checks }] }, undefined, true)
    assert.equal(w.verdict, "fail")
    assert.deepEqual(
      w.results.map((r) => r.outcome),
      ["pass", "pass", "fail"],
    )
    const last = w.results.at(-1)!
    assert.equal(last.confirmation, "reproduced")
    assert.deepEqual(last.attempts[0]!.tests?.failures, ["test_boundary (test_price.Shipping.test_boundary)"])
    assert.ok(auditEvidence(w).intact)
    assert.ok(verifyBundle(exportBundle(w, "evidence")).intact)
  },
)

test(
  "new unittest roots block changed revisions, references and patches before running stale checks",
  linux,
  async () => {
    const project = "python-drift"
    const { dir, probe, commit, inspect } = fixture(project)
    probe("test_price.py")
    commit()
    const original = inspect()
    installProject(original)
    probe("test_more.py")
    const compatible = commit()
    assert.equal(planWork({ project }).source.commit, compatible)
    probe("test/nested/test_price.py")
    git(dir, "add", "test")
    const patch = trackedPatch(dir, source(dir, "HEAD"))
    for (const change of ["tracked", { ...patch, origin: "file" }] as const)
      assert.throws(() => prepareWork({ project }, change), /patch trial.*unittest.*--file/)
    assert.equal(planWork({ project }).source.commit, compatible)
    const moved = commit()
    await assert.rejects(submit({ project }, undefined, true), /candidate.*unittest.*--replace/)
    assert.match(projectDoctor(project).projects[0]!.issue!, /registered revision.*--replace/)
    assert.equal(recent(project).length, 0)
    assert.throws(() => planWork({ project, ref: compatible, against: moved }), /reference.*unittest.*--file/)
    const custom = inspectProject(dir, { id: "python-custom", profile: original.profile }).project
    assert.equal(custom.detectedUnittest, undefined)
    installProject(custom)
    assert.equal(planWork({ project: custom.id }).source.commit, moved)
    const legacy = structuredClone(original)
    delete legacy.detectedUnittest
    legacy.profile.checks[0]!.title = "Python unit tests"
    installProject(legacy, true)
    const older = projectDoctor(project).projects[0]!
    assert.ok(older.available && "note" in older && older.note)
    assert.match(older.note, /detected automatically.*--replace/)
  },
)

test("plain pytest functions cannot pass as a measured unittest suite", linux, async () => {
  const project = "python-functions"
  const { put, probe, commit, inspect } = fixture(project)
  put("tests/test_price.py", "def test_price():\n    assert False\n")
  commit()
  installProject(inspect())
  const empty = await submit({ project }, undefined, true)
  assert.equal(empty.verdict, "inconclusive")
  assert.match(empty.results[0]!.reason, /unittest found no tests.*TestCase/)
  probe("test_smoke.py")
  commit()
  installProject(inspect(), true)
  const mixed = await submit({ project }, undefined, true)
  assert.equal(mixed.verdict, "inconclusive")
  assert.deepEqual(
    mixed.results.map((r) => r.outcome),
    ["pass", "inconclusive"],
  )
  assert.ok(auditEvidence(mixed).intact)
})

test("unsupported Python layouts ask for a custom profile instead of narrowing the suite", gitOnly, () => {
  for (const [id, files] of [
    ["empty", []],
    ["invalid", ["tests/test-a.py"]],
    ["unrelated", ["test_smoke.py", "sample/test_other.py"]],
    ["ambiguous", ["tests/a-b/test_one.py", "tests/a_b/test_two.py"]],
    ["many", Array.from({ length: 9 }, (_, i) => "tests/dir" + i + "/test_price.py")],
  ] as const) {
    const { put, commit, inspect } = fixture(id)
    for (const file of files) put(file)
    commit()
    assert.throws(inspect, /--file PROFILE.json/)
  }
})
