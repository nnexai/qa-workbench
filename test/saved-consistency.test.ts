import "./support.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { savedTestsHandoff } from "../src/collection-handoff.ts"
import { editCollection, getCollection, storeTest } from "../src/collections.ts"
import { handoff, type Handoff } from "../src/handoff.ts"
import { rateLab, readEvaluation, resolveLab } from "../src/lab-store.ts"
import { configDir, getRun, init, read, runPath, saveConfig, write } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { configSchema } from "../src/model.ts"
import { frozen, plan } from "../src/plan.ts"
import { summary } from "../src/results.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { reopen } from "../src/verify/reopen.ts"
import { verify } from "../src/verify/run.ts"

init()
const file = join(configDir, "state.json")
const state = { title: "Release state", kind: "file", format: "json", file }
saveConfig(configSchema.parse({ environments: { local: { sources: { state } } } }))
write(file, { version: 5 })

async function measure(name: string, value = 5) {
  editCollection({ op: "create", id: name, title: name })
  const p = await plan({
    goal: "Check the release version",
    target: "local",
    usePi: false,
    probes: [
      {
        id: "version",
        title: "Check version",
        read: { op: "equals", source: "state", path: "/version", value },
      },
    ],
  })
  storeTest([name, frozen(p), p.revision], [name])
  const { result } = await verify({ format: "qa.verify/v1", collections: [name] })
  assert.equal(result.verdict, value === 5 ? "pass" : "fail")
  const run = getRun(result.items[0]!.rows[0]!.run!)
  return {
    run,
    path: join(runPath(run.id), "run.json"),
    report: join(runPath(run.id), "findings.json"),
    saved: () => savedTestsHandoff(getCollection(name)),
    opened: () => reopen(result),
  }
}

test("saved proof requires the original observation even without screenshots", async () => {
  const { run, path, report, saved, opened } = await measure("release")
  const original: Handoff = read(report)
  const row = run.rows[0]!
  for (const change of [
    { title: "Test a different requirement" },
    { actual: "The source did not match the expectation. Its value is hidden." },
    { expected: "/version equals 67." },
    { proof: { ...row.proof, path: "/other" } },
  ]) {
    write(path, { ...run, rows: [{ ...row, ...change }] })
    assert.deepEqual(saved().tests, [{ name: "release", status: "unavailable", reason: "evidence" }])
    assert.equal(opened().result.verdict, "inconclusive")
  }
  const audit = verifyPackage(makeBundle(opened(), "evidence"))
  assert.equal(audit.intact, true)
  assert.equal(audit.ready, false)
  write(path, run)
  assert.equal(saved().ready, true)
  rmSync(report)
  assert.equal(saved().ready, false)
  assert.equal(handoff(getRun(run.id)).run.verdict, "pass", "historical runs remain readable")
  write(report, original)
  assert.equal(opened().result.ready, true)
})

test("a passing saved handoff needs consistent coverage, observations and totals even when every hash matches", async () => {
  const { opened } = await measure("saved-package")
  const valid = opened()
  assert.equal(verifyPackage(makeBundle(valid)).ready, true)
  const different: ((r: Handoff) => void)[] = [
    (r) => (r.passed[0]!.observations[0]!.status = "fail"),
    (r) => (r.passed = []),
    (r) => r.coverage.missing.push("sources/version@run"),
    (r) => (r.coverage.reached = 0),
    (r) => (r.correction = { reason: "wrong-expectation" }),
    (r) => r.findings.push({ ...r.passed[0]!, status: "fail" }),
  ]
  for (const edit of [...different, undefined]) {
    const copy = structuredClone(valid)
    const proof = copy.proofs[0]!
    assert("saved" in proof)
    if (edit) edit(proof.saved.results[0]!.result)
    else proof.saved.summary.failed = 1
    const audit = verifyPackage(makeBundle(copy))
    assert.equal(audit.intact, false, String(edit))
    assert.notEqual(audit.ready, true)
  }
})

test("replacing a failed result and its summary with a pass cannot certify the saved test", async () => {
  const { run, path, saved, opened } = await measure("wrong-version", 6)
  const changed = {
    ...run,
    verdict: "pass" as const,
    rows: run.rows.map((row) => ({ ...row, status: "pass" as const })),
  }
  write(path, changed)
  write(join(runPath(run.id), "summary.json"), summary(changed))
  assert.equal(saved().summary.unavailable, 1)
  assert.equal(opened().result.verdict, "fail")
})

test("older handoff presentation, private feedback and corrections stay separate from the measurements", async () => {
  const { run, report, saved, opened } = await measure("feedback")
  const { id } = run
  const earlier: Handoff = read(report)
  write(report, { ...earlier, cautions: ["Older explanation"], criteria: undefined })
  editMarker({ id, pinned: true, note: "Private note" })
  assert.equal(saved().ready, true)
  rateLab({ id, revision: null, subject: "run", rating: "misleading" })
  assert.equal(saved().summary.needsRecheck, 1)
  assert.equal(opened().result.verdict, "review")
  resolveLab({ id, revision: readEvaluation(run).revision, resolved: true })
  assert.equal(opened().result.ready, true)
  editMarker({ id, correction: { reason: "wrong-expectation" } })
  assert.equal(saved().summary.withdrawn, 1)
  assert.equal(opened().result.verdict, "inconclusive")
  editMarker({ id, correction: null })
  assert.equal(opened().result.ready, true)
})
