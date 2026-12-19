import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { writeFileSync, readFileSync } from "node:fs"
import { compareDocument, type Comparison } from "../src/document-checks.ts"
import { readSchema } from "../src/evidence-spec.ts"
import { configDir, init, saveConfig, runPath } from "../src/local.ts"
import { configSchema } from "../src/model.ts"
import { plan } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { changeSummary } from "../src/insights.ts"
import { handoff } from "../src/handoff.ts"
import { reviewPacket } from "../src/lab.ts"
init()
const ctx = { clean: (s: string) => s, resolveField: () => "ExpectedCanary", showValues: true }
const read = {
  source: "output",
  op: "equals",
  value: "ready",
  items: { mode: "all", path: "/state" },
} as const
const ready = { state: "ready" }
const wrong = { state: "waiting" }

test("whole-list comparisons have explicit empty and unknown semantics without silently sampling", () => {
  const data = [{ ...ready }, { ...wrong }, {}]
  function check(list: unknown, mode: "all" | "any" | "none") {
    return compareDocument(list, { ...read, items: { ...read.items, mode } }, ctx)
  }
  assert.equal(check(data, "all").ok, false)
  assert.equal(check(data, "any").ok, true)
  assert.equal(check(data, "none").ok, false)
  assert.deepEqual(check(data, "all").items, {
    mode: "all",
    path: "/state",
    example: 2,
    total: 3,
    matched: 1,
    unreadable: 1,
    firstUnreadable: 3,
  })
  assert.match(check([ready, { state: null }], "all").actual, /Item 2 had a null value/)
  assert.match(check([wrong], "none").actual, /No excluded values/)
  assert.equal(check([ready, {}], "all").ok, undefined)
  assert.equal(check([wrong, {}], "any").ok, undefined)
  assert.equal(check([wrong, { state: 17 }], "none").ok, undefined)
  assert.equal(check([wrong], "none").ok, true)
  assert.equal(check([wrong], "any").ok, false)
  assert.equal(check([], "any").ok, false)
  for (const mode of ["all", "none"] as const) assert.equal(check([], mode).ok, undefined)
  assert.throws(() => check({}, "all"), /No list/)
  const entries = Array(25000).fill(ready)
  entries[24998] = wrong
  const result = check(entries, "all")
  assert.equal(result.ok, false)
  assert.equal(result.items?.example, 24999)
  assert.match(result.actual, /24999 of 25000 items matched.*24999.*waiting/)
})
test("array comparisons support typed scalars, nested fields, presence and masked user data", () => {
  const run = (doc: unknown, r: Comparison) => compareDocument(doc, r, ctx)
  assert.equal(run([true, false], { op: "equals", value: false, items: { mode: "any" } }).ok, true)
  assert.equal(run([7, 9], { op: "at-most", value: 8, items: { mode: "all" } }).ok, false)
  assert.equal(run(["3"], { op: "at-least", value: 2, items: { mode: "all" } }).ok, undefined)
  assert.equal(run([[0], [2]], { op: "count", value: 1, items: { mode: "all" } }).ok, true)
  assert.equal(run([{ a: {} }], { op: "missing", items: { mode: "all", path: "/a/k" } }).ok, true)
  assert.equal(run([{ a: null }], { op: "missing", items: { mode: "all", path: "/a/k" } }).ok, undefined)
  assert.equal(run([{ x: null }], { op: "exists", items: { mode: "all", path: "/x" } }).ok, true)
  assert.equal(
    run(
      { rows: [{ "x/y": "hello" }] },
      { path: "/rows", op: "contains", value: "ell", items: { mode: "any", path: "/x~1y" } },
    ).ok,
    true,
  )
  for (const r of [
    { ...read, from: "id", value: undefined },
    { ...read, items: { mode: "all" as const, path: "/token" } },
  ]) {
    const summary = run([{ state: "DisplayCanary", token: "DisplayCanary" }], r)
    assert.equal(summary.ok, false)
    assert(summary.hidden)
    assert(!JSON.stringify(summary).includes("Canary"))
  }
  for (const invalid of [
    { ...read, op: "status", value: 200 },
    { ...read, items: { mode: "many" } },
    { ...read, items: { mode: "all", path: "/prototype" } },
    { source: "output", op: "missing", items: { mode: "all" } },
  ]) {
    assert(!readSchema.safeParse(invalid).success)
  }
})
test("a CSV check tracks row counts and a safe counterexample across fixes, changed lengths and inconclusive reruns", async () => {
  const file = join(configDir, "list.csv")
  const target = "lists"
  saveConfig(
    configSchema.parse({
      environments: {
        [target]: {
          allowModels: true,
          sources: {
            output: { kind: "file", title: "Output", file, format: "csv" },
          },
        },
      },
    }),
  )
  const make = (mode: string) =>
    plan({
      target,
      goal: "Every state should be ready.",
      probes: [{ id: "all-ready", title: "Ready items", read: { ...read, items: { mode, path: "/state" } } }],
    })
  const p = await make("all")
  writeFileSync(file, "label,state\nA,ready\nB,PrivateCanary\n")
  const first = await start(p).done
  assert.equal(first.verdict, "fail")
  const proof = first.rows[0]!.proof!
  assert.equal(proof.items!.example, 2)
  assert(proof.hidden)
  assert.match(first.rows[0]!.actual, /1 of 2 rows.*Row 2.*hidden/)
  assert.deepEqual(reviewPacket(first.id).packet.observations[0]!.source!.items, proof.items)
  assert.deepEqual(handoff(first).findings[0]!.observations[0]!.proof!.items, proof.items)
  for (const name of ["run.json", "findings.json", "report.html", "brief.md"]) {
    assert(!readFileSync(join(runPath(first.id), name), "utf8").includes("PrivateCanary"))
  }
  writeFileSync(file, "label,state\nA,ready\nB,ready\nC,ready\n")
  const fixed = await start(replay(first.id), { previous: first.id }).done
  assert.equal(fixed.verdict, "pass")
  assert.equal(fixed.rows[0]!.proof?.items?.matched, 3)
  assert.equal(changeSummary(fixed)?.recheck?.items[0]?.change, "nowPassing")
  const weaker = await start(await make("any"), { previous: first.id }).done
  assert.equal(weaker.verdict, "pass")
  assert(!changeSummary(weaker)?.recheck?.items.some((x) => x.change === "nowPassing"))
  writeFileSync(file, "label,state\n")
  const empty = await start(replay(first.id), { previous: first.id }).done
  assert.equal(empty.verdict, "inconclusive")
  assert.equal(empty.coverage.reached, 0)
})
