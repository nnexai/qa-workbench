import { temp } from "./support.ts"
import { linux } from "./work-fixture.ts"
import { register } from "./verify-fixture.ts"
import { root } from "../src/local.ts"
import { latestRecords } from "../src/verify/records.ts"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import assert from "node:assert/strict"
import { test } from "node:test"
import { brief } from "../src/verify/brief.ts"
import { checkedResult, totals, type Previous, type Target } from "../src/verify/result.ts"

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0")

test(
  "the CLI prints Markdown on request, retains the real exit status and reopens or repeats the same scope",
  linux,
  () => {
    const { commit } = register("billing", "no")
    function run(status: number, ...args: string[]) {
      const proc = spawnSync(process.execPath, [join(root, "src/cli.ts"), "verify", "--brief", ...args], {
        cwd: temp,
        encoding: "utf8",
        timeout: 30000,
      })
      assert.equal(proc.status, status, proc.stderr + proc.stdout.slice(0, 400))
      return proc.stdout
    }
    for (const arg of ["--plan", "--json", "--background", "--list"]) run(2, "billing", arg)
    assert.deepEqual(latestRecords(), [])
    const failed = run(1, "billing")
    const record = latestRecords()[0]!
    assert.match(failed, /^# QA · fail · 0\/1 target passed/)
    assert.match(failed, /qa work trial [a-f0-9-]+ --patch FILE --plan/)
    assert.doesNotMatch(failed, /Private diagnostic canary/)
    assert.equal(run(1, "--result", record.id), failed)
    commit("yes")
    const fixed = run(0, "--repeat", record.id, "--out", join(temp, "report.zip"))
    assert.match(fixed, /^# QA · pass · 1\/1 target passed/)
    assert.match(fixed, /Previously recorded fail/)
    assert.match(fixed, /Summary ZIP SHA-256 `[a-f0-9]{64}`/)
  },
)
const sha = "a".repeat(40)
const digest = "d".repeat(64)
const normal = { id: "unit", title: "Synthetic command", status: "pass" } as const
function project(name: string, extra: Partial<Target> = {}): Target {
  return {
    id: name,
    title: name,
    kind: "project",
    commit: sha,
    verdict: "pass",
    issues: [],
    rows: [normal],
    tests: { passed: 1, failed: 0, skipped: 0 },
    ...extra,
  }
}
function report(items: Target[], previous?: Previous) {
  const now = "2026-03-16T12:34:56.000Z"
  return checkedResult({
    format: "qa.verification/v1",
    id: id(1),
    stamp: "f".repeat(64),
    title: "Private request",
    started: now,
    ended: now,
    previous,
    ...totals(items),
    items: items.map((s, i) =>
      s.kind === "collection"
        ? s
        : {
            work: id(i + 10),
            proof: { folder: "proof/" + String(i + 1).padStart(2, "0") + "/", verified: 3 },
            ...s,
          },
    ),
  })
}

test("a failing comparison keeps its own prior, proof and three measured groups when sorted first", () => {
  const order = [
    project("docs", { trackedChanges: true, omitted: ["publish"] }),
    project("ledger", {
      verdict: "fail",
      reference: "b".repeat(40),
      tests: { passed: 9, failed: 2, skipped: 0 },
      rows: [
        {
          ...normal,
          status: "fail",
          confirmation: "reproduced",
          comparison: "uncertain",
          failures: ["rounding", "tax"],
          movement: { nowPassing: ["refund"], newFailures: ["rounding"], stillFailing: ["tax"] },
        },
      ],
    }),
  ]
  const v = report(order, {
    id: id(2),
    verdict: "review",
    targets: [
      { kind: "project", id: "docs", verdict: "pass", commit: sha },
      { kind: "project", id: "ledger", verdict: "review", commit: "c".repeat(40) },
    ],
  })
  const input = { ...v, bundle: { intact: true, sha256: digest, include: "evidence", path: "/tmp/private" } }
  const original = structuredClone(input)
  const text = brief(input)
  assert.deepEqual(input, original)
  assert.equal(brief(input), text)
  assert.match(text, /1\/2 targets passed/)
  assert.match(text, /ledger.*bbbbbbbbbbbb.*was review at cccccccccccc.*proof\/02\//)
  assert(text.indexOf("ledger") < text.indexOf("docs"))
  assert(text.includes("qa work show " + id(11)))
  assert(text.includes("qa verify --result " + id(2)))
  assert.match(text, /reproduced.*uncertain/)
  assert.match(text, /New failures · rounding[\s\S]*Still failing · tax[\s\S]*Now passing · refund/)
  assert.equal(text.match(/rounding/g)?.length, 1)
  assert.match(text, /tracked edits excluded[\s\S]*Checks outside scope · publish/)
  assert(text.includes("ZIP SHA-256 `" + digest + "`"))
  assert(!text.includes(v.stamp))
  assert(text.includes("qa work trial " + id(11) + " --patch FILE --plan"))
  assert.doesNotMatch(text, /isolate|private/i)
})

test("only a named committed regression suggests an isolation preview, never a private patch", () => {
  const item = project("orders", {
    verdict: "fail",
    reference: "b".repeat(40),
    tests: { passed: 0, failed: 1, skipped: 0 },
    rows: [
      {
        ...normal,
        status: "fail",
        comparison: "regression",
        confirmation: "reproduced",
        failures: ["sum"],
        movement: { nowPassing: [], stillFailing: [], newFailures: ["sum"] },
      },
    ],
  })
  const text = brief(report([item]))
  assert(text.includes("qa work isolate " + id(10) + " --check unit --plan"))
  assert(text.includes("qa verify --repeat " + id(1) + " --plan"))
  const patch = brief(report([{ ...item, patch: digest, patchOrigin: "tracked" }]))
  assert.match(patch, /tracked patch.*untracked files excluded/)
  assert.doesNotMatch(patch, /--repeat|isolate|work trial/)
  const incomplete = brief(
    report([
      {
        ...item,
        proof: undefined,
        rows: [
          {
            ...normal,
            status: "fail",
            confirmation: "reproduced",
            failures: ["sum"],
          },
        ],
      },
    ]),
  )
  assert.match(incomplete, /No current proof/)
  assert.doesNotMatch(incomplete, /work trial|isolate/)
})

test("missed faults, skipped tests, uncovered criteria and partial files are separate from product failures", () => {
  const empty = { count: 0, examples: [] }
  const text = brief(
    report([
      project("shop", {
        verdict: "review",
        rows: [normal, { ...normal, id: "other" }],
        challenge: {
          profile: digest,
          uncovered: ["other"],
          faults: [
            {
              id: "duplicate",
              check: "unit",
              title: "Duplicate orders",
              state: "missed",
              reason: "Missed",
              fingerprint: digest,
              patch: digest,
              work: id(70),
              proof: { folder: "controls/01/01/", verified: 9 },
            },
          ],
        },
      }),
      project("mail", {
        verdict: "inconclusive",
        tests: { passed: 3, failed: 0, skipped: 2 },
        criteria: [{ text: "Private requirement", checks: [], outcome: "inconclusive" }],
        changes: {
          from: "parent",
          base: sha,
          files: 9,
          review: true,
          attention: [],
          added: [],
          tests: {
            outside: empty,
            selected: empty,
            removed: empty,
            partial: { count: 9, examples: Array.from({ length: 8 }, (_, i) => "case-" + i) },
          },
        },
      }),
    ]),
  )
  assert.match(text, /shop · review.*2\/2 checks passed/)
  assert.match(text, /0\/1 deliberate fault caught.*No control for other/)
  assert(text.includes("`duplicate` · missed · check `unit`"))
  assert(text.includes("qa work show " + id(70)))
  assert.match(text, /2 skipped[\s\S]*Criterion 1 unassigned[\s\S]*Partly covered test files.*\+6 more/)
  assert.doesNotMatch(text, /Private requirement|New failures/)
})

test("saved tests distinguish withdrawn, simulated and disputed evidence without exposing raw output", () => {
  const v = report([
    {
      kind: "collection",
      id: "preview",
      title: "Private goal",
      verdict: "inconclusive",
      issues: [],
      rows: [
        { ...normal, simulated: true, reason: "Review <these> [notes]\nPRIVATE LOG", run: id(5) },
        { ...normal, id: "retired", status: "withdrawn", recorded: "pass", run: id(6) },
        { ...normal, id: "blocked", status: "unavailable", reason: "Missing /tmp/private/details" },
      ],
    },
  ])
  const text = brief({ ...v, bundle: { intact: false, sha256: digest } })
  assert.match(text, /Archive unavailable[\s\S]*1\/3 saved tests passed.*No current proof/)
  assert.match(text, /withdrawn.*recorded pass/)
  assert.match(text, /simulated.*&lt;these&gt;/)
  assert(text.includes("qa show " + id(5)))
  assert.doesNotMatch(text, /private|ZIP SHA-256|proof\/01|work show/i)
})

test("a long result keeps failures first and discloses every display limit", () => {
  const many = Array.from({ length: 10 }, (_, n) => project("target-" + n))
  many.push(
    project("last", {
      verdict: "fail",
      tests: { passed: 0, failed: 100, skipped: 0 },
      rows: Array.from({ length: 5 }, (_, i) => ({
        ...normal,
        id: "check-" + i,
        status: "fail" as const,
        confirmation: "changed",
        comparison: "uncertain",
        failures: Array.from({ length: 20 }, (_, j) => "observation-" + j + "x".repeat(500)),
      })),
    }),
  )
  const text = brief(report(many))
  assert.match(text, /last · fail[\s\S]*repeat changed.*comparison uncertain/)
  assert.match(text, /Failed examples.*\+17 more[\s\S]*2 more rows[\s\S]*3 more targets.*0 need action/)
  assert.doesNotMatch(text, /New failures|Now passing|target-9|observation-4|isolate|work trial/)
  assert(text.length < 3300)
})
