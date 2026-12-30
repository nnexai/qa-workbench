import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import type { Listing } from "../src/model.ts"
import { mergeResults, newerRuns, withOlder, type Report } from "../src/result-list.ts"
import type { RunReport } from "../src/verify/records.ts"

const at = (hour: number) => new Date(Date.UTC(2030, 0, 1, hour)).toISOString()
function run(hour: number, verdict: Listing["verdict"], more: Partial<Listing> = {}): Listing {
  return {
    id: randomUUID(), started: at(hour), ended: verdict === "running" ? undefined : at(hour + 0.1), verdict,
    coverage: { reached: 2, required: 2, missing: [] }, goal: "Buy a book", target: "shop",
    counts: { pass: 1, fail: 0, review: 0, inconclusive: 0 }, effect: "inspect", widths: [390, 1280], ...more,
  }
}
function report(hour: number, more: Partial<Report> = {}): Report {
  return {
    id: randomUUID(), title: "Release", started: at(hour), ended: at(hour + 0.2), status: "pass", attention: false,
    newer: undefined, targets: [{ kind: "environment", id: "shop", title: "shop", status: "pass" }], checks: undefined,
    progress: undefined, repeatable: true, ...more,
  } as Report
}
const link = (r: Report, ...runs: Listing[]): RunReport => ({
  id: r.id, title: r.title, status: "pass", targets: [{ kind: "environment", id: "shop", runs: runs.map((x) => x.id) }],
})

test("a report holds its own runs and every other run keeps a row", () => {
  const [good, bad, alone, old, live] = [run(2, "pass"), run(2, "fail"), run(4, "pass"), run(1, "pass"), run(0, "running")]
  const release = report(3)
  const earlier = report(1)
  const { entries } = mergeResults([release], [alone, good, bad, old, live], [link(release, good, bad), link(earlier, old)])
  assert.deepEqual(entries.map((e) => e.id), [live.id, alone.id, release.id, old.id])
  const row = entries[2]!
  assert("report" in row)
  // Problems lead. The report keeps its own status whatever its runs say.
  assert.deepEqual([row.runs.map((r) => r.id), row.status], [[bad.id, good.id], "pass"])
  // A report outside this list still names itself on its run.
  const orphan = entries[3]!
  assert("run" in orphan)
  assert.equal(orphan.parent?.id, earlier.id)
  // Removing a report leaves its runs behind as evidence of their own.
  assert.equal(mergeResults([], [good, bad], []).entries.length, 2)
  // A removed run leaves the report. An interruption is placed when it began.
  const stopped = report(1, { status: "interrupted", ended: at(9) })
  const next = mergeResults([stopped, release], [good], [link(release, good, bad)]).entries
  assert.deepEqual(next.map((e) => e.id), [release.id, stopped.id])
  assert.equal("report" in next[0]! && next[0].runs.length, 1)
})

test("only the same saved test or an exact repeat settles a failed run", () => {
  const checkout = { saved: "checkout", definition: "original" }
  const failed = run(1, "fail", checkout)
  const settledBy = (newer: Listing, older = failed) => newerRuns([newer, older]).get(older.id)?.status
  assert.equal(settledBy(run(2, "pass", checkout)), "pass")
  assert.equal(settledBy(run(2, "fail", checkout)), "fail")
  assert.equal(settledBy(run(2, "pass", { previous: failed.id, definition: "original" })), "pass")
  for (const other of [
    {}, { ...checkout, saved: "checkout-guest" }, { ...checkout, widths: [390] }, { ...checkout, target: "staging" },
    { ...checkout, goal: "Open the page" }, { ...checkout, started: at(0) },
    // The test was edited, or its evidence can no longer say what it checked.
    { ...checkout, definition: "edited" }, { saved: "checkout" },
    { ...checkout, coverage: { reached: 1, required: 1, missing: [] } },
    { ...checkout, mark: { title: "", note: "", pinned: false, revision: randomUUID(), correction: { reason: "wrong-expectation" as const } } },
    { previous: failed.id }, { previous: failed.id, definition: "new-setup" },
    { previous: failed.id, definition: "original", widths: [1280] },
  ])
    assert.equal(settledBy(run(2, "pass", other)), undefined, JSON.stringify(other))
  for (const verdict of ["inconclusive", "cancelled", "running"] as const)
    assert.equal(settledBy(run(2, verdict, checkout)), undefined, verdict)
  assert.equal(settledBy(run(2, "pass", { saved: "checkout" }), run(1, "fail", { saved: "checkout" })), undefined)

  // Follow repeats of repeats and report the latest answer.
  const first = run(1, "fail", { definition: "first" })
  const second = run(2, "inconclusive", { previous: first.id, definition: "first" })
  const third = run(3, "pass", { previous: second.id, definition: "first" })
  const { entries } = mergeResults([], [third, second, first])
  assert.deepEqual(entries.map((e) => [e.attention, e.newer?.id]), [[false, undefined], [false, third.id], [false, third.id]])
  // A withdrawn expectation needs no attention and a loop cannot hang the page.
  const withdrawn = run(1, "fail", { mark: { title: "", note: "", pinned: true, revision: randomUUID(), correction: { reason: "wrong-expectation" } } })
  assert.equal(mergeResults([], [withdrawn]).entries[0]!.attention, false)
  const [a, b] = [run(1, "pass", checkout), run(2, "pass", checkout)]
  a.previous = b.id
  b.previous = a.id
  assert.equal(newerRuns([a, b]).size, 1)
})

test("pins inside a report stay reachable and older reports never bring back a removed one", () => {
  const mark = { title: "Baseline", note: "", pinned: true, revision: randomUUID() }
  const pinned = run(1, "pass", { mark })
  const release = report(2)
  const merged = mergeResults([release], [pinned], [link(release, pinned)])
  assert.deepEqual(merged.entries.map((e) => e.id), [release.id])
  assert.deepEqual(merged.pinned.map((e) => [e.title, e.parent?.id]), [["Baseline", release.id]])

  const [newest, removed, oldest, before] = [report(9), report(8), report(7), report(3)]
  assert.deepEqual(withOlder([newest, oldest], [newest, removed, oldest, before]).map((r) => r.id), [newest.id, oldest.id, before.id])
})
