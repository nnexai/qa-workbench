import "./support.ts"
import { linux } from "./work-fixture.ts"
import { invoice } from "./work-invoice.ts"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { pack } from "../src/proof-zip.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { checkedResult } from "../src/verify/result.ts"
import { auditEvidence, evidenceDir } from "../src/work/artifacts.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { testChanges } from "../src/work/movement.ts"
import { hash } from "../src/work/projects.ts"
import { judge } from "../src/work/reports.ts"
import { work } from "../src/work/store.ts"
import { receipt } from "../src/work/summary.ts"
import type { Attempt } from "../src/work/types.ts"

function observed(kind: Attempt["kind"], names: string[], failed: number[]) {
  const report = [
    "TAP version 13",
    ...names.map((name, i) => (failed.includes(i) ? "not " : "") + "ok " + (i + 1) + " - " + name),
    "1.." + names.length,
    "# tests " + names.length,
    "# suites 0",
    "# pass " + (names.length - failed.length),
    "# fail " + failed.length,
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "# duration_ms 1",
  ].join("\n")
  return { kind, ...judge({ report: "tap" }, failed.length ? 1 : 0, report, "") }
}

test("individual comparisons need the same suite, full unique failures and a matching repeat", () => {
  const names = ["total", "tax", "refund", "currency"]
  const base = observed("reference", names, [0, 1])
  const candidate = observed("candidate", names, [1, 2])
  const confirm = observed("confirmation", names.toReversed(), [1, 2])
  assert.deepEqual(testChanges([candidate, confirm, base]), {
    nowPassing: ["total"],
    stillFailing: ["tax"],
    newFailures: ["refund"],
  })
  assert.equal(testChanges([candidate, base]), undefined)
  assert.equal(testChanges([candidate, observed("confirmation", names, [0, 1]), base]), undefined)
  assert.equal(
    testChanges([candidate, confirm, observed("reference", ["other", ...names], [0, 1])]),
    undefined,
  )
  assert.equal(testChanges([candidate, { ...confirm, issues: ["file missing"] }, base]), undefined)
  assert.equal(
    testChanges([candidate, confirm, { ...base, tests: { ...base.tests!, failureIds: undefined } }]),
    undefined,
  )
  const long = ["a".repeat(220) + "1", "a".repeat(220) + "2"]
  const repeated = ["total", "total"]
  for (const list of [long, repeated])
    assert.equal(
      testChanges([
        observed("candidate", list, [0]),
        observed("confirmation", list, [0]),
        observed("reference", list, [1]),
      ]),
      undefined,
    )
  const many = Array.from({ length: 21 }, (_, i) => "example " + i)
  assert.equal(
    testChanges([
      observed("candidate", many, []),
      observed(
        "reference",
        many,
        many.map((_, i) => i),
      ),
    ]),
    undefined,
  )
})

test(
  "equal totals expose a new regression, a remaining failure and a recovery across CLI and offline proof",
  { ...linux, timeout: 60000 },
  async () => {
    const { order, partial } = invoice("movement")
    partial()
    const input = { format: "qa.verify/v1", projects: [{ ...order, against: undefined }] }
    const measurement = await execute({ input, change: "tracked" })
    const { result } = measurement
    assert.equal(result.verdict, "fail")
    const target = result.items[0]!
    const original = work(target.work!)
    const changed = structuredClone(original)
    changed.results[1]!.attempts[0]!.tests!.failureIds![0] = "0".repeat(64)
    assert.equal(auditEvidence(changed).intact, false)
    assert.throws(() => exportBundle(changed))
    const row = target.rows.find((r) => r.id === "amounts")!
    assert.equal(row.comparison, "uncertain")
    const moved = { nowPassing: ["total"], stillFailing: ["tax"], newFailures: ["refund"] }
    assert.deepEqual(row.movement, moved)
    const check = receipt(original).checks.find((c) => c.id === "amounts")!
    assert.deepEqual(check.movement, moved)
    assert.deepEqual(check.diagnostics?.find((d) => d.test === "refund")?.values, {
      expected: "-2500",
      actual: "2500",
    })
    assert.deepEqual((await open(result.id)).verified!.result.items[0]!.rows[1]!.movement, moved)
    const combined = makeBundle(measurement)
    assert.equal(verifyPackage(combined).intact, true)
    const clean = exportBundle(original)
    assert.equal(verifyBundle(clean).intact, true)
    for (const archive of [combined, clean]) {
      const unpacked = unzipSync(archive)
      for (const name of ["index.html", "brief.md"]) {
        const body = Buffer.from(unpacked[name]!).toString()
        for (const text of ["New failures", "Still failing", "Now passing"]) assert.ok(body.includes(text))
        assert.ok(!body.includes("-2500"))
      }
    }
    const altered = structuredClone(result)
    altered.items[0]!.rows[1]!.movement!.newFailures = []
    assert.throws(() => checkedResult(altered))
    const files = unzipSync(clean)
    const data = JSON.parse(Buffer.from(files["receipt.json"]!).toString())
    const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString())
    data.checks[1].movement.nowPassing = ["currency"]
    const bytes = Buffer.from(JSON.stringify(data))
    Object.assign(
      manifest.files.find((f: { path: string }) => f.path === "receipt.json"),
      { size: bytes.length, sha256: hash(bytes) },
    )
    assert.equal(
      verifyBundle(
        pack({ ...files, "receipt.json": bytes, "manifest.json": Buffer.from(JSON.stringify(manifest)) }),
      ).intact,
      false,
    )
    rmSync(evidenceDir(target.work!), { recursive: true })
    const lost = (await open(result.id)).verified!.result
    assert.equal(lost.items[0]!.rows[1]!.movement, undefined)
    assert.equal(receipt(work(target.work!)).checks[1]!.movement, undefined)
  },
)
