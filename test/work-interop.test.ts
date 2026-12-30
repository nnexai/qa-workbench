import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { note, order, prepare, template } from "../examples/projects/factory/interop/bridge.ts"
import { collect } from "../src/work/artifacts.ts"
import { exportBundle } from "../src/work/export.ts"
import { hash } from "../src/work/projects.ts"
import type { CheckSpec, Work } from "../src/work/types.ts"

const sample = new URL("../examples/projects/factory/interop/", import.meta.url)
const input = (name: string) => JSON.parse(readFileSync(new URL(name + ".json", sample), "utf8"))
const item = input("item"),
  mapping = input("mapping")
const current = (patch: object) => ({
  ...item,
  specification: { current: { ...item.specification.current, ...patch } },
})
const candidate = "a".repeat(40)

test("preparation distinguishes independent proof from unmapped Tests, even without runnable work", () => {
  const { mapping: draft, open } = prepare(item)
  assert.deepEqual(draft, template(item))
  assert.deepEqual(open.map((r) => [r.number, r.action]), [[1, "assign"], [2, "independent"], [3, "independent"]])
  const human = current({ criteria: [
    ...item.specification.current.criteria.slice(1),
    { proof: "Source", text: "Cite the applicable rule." },
    { proof: "Diagram", text: "Show the flow of evidence." },
  ] })
  const report = prepare(human)
  assert.equal(report.open[0]!.observer, "browser")
  assert.deepEqual(report.open.map((c) => c.proof), ["Screenshot", "Observation", "Source", "Diagram"])
  assert.ok(report.open.every((c) => c.action === "independent"))
  assert.throws(() => order(human, report.mapping), /Assign/)
})

test("a successor keeps only explicit, unambiguous Test links inside the same scope", () => {
  const [first, screenshot, observation] = item.specification.current.criteria
  const other = { text: "A withdrawn requirement remains visible.", proof: "Test" }
  const old = { item, map: mapping }
  const updated = current({ message: 9202, criteria: [screenshot, first, other, observation] })
  const next = prepare(updated, old)
  assert.deepEqual(next.changed, ["message", "criteria"])
  assert.deepEqual(next.carried, [{ from: 1, number: 2, checks: ["acceptance/reply"] }])
  assert.deepEqual(next.open.map((c) => c.number), [1, 3, 4])
  assert.deepEqual(next.mapping.tests[1]!.checks, [])
  assert.notEqual(order(updated, next.mapping).key, order(item, mapping).key)
  for (const edit of [
    { objective: "Check production." },
    { decisions: "Use a different observer." },
    { criteria: [first, first] },
    { criteria: [{ ...first, proof: "Observation" }] },
    { criteria: [{ ...first, text: first.text.replace("stops", "does not stop") }] },
    { criteria: [other] },
  ]) {
    const changed = prepare(current({ message: 9202, ...edit }), old)
    assert.deepEqual(changed.carried, [])
    assert.deepEqual(changed.dropped, [1])
  }
  const duplicate = current({ criteria: [first, first] })
  const twice = template(duplicate)
  twice.tests[0]!.checks.push("acceptance/reply")
  twice.tests[1]!.checks.push("acceptance", "acceptance/withdrawal")
  assert.deepEqual(prepare(updated, { item: duplicate, map: twice }).dropped, [1, 2])
  assert.deepEqual(prepare(duplicate, { again: twice }).mapping.tests, twice.tests)
  const revised = { ...item, kind: "change", candidate }
  const changeMap = template(revised)
  changeMap.tests[0]!.checks.push("acceptance/reply", "acceptance")
  const changed = { ...revised, candidate: "b".repeat(40) }
  const moved = prepare(changed, { item: revised, map: changeMap })
  assert.deepEqual(moved.changed, ["candidate"])
  assert.deepEqual(moved.mapping.tests, changeMap.tests)
  assert.equal(order(changed, moved.mapping).ref, changed.candidate)
  for (const invalid of [
    { ...updated, project: "other" },
    { ...updated, id: 7302 },
    revised,
    current({ message: 9200 }),
    current({ decisions: "Changed without a new message" }),
  ]) assert.throws(() => prepare(invalid, old))
  assert.throws(() => prepare(updated, { item, map: next.mapping }), /exact snapshot/)
  assert.throws(() => prepare(updated, { again: mapping }), /exact snapshot/)
  assert.throws(() => prepare(item, old), /same snapshot/)
})

test("an explicit repeat changes the delivery key once, preserving links and the original order format", () => {
  const request = order(item, mapping)
  assert.equal(request.key, "factory." + hash(JSON.stringify(mapping)))
  const prepared = prepare(item, { again: mapping })
  assert.deepEqual(prepared.mapping, { ...mapping, request: 2 })
  const repeated = order(item, prepared.mapping)
  assert.notEqual(repeated.key, request.key)
  assert.deepEqual(repeated.criteria, request.criteria)
  assert.deepEqual(prepare(item, { again: mapping }), prepared)
  assert.equal(prepare(item, { again: prepared.mapping }).request, 3)
  for (const value of ["go", 0, 1, 1.5, null, {}, []])
    assert.throws(() => order(item, { ...mapping, request: value }), /exact snapshot/)
  assert.throws(() => prepare(item, { again: template(item) }), /Assign/)
})

test("the Factory example pins the exact item and carries unsupported proof as numbered gaps", () => {
  const request = order(item, mapping)
  assert.deepEqual(order(item, mapping), request)
  assert.equal(request.ref, item.base)
  assert.deepEqual(request.checks, ["acceptance"])
  assert.deepEqual(
    request.criteria?.map((c) => c.checks),
    [["acceptance/reply"], undefined, undefined],
  )
  assert.match(request.criteria![1]!.text, /^2\. \[Screenshot \/ browser\]/)
  assert.match(request.criteria![2]!.text, /^3\. \[Observation\]/)
  const change = { ...item, kind: "change", candidate }
  const assignment = template(change)
  assignment.tests[0]!.checks.push("acceptance")
  const updated = order(change, assignment)
  assert.equal(updated.ref, candidate)
  assert.notEqual(updated.key, request.key)
  assert.throws(() => order(change, mapping), /exact snapshot/)
})

test("unsupported specifications and stale, misleading or executable mappings cannot produce an order", () => {
  for (const patch of [
    { target: "test.invalid" },
    { references: {} },
    { direction: {} },
    { followups: [9202] },
    { criteria: [{ proof: "Test", text: "Wrong proof", observer: "browser" }] },
  ])
    assert.throws(() => template(current(patch)), /unsupported/)
  assert.throws(() => template({ ...item, kind: "change" }), /candidate/)
  assert.throws(() => template({ ...item, candidate }), /candidate/)
  assert.throws(() => order(item, template(item)), /Assign/)
  for (const patch of [{ decisions: "New decision" }, { message: 9202 }, { objective: "New objective" }])
    assert.throws(() => order(current(patch), mapping), /exact snapshot/)
  const test = mapping.tests[0]
  for (const patch of [{ number: 2 }, { text: "Other" }, { command: ["echo"] }, { checks: ["../other"] }])
    assert.throws(() => order(item, { ...mapping, tests: [{ ...test, ...patch }] }), /exact snapshot/)
})

function result(): Work {
  const id = randomUUID(),
    now = new Date().toISOString()
  const request = order(item, mapping)
  const check: CheckSpec = {
    id: "acceptance",
    title: "Agreement",
    cases: [
      { id: "reply", title: "A later reply needs fresh proof", test: "agreement > updates are current" },
    ],
    command: ["node"],
    report: "tap",
    timeout: 10,
  }
  const a = { check: check.id, kind: "candidate" as const }
  const dir = join(temp, id)
  mkdirSync(dir)
  const proof = collect(
    id,
    a,
    dir,
    { exit: 1, setup: "", stderr: "", stdout: "private-output" },
    check,
    item.base,
  )
  return {
    format: "qa.work/v1",
    id,
    started: now,
    submitted: now,
    ended: now,
    verdict: "fail",
    plan: {
      order: request,
      title: request.title!,
      project: "Factory",
      profile: "b".repeat(64),
      checks: [check],
      source: { ref: item.base, commit: item.base, checkout: item.base, trackedChanges: false },
      gaps: request.criteria!.slice(1).map((c) => c.text),
      omitted: [],
    },
    results: [
      {
        id: check.id,
        title: check.title,
        outcome: "fail",
        reason: "One test failed.",
        attempts: [
          {
            ...a,
            ...proof,
            started: now,
            durationMs: 200,
            outcome: "fail",
            reason: "One test failed.",
            exit: 1,
            tests: {
              failed: 1,
              passed: 7,
              skipped: 0,
              failures: ["agreement > updates\nare current"],
              cases: [{ id: "reply", outcome: "fail" }],
            },
          },
        ],
      },
    ],
  }
}

test("the local handoff reports failed names and gaps without raw logs or Factory assessments", () => {
  const w = result(),
    summary = exportBundle(w)
  const text = note(item, mapping, summary)
  assert.equal(note(item, mapping, summary), text)
  for (const expected of [
    w.id,
    item.base,
    hash(summary),
    "agreement > updates are current",
    "acceptance · fail",
    "acceptance/reply · inconclusive",
    "7 passed, 1 failed",
    "Screenshot / browser",
    "Observation",
    "Factory review and acceptance remain separate",
  ])
    assert.ok(text.includes(expected), expected)
  assert.equal(text.match(/unassigned/g)?.length, 2)
  assert.doesNotMatch(text, /private-output|factory evidence|assessments|invocation\.log|\0/)
  assert.ok(Buffer.byteLength(text) < 4 * 1024 * 1024)
  assert.throws(() => note(item, mapping, summary.subarray(0, -1)), /intact/)
  assert.throws(() => note(item, mapping, exportBundle(w, "all")), /summary ZIP/)
})

test("the same title cannot substitute for the requested commit, complete order or selected checks", () => {
  const w = result()
  const original = exportBundle(w)
  const changed = current({ objective: "A changed objective" })
  const newMap = template(changed)
  newMap.tests[0]!.checks.push("acceptance")
  assert.equal(order(changed, newMap).title, w.plan.title)
  assert.throws(() => note(changed, newMap, original), /exact unpatched/)
  for (const edit of [
    (x: Work) => {
      x.plan.source.commit = candidate
    },
    (x: Work) => {
      x.plan.source.patch = { origin: "tracked", sha256: "c".repeat(64), tree: candidate, size: 10, files: 1 }
    },
    (x: Work) => {
      x.plan.order.confirm = false
    },
    (x: Work) => {
      x.plan.checks.push({ ...x.plan.checks[0]!, id: "other" })
    },
  ]) {
    const changed = structuredClone(w)
    edit(changed)
    assert.throws(() => note(item, mapping, exportBundle(changed)), /exact unpatched/)
  }
})
