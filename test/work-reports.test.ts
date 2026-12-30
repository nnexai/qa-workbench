import { strict as assert } from "node:assert"
import { test } from "node:test"
import { judge } from "../src/work/reports.ts"

const tap = (body: string, exit = 0, minimum?: number) => judge({ report: "tap", minimum }, exit, body, "")
const nested = `TAP version 13
# Subtest: a suite
    # Subtest: one
    ok 1 - one
      ---
      duration_ms: 0.1
      type: 'test'
      ...
    # Subtest: two
    ok 2 - two
      ---
      duration_ms: 0.2
      type: 'test'
      ...
    1..2
ok 1 - a suite
  ---
  duration_ms: 1.2
  type: 'suite'
  ...
1..1
# tests 2
# suites 1
# pass 2
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 42.025
`

test("Node TAP counts nested cases once, including Node 20 without the test type field", () => {
  for (const body of [nested, nested.replaceAll("      type: 'test'\n", "").replaceAll("\n", "\r\n")]) {
    const result = tap(body)
    assert.equal(result.outcome, "pass")
    assert.equal(result.tests?.passed, 2)
    assert.equal(tap(body, 0, 3).outcome, "inconclusive")
    assert.equal(tap(body, 1).outcome, "inconclusive")
  }
})

test("TAP requires the actual results, matching plans, counts and a complete footer", () => {
  for (const bad of [
    "",
    nested.slice(nested.indexOf("1..1")),
    nested + nested,
    nested.slice(0, -8),
    nested.replace("    ok 2 - two", "    ok 3 - two"),
    nested.replace("1..2", "1..3"),
    nested.replace("    1..2", ""),
    nested.replace("1..1", "1..2"),
    nested.replace("# pass 2", "# pass 1"),
    nested.replace("ok 2 - two", "not ok 2 - two"),
    nested.replace("    # Subtest: two", "Bail out!"),
    nested.replace("      ...", ""),
    nested.replace("# tests 2", "# tests 200"),
    nested.replace("ok 1 - a suite", "not ok 1 - a suite"),
    nested.replace("ok 2 - two", "ok 2 - wrong"),
    nested.replace("1..1", "# Subtest: unfinished\n1..1"),
    nested.replaceAll("one", "empty.test.mjs"),
    nested.replaceAll("one", "empty file.test.js"),
  ])
    assert.equal(tap(bad).outcome, "inconclusive", bad)
})

test("TAP only attributes a nested failure to the measured case and fingerprints the full selection", () => {
  const failed = nested
    .replace("ok 2 - two", "not ok 2 - two")
    .replace("ok 1 - a suite", "not ok 1 - a suite")
    .replace("# pass 2", "# pass 1")
    .replace("# fail 0", "# fail 1")
  const result = tap(failed, 1, 4)
  assert.equal(result.outcome, "fail")
  assert.equal(result.tests?.failed, 1)
  assert.deepEqual(result.tests?.failures, ["a suite > two"])
  const hash = tap(nested).tests?.namesHash
  assert.match(hash!, /^[a-f0-9]{64}$/)
  assert.equal(result.tests?.namesHash, hash)
  assert.equal(
    tap(nested.replaceAll("one", "other").replaceAll("two", "one").replaceAll("other", "two")).tests
      ?.namesHash,
    hash,
  )
  assert.notEqual(tap(nested.replaceAll("two", "three")).tests?.namesHash, hash)
  assert.notEqual(tap(nested.replaceAll("two", "one")).tests?.namesHash, hash)
})

test("TAP distinguishes the same case in different suites without depending on optional comments", () => {
  const report = (bad: string, names = ["create", "edit"]) =>
    tap(
      [
        "TAP version 13",
        ...names.flatMap((suite, index) => {
          const state = bad === suite ? "not ok" : "ok"
          return [
            `    ${state} 1 - saves`,
            "    1..1",
            `${state} ${index + 1} - ${suite}`,
            "  ---",
            "  type: 'suite'",
            "  ...",
          ]
        }),
        "1..2",
        "# tests 2",
        "# suites 2",
        "# pass 1",
        "# fail 1",
        "# cancelled 0",
        "# skipped 0",
        "# todo 0",
        "# duration_ms 43.3",
      ].join("\n"),
      1,
    ).tests!
  const create = report("create")
  const edit = report("edit")
  assert.deepEqual(create.failures, ["create > saves"])
  assert.deepEqual(edit.failures, ["edit > saves"])
  assert.match(create.failuresHash!, /^[a-f0-9]{64}$/)
  assert.equal(create.namesHash, edit.namesHash)
  assert.notEqual(create.failuresHash, edit.failuresHash)
  assert.equal(create.failuresHash, report("create", ["edit", "create"]).failuresHash)
  assert.notEqual(create.namesHash, report("create", ["create", "rename"]).namesHash)
})

test("The fingerprint covers failed names beyond both display limits and keeps duplicates ambiguous", () => {
  const cases = (names: string[], passes: number) =>
    tap(
      [
        "TAP version 13",
        ...names.map((name, i) => `${i === passes ? "ok" : "not ok"} ${i + 1} - ${name}`),
        `1..${names.length}`,
        `# tests ${names.length}`,
        "# suites 0",
        "# pass 1",
        `# fail ${names.length - 1}`,
        "# cancelled 0",
        "# skipped 0",
        "# todo 0",
        "# duration_ms 5",
      ].join("\n"),
      1,
    ).tests!
  const wide = Array.from({ length: 22 }, (_, i) => "example " + i)
  const long = ["x".repeat(220) + " first", "x".repeat(220) + " second"]
  for (const names of [wide, long]) {
    const first = cases(names, names.length - 1)
    const second = cases(names, names.length - 2)
    assert.equal(first.namesHash, second.namesHash)
    assert.deepEqual(first.failures, second.failures)
    assert.match(first.failuresHash!, /^[a-f0-9]{64}$/)
    assert.notEqual(first.failuresHash, second.failuresHash)
    assert.equal(first.failuresHash, cases(names.toReversed(), 0).failuresHash)
  }
  const duplicate = cases(["save task", "save  task"], 0)
  assert.equal(duplicate.failed, 1)
  assert.equal(duplicate.failuresHash, undefined)
})

test("TAP directives and cancellation cannot turn incomplete coverage green", () => {
  const partial = nested.replace("# pass 2", "# pass 1")
  const skip = partial
    .replace("ok 2 - two", "ok 2 - two # SKIP unsupported")
    .replace("# skipped 0", "# skipped 1")
  const todo = partial.replace("ok 2 - two", "not ok 2 - two # TODO").replace("# todo 0", "# todo 1")
  const stopped = partial
    .replace("ok 2 - two", "not ok 2 - two")
    .replace("duration_ms: 0.2", "failureType: 'cancelledByParent'")
    .replace("# cancelled 0", "# cancelled 1")
  for (const body of [skip, todo]) {
    assert.equal(tap(body).outcome, "review")
    assert.equal(tap(body).tests?.skipped, 1)
    assert.equal(tap(body, 0, 2).outcome, "inconclusive")
  }
  assert.equal(tap(stopped, 1).outcome, "inconclusive")
  const timeout = stopped.replace("'cancelledByParent'", "'testTimeoutFailure'")
  const partialResult = tap(timeout, 1)
  assert.equal(partialResult.outcome, "inconclusive")
  assert.match(partialResult.reason, /1 test timed out/)
  assert.equal(partialResult.tests?.passed, 1)
  assert.equal(partialResult.tests?.failed, 0)
  assert.equal(partialResult.tests?.namesHash, undefined)
  assert.deepEqual(partialResult.tests?.failures, [])
  assert.equal(partialResult.tests?.diagnostics?.[0]?.test, "two")
  assert.equal(tap(timeout, 0).outcome, "inconclusive")
  assert.equal(tap(timeout.replace("# cancelled 1", "# cancelled 0"), 1).tests, undefined)
  assert.equal(tap(timeout.replace("not ok 2", "ok 2"), 0).tests, undefined)
  const mixed = timeout
    .replace("ok 1 - one", "not ok 1 - one")
    .replace("# pass 1", "# pass 0")
    .replace("# fail 0", "# fail 1")
  assert.equal(tap(mixed, 1).outcome, "fail")
  assert.deepEqual(tap(mixed, 1).tests?.failures, ["a suite > one"])
  assert.equal(tap(mixed, 1).tests?.failuresHash, undefined)
})

const python = (text: string, exit = 0) =>
  judge({ report: "unittest" }, exit, "log from the application", text)
const ok = `test_save (ledger.Ledger.test_save) ... ok
test_read (ledger.Ledger.test_read) ... ok

----------------------------------------------------------------------
Ran 2 tests in 0.015s

OK
`

test("unittest requires verbose evidence for every test and a consistent final status", () => {
  assert.equal(python(ok).outcome, "pass")
  assert.equal(judge({ report: "unittest" }, 0, ok, "").tests?.passed, 2)
  for (const bad of [
    ok + ok,
    ok.replace("2 tests", "3 tests"),
    ok.replace("OK", "FAILED"),
    ok.replace("OK", "OK (skipped=1)"),
    ok.replace("OK", ""),
    ok.replace("... ok", "... FAIL"),
    "----\nRan 0 tests in 0.000s\n\nOK",
    "----\nRan 10 tests in 0.023s\n\nOK",
  ])
    assert.equal(python(bad).outcome, "inconclusive", bad)
  assert.equal(python(ok, 2).outcome, "inconclusive")
  const partial = python(ok.replace("... ok", "... skipped 'later'").replace("OK", "OK (skipped=1)"))
  assert.equal(partial.outcome, "review")
  assert.equal(partial.tests?.diagnostics?.[0]?.test, "test_save (ledger.Ledger.test_save)")
  assert.equal(partial.tests?.diagnostics?.[0]?.message, "skipped 'later'")
  const unavailable = python(
    ok.replaceAll("... ok", "... skipped 'The device stopped.'").replace("OK", "OK (skipped=2)"),
  )
  assert.equal(unavailable.outcome, "inconclusive")
  assert.equal(unavailable.tests?.diagnostics?.length, 2)
  assert.equal(
    python(ok.replace("... ok", "... expected failure").replace("OK", "OK (expected failures=1)")).outcome,
    "review",
  )
})

test("unittest uses qualified method identities despite shared or changed docstrings", () => {
  const docs = ok.replaceAll(" ... ok", "\nThe system starts. ... ok")
  assert.equal(python(docs).tests?.namesHash, python(ok).tests?.namesHash)
  assert.notEqual(
    python(docs.replaceAll("test_save", "test_new")).tests?.namesHash,
    python(ok).tests?.namesHash,
  )
  const error = python(docs.replace("... ok", "... FAIL").replace("OK", "FAILED (failures=1)"), 1)
  assert.deepEqual(error.tests?.failures, ["test_save (ledger.Ledger.test_save)"])
})

test("unittest counts repeated failing subtests once and names the actual failures", () => {
  const failed = ok
    .replace(
      "... ok",
      `...
  test_save (ledger.Ledger.test_save) (i=1) ... FAIL
  test_save (ledger.Ledger.test_save) (i=2) ... FAIL`,
    )
    .replace("OK", "FAILED (failures=2)")
  const report = python(failed, 1)
  assert.equal(report.outcome, "fail")
  assert.equal(report.tests?.failed, 1)
  assert.equal(report.tests?.failures.length, 2)
  assert.equal(report.tests?.namesHash, python(ok).tests?.namesHash)
  assert.match(report.tests?.failuresHash!, /^[a-f0-9]{64}$/)
  assert.notEqual(report.tests?.failuresHash, python(failed.replace("i=1", "i=3"), 1).tests?.failuresHash)
  const error = python(ok.replace("... ok", "... ERROR").replace("OK", "FAILED (errors=1)"), 1)
  assert.equal(error.outcome, "fail")
  assert.deepEqual(error.tests?.failures, ["test_save (ledger.Ledger.test_save)"])
})

const start = { type: "start", protocolVersion: "0.1.1", time: 0 }
const started = (id: number, name: string) => ({ type: "testStart", test: { id, name } })
const done = (testID: number, result = "success") => ({
  type: "testDone",
  testID,
  result,
  hidden: false,
  skipped: false,
})
const end = { type: "done", success: true }
const flutter = (events: unknown[], exit = 0) =>
  judge({ report: "flutter" }, exit, events.map((v) => JSON.stringify(v)).join("\n"), "")
const real = [started(4, "Switch timer"), done(4)]

test("Flutter machine reports can interleave suites and hidden loading and setup events", () => {
  const events = [
    start,
    { type: "suite", suite: { id: 0 } },
    started(1, "loading /work/test/a.dart"),
    [{ event: "test.startedProcess", params: { vmServiceUri: null } }],
    { ...done(1), hidden: true },
    started(3, "(setUpAll)"),
    { ...done(3), hidden: true },
    started(7, "Track work"),
    ...real,
    done(7),
    end,
  ]
  const result = flutter(events)
  assert.equal(result.outcome, "pass")
  assert.equal(result.tests?.passed, 2)
  assert.equal(
    result.tests?.namesHash,
    flutter([start, started(9, "Track work"), done(9), ...real, end]).tests?.namesHash,
  )
  assert.equal(
    flutter([start, started(1, "loading"), { ...done(1), hidden: true }, end]).outcome,
    "inconclusive",
  )
  assert.equal(
    flutter([start, ...real, started(5, "Not here"), { ...done(5), skipped: true }, end]).outcome,
    "review",
  )
})

test("Flutter requires one complete stream and rejects duplicate, orphaned or contradictory events", () => {
  for (const events of [
    [start, end],
    [start, ...real],
    [start, ...real, end, end],
    [start, ...real, ...real, end],
    [start, ...real, started(8, "forgotten"), end],
    [start, ...real, done(1), end],
    [start, ...real, { ...end, success: false }],
    [start, ...real, null, end],
    [start, ...real, { type: "allSuites", count: 2 }, end],
    [start, started(4, "Switch timer"), { type: "error", testID: 4 }, done(4), end],
    [start, ...real, { type: "testDone", testID: 5, result: "unknown" }, end],
  ])
    assert.equal(flutter(events).outcome, "inconclusive")
  assert.equal(judge({ report: "flutter" }, 0, '{"type":"start"}\n{', "").outcome, "inconclusive")
  assert.equal(flutter([start, ...real, end], 1).outcome, "inconclusive")
})

test("Flutter groups failures by stable test name across changing IDs and results", () => {
  const result = flutter(
    [
      start,
      started(9, "Switch timer"),
      { type: "error", testID: 9, isFailure: true },
      done(9, "failure"),
      { ...end, success: false },
    ],
    1,
  )
  assert.equal(result.outcome, "fail")
  assert.deepEqual(result.tests?.failures, ["Switch timer"])
  assert.equal(result.tests?.namesHash, flutter([start, ...real, end]).tests?.namesHash)
  assert.match(result.tests?.failuresHash!, /^[a-f0-9]{64}$/)
  const duplicate = flutter(
    [start, ...real, started(7, "Switch timer"), done(7, "failure"), { ...end, success: false }],
    1,
  )
  assert.equal(duplicate.outcome, "fail")
  assert.equal(duplicate.tests?.failuresHash, undefined)
})

test("Flutter matches stable file paths and titles even when suite numbers change", () => {
  const selection = (suiteID: number, path: string) =>
    flutter([
      start,
      { type: "suite", suite: { id: suiteID, path } },
      { type: "testStart", test: { id: 2, suiteID, name: "same" } },
      done(2),
      end,
    ]).tests?.namesHash
  assert.equal(selection(3, "a.dart"), selection(7, "a.dart"))
  assert.notEqual(selection(3, "a.dart"), selection(3, "b.dart"))
})

test("Only explicit command checks use the exit code by itself", () => {
  assert.equal(judge({ report: "exit" }, 0, "", "").outcome, "pass")
  assert.equal(judge({ report: "exit" }, 1, nested, "").outcome, "fail")
  assert.equal(judge({ report: "exit" }, 0, nested, "").tests, undefined)
})

function vitestReport(statuses: string[]) {
  const count = (status: string) => statuses.filter((s) => s === status).length
  const success = !statuses.includes("failed")
  return {
    numTotalTestSuites: 2,
    numPassedTestSuites: success ? 2 : 0,
    numFailedTestSuites: success ? 0 : 2,
    numPendingTestSuites: 0,
    numTotalTests: statuses.length,
    numPassedTests: count("passed"),
    numFailedTests: count("failed"),
    numPendingTests: count("skipped"),
    numTodoTests: count("todo"),
    success,
    testResults: [
      {
        status: success ? "passed" : "failed",
        name: "/work/game.test.ts",
        assertionResults: statuses.map((status, i) => ({
          title: "case " + i,
          status,
          ancestorTitles: ["controls"],
          failureMessages: status === "failed" ? ["Expected off to be on\nstack trace"] : [],
        })),
      },
    ],
  }
}
const vitest = (data: unknown, exit = 0) => judge({ report: "vitest" }, exit, JSON.stringify(data), "")

test("Vitest reconciles nested suites, pending cases, TODOs, failures and file-qualified identities", () => {
  const mixed = vitestReport(["passed", "failed", "skipped", "todo"])
  const result = vitest(mixed, 1)
  assert.equal(result.outcome, "fail")
  assert.equal(result.tests?.passed, 1)
  assert.equal(result.tests?.skipped, 2)
  assert.equal(result.tests?.failed, 1)
  assert.deepEqual(result.tests?.diagnostics, [
    { test: "controls > case 1", message: "Expected off to be on", location: "game.test.ts" },
  ])
  const good = vitestReport(["passed", "passed", "passed", "passed"])
  assert.equal(vitest(good).outcome, "pass")
  assert.equal(vitest(good).tests?.namesHash, result.tests?.namesHash)
  good.testResults[0]!.name = "/work/another.test.ts"
  assert.notEqual(vitest(good).tests?.namesHash, result.tests?.namesHash)
  assert.equal(vitest(vitestReport(["passed", "skipped", "todo"])).outcome, "review")
})

test("Vitest rejects incomplete or contradictory reports and never counts a broken suite as a test", () => {
  const good = vitestReport(["passed"])
  const file = good.testResults[0]!
  for (const bad of [
    null,
    {},
    vitestReport([]),
    { ...good, success: false },
    { ...good, numTotalTests: 2 },
    { ...good, numPassedTestSuites: 1 },
    { ...good, numFailedTests: 2 },
    { ...good, numPendingTests: 1 },
    { ...good, testResults: [{ ...file, status: "failed" }] },
    { ...good, testResults: [{}] },
    {
      ...good,
      testResults: [
        { ...file, assertionResults: [{ ...file.assertionResults[0], failureMessages: ["oops"] }] },
      ],
    },
  ])
    assert.equal(vitest(bad).outcome, "inconclusive")
  const broken = vitestReport([])
  Object.assign(broken, { success: false, numFailedTestSuites: 2, numPassedTestSuites: 0 })
  broken.testResults[0]!.status = "failed"
  assert.match(vitest(broken, 1).reason, /outside its test cases/)
  assert.equal(vitest(good, 1).outcome, "inconclusive")
})
test("named cases require exact, unique test identities at the correct depth", () => {
  const match = (body: string, name: string | string[]) =>
    judge({ report: "tap", cases: [{ id: "one", title: "First item", test: name }] }, 0, body, "")
  assert.deepEqual(match(nested, ["a suite", "one"]).tests?.cases, [{ id: "one", outcome: "pass" }])
  for (const name of ["one", "a suite > one", "a suite", ["a suite", "One"], ["a suite", "on"]]) {
    const result = match(nested, name)
    assert.equal(result.outcome, "inconclusive")
    assert.match(result.reason, /expected test did not report/)
  }
  const duplicate = match(nested.replaceAll("two", "one"), ["a suite", "one"])
  assert.equal(duplicate.outcome, "inconclusive")
  assert.match(duplicate.reason, /More than one/)
  assert.equal(duplicate.tests?.cases?.[0]?.outcome, "inconclusive")
  const skipped = match(
    nested
      .replace("ok 2 - two", "ok 2 - two # SKIP")
      .replace("# pass 2", "# pass 1")
      .replace("# skipped 0", "# skipped 1"),
    ["a suite", "two"],
  )
  assert.equal(skipped.tests?.cases?.[0]?.outcome, "review")
})

test("named unittest, Vitest and Flutter cases use the reported identities and ignore hidden or decorative labels", () => {
  const pick = (test: string | string[]) => [{ id: "selected", title: "Selected", test }]
  const docs = ok.replaceAll(" ... ok", "\nThe system starts. ... ok")
  const good = judge({ report: "unittest", cases: pick("test_save (ledger.Ledger.test_save)") }, 0, "", docs)
  assert.equal(good.tests?.cases?.[0]?.outcome, "pass")
  assert.equal(
    judge({ report: "unittest", cases: pick("The system starts.") }, 0, "", docs).outcome,
    "inconclusive",
  )
  const events = [start, started(2, "load"), { ...done(2), hidden: true }, ...real, end]
    .map((e) => JSON.stringify(e))
    .join("\n")
  assert.equal(judge({ report: "flutter", cases: pick("load") }, 0, events, "").outcome, "inconclusive")
  assert.equal(
    judge({ report: "flutter", cases: pick("Switch timer") }, 0, events, "").tests?.cases?.[0]?.outcome,
    "pass",
  )
  const stream = JSON.stringify(vitestReport(["passed", "failed", "skipped", "todo"]))
  for (const [i, outcome] of ["pass", "fail", "review", "review"].entries()) {
    const result = judge({ report: "vitest", cases: pick(["controls", "case " + i]) }, 1, stream, "")
    assert.equal(result.outcome, "fail")
    assert.equal(result.tests?.cases?.[0]?.outcome, outcome)
  }
})
