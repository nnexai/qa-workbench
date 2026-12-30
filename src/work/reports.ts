import { createHash } from "node:crypto"
import type { Outcome } from "../model.ts"
import type { CheckSpec, Control, Tests } from "./types.ts"

type Check = Pick<CheckSpec, "report" | "minimum" | "cases">
type Judgment = { outcome: Outcome; reason: string; tests?: Tests }
type Report = { tests: Tests; gap?: string }
type Observe = (path: string[], outcome: Outcome) => void

// Keep only the exact, pre-declared test names. A passing test that happens
// to contain the same words does not supply evidence for a criterion.
function observations(cases: NonNullable<Check["cases"]>) {
  const expected = new Map(cases.map(({ id, test }) => [JSON.stringify([test].flat()), id]))
  const values = new Map<string, Outcome>()
  const observe: Observe = (path, status) => {
    if (path.length > 12 || path.some((s) => s.length > 240)) return
    const id = expected.get(JSON.stringify(path))
    if (id) values.set(id, values.has(id) ? "inconclusive" : status)
  }
  function results() {
    return cases.map(({ id }) => {
      const outcome = values.get(id)
      if (outcome && outcome !== "inconclusive") return { id, outcome }
      return {
        id,
        outcome: "inconclusive" as const,
        reason: outcome ? "More than one test has this name." : "The expected test did not report.",
      }
    })
  }
  return { observe, results }
}

const empty = (): Tests => ({ passed: 0, failed: 0, skipped: 0, failures: [] })
const lines = (text: string) => text.split(/\r?\n/).filter((line) => line.trim())
const canonical = (name: string) => name.normalize().trim().replace(/\s+/gu, " ")
const hash = (values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex")
function complete(tests: Tests, names: string[], failed: string[]): Report {
  // Keep duplicate titles, but ignore execution order, outcomes and timings.
  if (names.length && names.length === tests.passed + tests.failed + tests.skipped) {
    const sorted = names.map(canonical).sort()
    tests.namesHash = hash(sorted)
    // A clipped list is for display only. With duplicate identities we cannot
    // tell which of the matching tests failed on either side of a comparison.
    const failures = failed.map(canonical).sort()
    if (
      failures.length &&
      new Set(sorted).size === sorted.length &&
      new Set(failures).size === failures.length
    ) {
      tests.failuresHash = hash(failures)
    }
  }
  return { tests }
}
function failure(tests: Tests, name: string, identity?: string) {
  const title = name
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .trim()
    .slice(0, 200)
  if (title && tests.failures.length < 20 && !tests.failures.includes(title)) {
    tests.failures.push(title)
    if (identity) (tests.failureIds ??= []).push(hash([canonical(identity)]))
  }
}

type Details = Pick<NonNullable<Tests["diagnostics"]>[number], "values" | "hook" | "frame">
function diagnostic(tests: Tests, test: string, value?: string, at?: string, details?: Details) {
  const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim()
  const message = value && clean(value).slice(0, 360)
  if (!message || (tests.diagnostics?.length ?? 0) >= 5) return
  const location =
    at &&
    clean(at)
      .replace(/^\/work\//, "")
      .slice(0, 240)
  ;(tests.diagnostics ??= []).push({
    test: clean(test).slice(0, 200),
    message,
    location,
    ...(details?.values && { values: details.values }),
    ...(details?.hook && { hook: true as const }),
    ...(details?.frame && details.frame !== location && { frame: details.frame }),
  })
}
type TapResult = Details & {
  depth: number
  name: string
  identity?: string
  suite: boolean
  failed: boolean
  skipped: boolean
  aggregate: boolean
  message?: string
  location?: string
}

// TAP prints a parent's result after its children. Walking backwards gives
// each child its complete scope even without the optional # Subtest comments.
function tapIdentities(
  tests: Tests,
  results: TapResult[],
  gap?: string,
  observe?: Observe,
): Report | undefined {
  const path: string[] = [],
    segments: string[] = [],
    titles: string[] = [],
    names: string[] = [],
    failed: string[] = []
  for (let i = results.length - 1; i >= 0; i--) {
    const row = results[i]!
    const { depth, name } = row
    if (depth > path.length) return
    path.length = depth
    // Frame each name separately so a literal separator inside a name can't
    // alias a nested test. Bound the repeated cost of long suite names.
    const identity = hash([path[depth - 1] ?? "", canonical(name)])
    path.push(identity)
    const prefix = depth ? titles[depth - 1] + " > " : ""
    titles[depth] = (prefix + name.slice(0, 200)).slice(0, 200)
    segments.length = depth
    segments.push(name)
    if (row.suite) continue
    observe?.(segments, row.failed ? "fail" : row.skipped ? "review" : "pass")
    names.push(identity)
    if (row.failed) {
      failed.push(identity)
      row.identity = identity
      row.name = titles[depth]!
    }
  }
  for (const row of results)
    if (row.failed && !row.aggregate) {
      failure(tests, row.name, row.identity)
      diagnostic(tests, row.name, row.message, row.location, row)
    }
  return gap ? { tests, gap } : complete(tests, names, failed)
}

// Node counts every test, including nested t.test calls, but not describe
// containers. A TAP plan numbers only the direct children at its own level.
function tap(stdout: string, observe?: Observe): Report | undefined {
  const rows = lines(stdout)
  if (rows[0] !== "TAP version 13" || !/^# duration_ms \d+(?:\.\d+)?$/.test(rows.at(-1)!)) return
  const keys = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"] as const
  const footer = rows.length - keys.length - 1
  const totals = {} as Record<(typeof keys)[number], number>
  for (const [i, key] of keys.entries()) {
    const field = new RegExp("^# " + key + " (\\d+)$").exec(rows[footer + i]!)
    if (!field) return
    totals[key] = Number(field[1])
  }
  const tests = empty()
  const results: TapResult[] = []
  const announced = new Map<number, string>()
  const counts = [0]
  let suites = 0,
    todo = 0,
    cancelled = 0,
    timeouts = 0,
    files = 0,
    skippedSuite = false,
    failedSuite = false
  let parent: number | undefined
  for (let i = 1; i < footer; i++) {
    const row = rows[i]!
    if (parent === -1) return
    const subtest = /^( *)# Subtest: (.*)$/.exec(row)
    if (subtest) {
      const depth = subtest[1]!.length / 4
      if (announced.has(depth)) return
      announced.set(depth, subtest[2]!)
      continue
    }
    if (/^ *#/.test(row)) continue
    const plan = /^( *)1\.\.(\d+)$/.exec(row)
    if (plan) {
      const depth = plan[1]!.length / 4
      if (parent !== undefined || depth !== counts.length - 1 || counts[depth] !== Number(plan[2])) return
      counts.pop()
      parent = depth - 1
      continue
    }
    const match = /^( *)(not ok|ok) (\d+) - (.+)$/.exec(row)
    if (!match) return
    const depth = match[1]!.length / 4
    if (
      !Number.isInteger(depth) ||
      depth > 128 ||
      counts.length > depth + 1 ||
      (parent !== undefined && parent !== depth) ||
      Number(match[3]) !== (counts[depth] ?? 0) + 1
    )
      return
    parent = undefined
    counts[depth] = Number(match[3])
    const label = match[4]!
    const directive = / # (SKIP|TODO)\b/.exec(label)
    const raw = label.slice(0, directive?.index)
    if (announced.has(depth) && announced.get(depth) !== raw) return
    announced.delete(depth)
    const name = raw.replaceAll("\\#", "#")
    if (!name.trim()) return
    const pad = match[1] + "  "
    let suite = false,
      cause = "",
      message = "",
      location = ""
    const values: Partial<NonNullable<Details["values"]>> = {}
    let stack = false,
      frame: string | undefined
    if (rows[i + 1] === pad + "---") {
      i++
      while (++i < rows.length && rows[i] !== pad + "...") {
        const detail = rows[i]!
        if (!detail.startsWith(pad)) return
        if (detail === pad + "type: 'suite'") suite = true
        if (detail.startsWith(pad + "failureType: "))
          cause = detail.slice(pad.length + "failureType: ".length)
        // Extract a short first line for triage only. Never use diagnostic
        // text or stack traces to decide the result or match the tests.
        if (detail.startsWith(pad + "location: "))
          location = detail.slice(pad.length + 10).replace(/^'|'$/g, "")
        // The declaration often points to an entire scenario. Keep only the
        // first project source location in the actual stack, never its body.
        const content = detail.slice(pad.length)
        if (!content.startsWith("  ")) stack = /^stack: \|[-+]?$/.test(content)
        else if (stack && !frame && content.length <= 640) {
          const match = /(?:^|[\s(])(?:file:\/\/)?\/work\/([a-zA-Z0-9_./-]{1,210}:\d{1,8}:\d{1,8})\)?$/.exec(
            content,
          )
          if (match && !/(^|\/)(?:node_modules|\.{1,2})\//.test(match[1]!)) frame = match[1]
        }
        // Keep only small scalar observations in the private diagnostic.
        // Never collect application strings or a structured payload here.
        const field = /^(actual|expected): (-?\d{1,15}(?:\.\d{1,12})?|true|false|null)$/.exec(
          detail.slice(pad.length),
        )
        if (field) values[field[1] as "actual" | "expected"] = field[2]!
        if (detail.startsWith(pad + "error: ")) {
          const value = detail.slice(pad.length + 7)
          message = /^\|[-+]?$/.test(value)
            ? rows[i + 1]?.startsWith(pad + "  ")
              ? rows[i + 1]!.trim()
              : ""
            : value.replace(/^'|'$/g, "")
        }
      }
      if (i === rows.length) return
    }
    // Node reports a timed-out test as "not ok" but includes it in the
    // cancelled total. It cannot establish a product failure or a clean run.
    const timedOut = cause === "'testTimeoutFailure'"
    const stopped = timedOut || cause === "'cancelledByParent'"
    if (timedOut) {
      if (match[2] !== "not ok" || directive || suite) return
      timeouts++
      diagnostic(tests, name, message || "Test timed out.", location)
    }
    const failed = !suite && !directive && match[2] === "not ok" && !stopped
    const hook = !directive && match[2] === "not ok" && cause === "'hookFailed'"
    if (hook) tests.hookFailures = (tests.hookFailures ?? 0) + 1
    const skipped = !!directive || stopped
    results.push({
      depth,
      name,
      suite,
      failed,
      skipped,
      aggregate: cause === "'subtestsFailed'",
      message,
      location,
      hook: hook || undefined,
      frame,
      values:
        values.actual && values.expected ? { expected: values.expected, actual: values.actual } : undefined,
    })
    if (suite) {
      suites++
      if (directive) skippedSuite = true
      else if (match[2] === "not ok") failedSuite = true
    } else if (directive?.[1] === "SKIP") tests.skipped++
    else if (directive) todo++
    else if (match[2] === "ok") {
      tests.passed++
      // Node emits a passing synthetic file entry when it found no tests.
      if (/\.[cm]?[jt]sx?$/i.test(name)) files++
    } else if (stopped) cancelled++
    else tests.failed++
  }
  if (
    announced.size ||
    parent !== -1 ||
    suites !== totals.suites ||
    tests.passed !== totals.pass ||
    tests.failed !== totals.fail ||
    cancelled !== totals.cancelled ||
    tests.skipped !== totals.skipped ||
    todo !== totals.todo ||
    totals.tests !== tests.passed + tests.failed + cancelled + tests.skipped + todo
  )
    return
  tests.skipped += todo
  tests.passed -= files
  const gap = timeouts
    ? `${timeouts} test${timeouts === 1 ? "" : "s"} timed out. The TAP run is incomplete.`
    : files
      ? "A file reported success without identifying any tests."
      : cancelled
        ? `${cancelled} tests were cancelled.`
        : failedSuite && !tests.failed
          ? "The suite failed outside its test cases."
          : skippedSuite
            ? "A suite was skipped or marked TODO."
            : undefined
  return tapIdentities(tests, results, gap, observe)
}

// unittest writes its verbose report to stderr by default. The other stream
// can contain arbitrary output from the application under test.
function unittest(stdout: string, stderr: string, observe?: Observe): Report | undefined {
  const reports = [stderr, stdout].filter((s) => /^Ran \d+ tests? in /m.test(s))
  if (reports.length !== 1) return
  const rows = lines(reports[0]!)
  const ran = /^Ran (\d+) tests? in \d+(?:\.\d+)?s$/.exec(rows.at(-2)!)
  const verdict = /^(OK|FAILED|NO TESTS RAN)(?: \(([^()]+)\))?$/.exec(rows.at(-1)!)
  if (!ran || !verdict || !/^-+$/.test(rows.at(-3)!)) return
  const expected = new Map<string, number>()
  for (const field of verdict[2]?.split(", ") ?? []) {
    const count = /^(failures|errors|skipped|expected failures|unexpected successes)=(\d+)$/.exec(field)
    if (!count || expected.has(count[1]!)) return
    expected.set(count[1]!, Number(count[2]))
  }
  const tests = empty()
  const names: string[] = []
  const failed: string[] = []
  const labels = {
    FAIL: "failures",
    ERROR: "errors",
    skipped: "skipped",
    "expected failure": "expected failures",
    "unexpected success": "unexpected successes",
  }
  const skipped: [string, string][] = []
  // Several subTest failures may belong to a single counted test method.
  let previous = "",
    methodLabel = ""
  for (const row of rows.slice(0, -3)) {
    if (/^={5,}$/.test(row)) break
    const sep = row.lastIndexOf(" ...")
    // With docstrings unittest prints the qualified method name on one
    // line and the description and result on the next. Two different
    // methods can legitimately have the same description.
    const label = methodLabel || row.slice(0, sep)
    methodLabel = ""
    if (sep < 1) {
      if (/^ *\S+ \([^()]+\)(?: .+)?$/.test(row)) methodLabel = row
      continue
    }
    const name = label.trim()
    const detail = row.slice(sep + 4).trim()
    if (!detail) continue
    const status = detail.startsWith("skipped ") ? "skipped" : detail
    if (status === "ok") {
      names.push(name)
      observe?.([name], "pass")
      tests.passed++
      continue
    }
    if (!Object.hasOwn(labels, status)) return
    const key = labels[status as keyof typeof labels]
    expected.set(key, (expected.get(key) ?? 0) - 1)
    if (status === "skipped" || status === "expected failure") {
      names.push(name)
      observe?.([name], "review")
      tests.skipped++
      if (skipped.length < 5) skipped.push([name, detail])
    } else {
      const split = name.indexOf(") ")
      const method = label.startsWith("  ") && split > 0 ? name.slice(0, split + 1) : undefined
      if (!method || method !== previous) {
        names.push(method ?? name)
        observe?.([method ?? name], "fail")
        tests.failed++
      }
      previous = method ?? ""
      failed.push(name)
      // A subtest suffix describes a particular parameter, not the method's
      // identity in the overall test set. Do not infer a fix from its absence.
      failure(tests, name, method ? undefined : name)
    }
  }
  if (
    [...expected.values()].some((n) => n !== 0) ||
    tests.passed + tests.skipped + tests.failed !== Number(ran[1]) ||
    (verdict[1] === "FAILED") !== tests.failed > 0 ||
    (verdict[1] === "NO TESTS RAN" && Number(ran[1]))
  )
    return
  if (!names.length)
    return {
      tests,
      gap: "unittest found no tests. Check the discovery directory and TestCase methods, or register your test runner with qa project add PATH --file PROFILE.json.",
    }
  if (tests.failed) {
    let test: string | undefined
    for (const row of rows) {
      if (/^(FAIL|ERROR): /.test(row)) test = row.slice(row.indexOf(": ") + 2)
      else if (test && /^[\w.]+(?:Error|Exception): /.test(row)) {
        diagnostic(tests, test, row)
        test = undefined
      }
    }
  }
  for (const [test, detail] of skipped) diagnostic(tests, test, detail)
  return complete(tests, names, failed)
}

const id = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0

// Vitest counts each nested describe block as a suite but emits one result
// per file. Reconcile assertions with the test totals independently.
function vitest(stdout: string, observe?: Observe): Report | undefined {
  let data
  try {
    data = JSON.parse(stdout)
  } catch {
    return
  }
  if (
    !data ||
    !Array.isArray(data.testResults) ||
    !id(data.numTotalTestSuites) ||
    !id(data.numPassedTestSuites) ||
    !id(data.numFailedTestSuites) ||
    !id(data.numPendingTestSuites) ||
    data.numTotalTestSuites !==
      data.numPassedTestSuites + data.numFailedTestSuites + data.numPendingTestSuites ||
    data.numTotalTestSuites < data.testResults.length
  )
    return
  const tests = empty()
  const names: string[] = [],
    failed: string[] = []
  let todo = 0,
    broken = 0
  for (const file of data.testResults) {
    if (
      !file ||
      typeof file.name !== "string" ||
      !file.name.trim() ||
      !["passed", "failed", "pending"].includes(file.status) ||
      !Array.isArray(file.assertionResults)
    )
      return
    const location = file.name.replace(/^\/work\//, "")
    const before = tests.failed
    for (const row of file.assertionResults) {
      if (
        !row ||
        typeof row.title !== "string" ||
        !row.title.trim() ||
        !Array.isArray(row.ancestorTitles) ||
        !row.ancestorTitles.every((s: unknown) => typeof s === "string") ||
        !Array.isArray(row.failureMessages)
      )
        return
      const path = [...row.ancestorTitles, row.title]
      observe?.(path, row.status === "passed" ? "pass" : row.status === "failed" ? "fail" : "review")
      const identity = hash([location, ...path.map(canonical)])
      names.push(identity)
      if (row.status !== "failed" && row.failureMessages.length) return
      if (row.status === "passed") tests.passed++
      else if (row.status === "skipped" || row.status === "pending") tests.skipped++
      else if (row.status === "todo") todo++
      else if (row.status === "failed") {
        tests.failed++
        failed.push(identity)
        const name = path.join(" > ")
        failure(tests, name, identity)
        if (typeof row.failureMessages[0] === "string")
          diagnostic(tests, name, row.failureMessages[0].split(/\r?\n/, 1)[0], location)
      } else return
    }
    if (file.status === "failed") broken++
    else if (before !== tests.failed) return
  }
  if (
    data.numTotalTests !== names.length ||
    data.numPassedTests !== tests.passed ||
    data.numFailedTests !== tests.failed ||
    data.numPendingTests !== tests.skipped ||
    data.numTodoTests !== todo ||
    data.numFailedTestSuites < broken ||
    data.success !== (!data.numFailedTestSuites && !tests.failed)
  )
    return
  tests.skipped += todo
  if (!tests.failed && data.numFailedTestSuites)
    return { tests, gap: "A test suite failed outside its test cases. Inspect the suite output." }
  if (data.numPendingTestSuites && !tests.skipped) return { tests, gap: "A test suite did not run." }
  return complete(tests, names, failed)
}

function flutter(stdout: string, observe?: Observe): Report | undefined {
  const tests = empty()
  const names: string[] = []
  const failed: string[] = []
  const started = new Map<number, { name: string; identity: string }>()
  const finished = new Set<number>()
  const errors = new Set<number>()
  const suites = new Map<number, string>()
  let suiteCount: number | undefined
  let running = false,
    done = false
  for (const line of lines(stdout)) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    // Flutter interleaves machine notifications with the Dart test protocol.
    if (!event || done) return
    if (Array.isArray(event) && event.length && event.every((v) => typeof v?.event === "string")) continue
    if (!running) {
      if (event.type !== "start") return
      running = true
      continue
    }
    const key = event.testID
    switch (event.type) {
      case "suite":
        if (!id(event.suite?.id) || suites.has(event.suite.id)) return
        if (event.suite.path !== undefined && typeof event.suite.path !== "string") return
        suites.set(event.suite.id, event.suite.path ?? "")
        break
      case "allSuites":
        if (!id(event.count) || suiteCount !== undefined) return
        suiteCount = event.count
        break
      case "testStart": {
        const test = event.test
        if (!id(test?.id) || started.has(test.id) || typeof test.name !== "string" || !test.name.trim())
          return
        if (test.suiteID !== undefined && !suites.has(test.suiteID)) return
        started.set(test.id, {
          name: test.name,
          identity: hash([suites.get(test.suiteID) ?? "", canonical(test.name)]),
        })
        break
      }
      case "error":
        if (!started.has(key) || finished.has(key)) return
        if (typeof event.error === "string") diagnostic(tests, started.get(key)!.name, event.error)
        errors.add(key)
        break
      case "testDone": {
        const test = started.get(key)
        if (
          !test ||
          finished.has(key) ||
          typeof event.hidden !== "boolean" ||
          typeof event.skipped !== "boolean" ||
          !["success", "failure", "error"].includes(event.result)
        )
          return
        finished.add(key)
        if (!event.hidden) {
          names.push(test.identity)
          observe?.([test.name], event.result !== "success" ? "fail" : event.skipped ? "review" : "pass")
        }
        if (event.result !== "success") {
          if (event.skipped) return
          tests.failed++
          failed.push(test.identity)
          failure(tests, test.name, test.identity)
        } else if (errors.has(key)) return
        else if (event.skipped) tests.skipped++
        else if (!event.hidden) tests.passed++
        break
      }
      case "done":
        if (event.success !== (tests.failed === 0) || started.size !== finished.size) return
        if (suiteCount !== undefined && suiteCount !== suites.size) return
        done = true
        break
      case "group":
      case "print":
      case "debug":
        break
      default:
        return
    }
  }
  if (done) return complete(tests, names, failed)
}

export function judge(
  check: Check,
  exit: number,
  stdout: string,
  stderr: string,
  expected?: Control["failure"],
): Judgment {
  if (check.report === "exit")
    return exit === 0
      ? { outcome: "pass", reason: "Command exited successfully." }
      : { outcome: "fail", reason: `Command exited with status ${exit}.` }
  const selected = check.cases && observations(check.cases)
  // Match exact identity segments before display clipping or flattening.
  const control = expected && observations([{ id: "control", title: "Control", test: expected }])
  const observe: Observe | undefined = control
    ? (path, status) => {
        selected?.observe(path, status)
        control.observe(path, status)
      }
    : selected?.observe
  const result =
    check.report === "tap"
      ? tap(stdout, observe)
      : check.report === "vitest"
        ? vitest(stdout, observe)
        : check.report === "flutter"
          ? flutter(stdout, observe)
          : unittest(stdout, stderr, observe)
  if (!result)
    return {
      outcome: "inconclusive",
      reason: `Missing, incomplete or inconsistent ${check.report} report (exit ${exit}).`,
    }
  const { tests, gap } = result
  if (selected) tests.cases = selected.results()
  if (control) tests.expected = control.results()[0]!.outcome
  const { passed, failed, skipped } = tests
  if (failed)
    return { outcome: "fail", reason: `${failed} failed, ${passed} passed, ${skipped} skipped.`, tests }
  if (gap) return { outcome: "inconclusive", reason: gap, tests }
  const missing = tests.cases?.find((c) => c.outcome === "inconclusive")
  if (missing) return { outcome: "inconclusive", reason: `Case ${missing.id} · ${missing.reason}`, tests }
  if (exit !== 0)
    return {
      outcome: "inconclusive",
      reason: `Unexpected exit ${exit} without a reported test failure.`,
      tests,
    }
  const minimum = check.minimum ?? 1
  if (passed < minimum)
    return { outcome: "inconclusive", reason: `${passed} ran. Expected at least ${minimum}.`, tests }
  if (skipped)
    return { outcome: "review", reason: `${passed} passed, ${skipped} skipped or expected to fail.`, tests }
  return { outcome: "pass", reason: `${passed} ${passed === 1 ? "test" : "tests"} passed.`, tests }
}
