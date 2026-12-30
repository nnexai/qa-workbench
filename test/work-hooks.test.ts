import "./support.ts"
import { register } from "./verify-fixture.ts"
import { linux } from "./work-fixture.ts"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { calibrate } from "../src/work/calibrate.ts"
import { submit } from "../src/work/dispatch.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { board } from "../src/work/insights.ts"
import { installProject, project } from "../src/work/projects.ts"
import { judge } from "../src/work/reports.ts"
import { work } from "../src/work/store.ts"
import { receipt } from "../src/work/summary.ts"
import { git } from "./work-fixture.ts"

test("the first project frame comes from the stack and excludes unrelated paths and payloads", () => {
  const fail = [
    "TAP version 13",
    "not ok 1 - update",
    "  ---",
    "  type: 'test'",
    "  location: '/work/test/scenario.test.mjs:4:3'",
    "  failureType: 'hookFailed'",
    "  error: 'Could not finish'",
    "  expected: |-",
    "    file:///work/ignore.mjs:1:1",
    "  stack: |-",
    "    TestContext.<anonymous> (file:///outside/home.mjs:6:5)",
    "    helper (file:///work/node_modules/other/lib.mjs:5:4)",
    "    mock (file:///work/../bad.mjs:3:9)",
    "    cleanup (file:///work/test/fixture.mjs:28:2)",
    "    file:///work/private.mjs:7:5",
    "  ...",
    "1..1",
    "# tests 1",
    "# suites 0",
    "# pass 0",
    "# fail 1",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "# duration_ms 109",
  ].join("\n")
  const result = judge({ report: "tap" }, 1, fail, "")
  assert.equal(result.outcome, "fail")
  assert.equal(result.tests?.hookFailures, 1)
  assert.deepEqual(result.tests?.diagnostics, [
    {
      test: "update",
      message: "Could not finish",
      location: "test/scenario.test.mjs:4:3",
      hook: true,
      frame: "test/fixture.mjs:28:2",
    },
  ])
  const plain = judge(
    { report: "tap" },
    1,
    fail.replace("hookFailed", "testCodeFailure").replace("  stack: |-", "  actual: |-"),
    "",
  )
  assert.equal(plain.tests?.hookFailures, undefined)
  assert.equal(plain.tests?.diagnostics?.[0]?.frame, undefined)
  assert.equal(plain.tests?.namesHash, result.tests?.namesHash)
})

test(
  "a repeatable cleanup failure cannot demonstrate a known fault, regression or product improvement",
  linux,
  async () => {
    const id = "hook-failure"
    const { dir, commit } = register(id)
    writeFileSync(
      join(dir, "probe.mjs"),
      [
        'import test from "node:test"',
        'import {readFileSync,writeFileSync} from "node:fs"',
        'import {cleanup} from "./fixture.mjs"',
        'test("Save", (t) => {',
        '  const value=readFileSync("input","utf8").trim()',
        "  t.after(() => cleanup(value))",
        '  writeFileSync("/proofs/result.json",JSON.stringify({value}))',
        "})",
      ].join("\n"),
    )
    writeFileSync(
      join(dir, "fixture.mjs"),
      'export function cleanup(value) { if(value !== "yes") throw Error("Cleanup detail") }\n',
    )
    git(dir, "add", "fixture.mjs")
    const good = commit("yes")
    const p = project(id)
    p.profile.controls = [
      {
        id: "bad",
        check: "persist",
        title: "A failed save",
        path: "input",
        before: "yes",
        after: "no",
        failure: "Save",
      },
    ]
    installProject(p, true)
    const calibrated = await calibrate({ project: id })
    assert.equal(calibrated.caught, 0)
    assert.equal(calibrated.items[0]?.calibration.state, "inconclusive")
    const stored = work(calibrated.items[0]!.id)
    const modified = stored.results[0]!
    assert.deepEqual(
      modified.attempts.map((a) => a.tests?.expected),
      ["fail", "fail", "pass"],
    )
    assert.equal(modified.confirmation, "unverified")
    assert.equal(modified.comparison, "uncertain")
    const detail = modified.attempts[0]?.tests?.diagnostics?.[0]!
    assert.equal(detail.hook, true)
    assert.match(detail.frame!, /^fixture\.mjs:1:/)
    assert.match(detail.location!, /^probe\.mjs:4:/)
    assert.equal(verifyBundle(exportBundle(stored)).intact, true)
    const bad = commit("no")
    const original = await submit({ project: id, against: good }, undefined, true)
    assert.equal(original.verdict, "fail")
    assert.equal(original.results[0]?.confirmation, "unverified")
    assert.match(original.results[0]!.reason, /hook failed/)
    assert.equal(board().projects[0]?.checks[0]?.lesson?.kind, "blocked")
    assert.equal(receipt(original).checks[0]?.movement, undefined)
    const zip = exportBundle(original)
    assert.equal(verifyBundle(zip).intact, true)
    assert.doesNotMatch(
      Buffer.from(unzipSync(zip)["receipt.json"]!).toString(),
      /fixture\.mjs|Cleanup detail/,
    )
    commit("yes")
    const repaired = await submit({ project: id, against: bad }, undefined, true)
    assert.equal(repaired.verdict, "inconclusive")
    assert.equal(repaired.results[0]!.comparison, "uncertain")
    assert.equal(receipt(repaired).checks[0]?.movement, undefined)
    assert.equal(verifyBundle(exportBundle(repaired)).intact, true)
  },
)
