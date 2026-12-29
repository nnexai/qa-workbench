import { directory, git, linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { init } from "../src/local.ts"
import { evidenceDir } from "../src/work/artifacts.ts"
import { submit } from "../src/work/dispatch.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { installProject, inspectProject, planWork } from "../src/work/projects.ts"
import { work } from "../src/work/store.ts"
import { acceptance, receipt } from "../src/work/summary.ts"
import { profileSchema } from "../src/work/types.ts"

const first = {
  id: "copy",
  title: "A task can be copied",
  test: "copy across weeks",
  artifacts: ["copy.txt"],
}
const second = { id: "refresh", title: "The action disappears immediately", test: "the other screen updates" }
const check = {
  id: "carry",
  title: "Shared calendar",
  report: "tap",
  cases: [first, second],
  command: ["node", "--test", "--test-reporter=tap"],
  artifacts: ["copy.txt"],
  minimum: 2,
}
const profile = {
  format: "qa.project/v1",
  name: "Planner",
  defaults: ["other"],
  checks: [check, { id: "other", title: "Extra", command: ["true"], report: "exit" }],
}
const criteria = [
  { text: "Copy", checks: ["carry/copy"] },
  { text: "Update immediately", checks: ["carry/refresh"] },
  { text: "Both", checks: ["carry/copy", "carry/refresh"] },
  { text: "Every calendar test", checks: ["carry"] },
  { text: "Physical devices" },
]

test("only installed, uniquely named tests with declared proofs may support named claims", () => {
  assert.equal(profileSchema.safeParse(profile).success, true)
  for (const delta of [
    { artifacts: undefined },
    { cases: [{ ...first, test: ["copy across weeks"] }] },
    { cases: [first, { ...second, id: "copy" }] },
    { cases: [first, { ...second, test: first.test }] },
    { cases: [first, { ...second, id: "another/level" }] },
    { report: "exit", minimum: undefined },
    { report: "flutter", cases: [{ ...first, test: ["a", "b"] }] },
  ])
    assert.equal(profileSchema.safeParse({ ...profile, checks: [{ ...check, ...delta }] }).success, false)
})

test(
  "one calendar test can pass while a sibling fails, with independent links and preserved gaps",
  linux,
  async () => {
    init()
    const dir = directory()
    git(dir, "init", "-q")
    writeFileSync(
      join(dir, "calendar.test.mjs"),
      [
        'import {test} from "node:test"',
        'import {writeFileSync} from "node:fs"',
        'test("copy across weeks", () => writeFileSync("/proofs/copy.txt","yes"))',
        'test("the other screen updates", () => { throw Error("Still offered") })',
      ].join("\n"),
    )
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "One mixed suite")
    installProject(inspectProject(dir, { id: "calendar", profile }).project)
    const order = { project: "calendar", criteria }
    const plan = planWork(order)
    assert.deepEqual(
      plan.checks.map((c) => c.id),
      ["carry", "other"],
    )
    assert.deepEqual(plan.gaps, ["Physical devices"])
    assert.throws(() => planWork({ ...order, checks: ["carry/copy"] }))
    for (const link of [
      "carry/absent",
      "unknown/refresh",
      "other/copy",
      "carry/copy/subtest",
      "carry//copy",
    ]) {
      assert.throws(() => planWork({ ...order, criteria: [{ text: "Test", checks: [link] }] }))
    }
    const done = await submit(order, undefined, true)
    assert.equal(done.verdict, "fail")
    assert.equal(done.results[0]?.confirmation, "reproduced")
    const result = receipt(done)
    assert.deepEqual(
      result.criteria?.map((c) => c.outcome),
      ["pass", "fail", "fail", "fail", "inconclusive"],
    )
    assert.deepEqual(
      result.checks[0]?.cases?.map((c) => c.artifacts),
      [["copy.txt"], undefined],
    )
    const zip = exportBundle(done, "evidence")
    assert.equal(verifyBundle(zip).intact, true)
    const files = unzipSync(zip)
    for (const key of ["index.html", "brief.md", "receipt.json"]) {
      const text = Buffer.from(files[key]!).toString()
      assert.ok(text.includes(first.title), key)
      assert.ok(text.includes(second.title), key)
    }
    const conflict = structuredClone(done)
    conflict.results[0]!.attempts[1]!.tests!.cases![0]!.outcome = "fail"
    assert.equal(acceptance(conflict)?.[0]?.outcome, "review")
    const incomplete = structuredClone(done)
    incomplete.plan.reference = { ...incomplete.plan.source }
    assert.equal(acceptance(incomplete)?.[0]?.outcome, "inconclusive")
    const broken = structuredClone(done)
    broken.results[0]!.attempts[0]!.issues = ["Missing file"]
    assert.equal(acceptance(broken)?.[0]?.outcome, "inconclusive")
    const a = done.results[0]!.attempts[0]!
    rmSync(
      join(
        evidenceDir(done.id),
        "carry",
        "candidate",
        String(a.artifacts.findIndex((f) => f.name === "copy.txt")),
      ),
    )
    assert.equal(acceptance(work(done.id))?.[0]?.outcome, "inconclusive")
    assert.equal(work(done.id).verdict, "fail")
  },
)
