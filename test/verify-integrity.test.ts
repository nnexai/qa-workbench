import "./support.ts"
import { linux } from "./work-fixture.ts"
import { register } from "./verify-fixture.ts"
import assert from "node:assert/strict"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { unzipSync } from "fflate"
import { pack } from "../src/proof-zip.ts"
import { execute, open } from "../src/verify/jobs.ts"
import { makeBundle, verifyPackage } from "../src/verify/bundle.ts"
import { record } from "../src/verify/records.ts"
import { checkedResult, totals, type Verification } from "../src/verify/result.ts"
import { auditEvidence, workDir } from "../src/work/artifacts.ts"
import { exportBundle, verifyBundle } from "../src/work/export.ts"
import { hash } from "../src/work/projects.ts"
import { work } from "../src/work/store.ts"
import type { Work } from "../src/work/types.ts"

const input = (...ids: string[]) => ({
  input: { format: "qa.verify/v1", projects: ids.map((project) => ({ project })) },
})

test(
  "a corrupted result cannot drop the failed project, replace the work link or lose a pass's proof",
  linux,
  async () => {
    register("first")
    register("second", "no")
    const { result } = await execute(input("first", "second"))
    const { id } = result
    assert.equal(result.verdict, "fail")
    const db = new DatabaseSync(join(workDir, "verifications.sqlite"))
    try {
      const original = db.prepare("SELECT progress,result FROM verification WHERE id=?").get(id)!
      function write(edit: (v: Verification) => void, legacy = false) {
        const changed = JSON.parse(String(original.result))
        edit(changed)
        const progress = JSON.parse(String(original.progress))
        if (legacy) delete progress.digest
        db.prepare("UPDATE verification SET result=?,progress=? WHERE id=?").run(
          JSON.stringify(changed),
          JSON.stringify(progress),
          id,
        )
      }
      write((r) => r.items.pop())
      assert.throws(() => record(id), /changed/)
      write((r) => (r.items[0]!.title = "Later label"))
      assert.throws(() => record(id), /changed/)
      // Results saved before the checksum are checked against the original
      // target list and recorded verdict, even after recomputing the totals.
      write((r) => r.items.pop(), true)
      assert.throws(() => record(id), /totals/)
      write((r) => {
        r.items.pop()
        Object.assign(r, totals(r.items))
      }, true)
      assert.throws(() => record(id), /matched/)
      write((r) => (r.items[0]!.work = randomUUID()), true)
      assert.throws(() => record(id), /matched/)
      write((r) => delete r.items[0]!.proof, true)
      assert.throws(() => record(id), /proof/)
      write((r) => (r.items[0]!.rows = []), true)
      assert.throws(() => record(id), /proof/)
      write(() => {}, true)
      assert.equal((await open(id)).verified?.result.verdict, "fail")
      const v = checkedResult(record(id).result)
      assert.equal(verifyPackage(makeBundle((await open(v.id)).verified!)).verdict, "fail")
    } finally {
      db.close()
    }
  },
)

test(
  "passing work requires a successful original attempt and matching transcript and test counts",
  linux,
  async () => {
    register("consistent")
    const done = await execute(input("consistent"))
    const { result } = done
    const w = result.items[0]!.work!
    assert.equal(result.ready, true)
    const db = new DatabaseSync(join(workDir, "queue.sqlite"))
    const raw = String(db.prepare("SELECT detail FROM work WHERE id=?").get(w)!.detail)
    const write = (text: string) => db.prepare("UPDATE work SET detail=? WHERE id=?").run(text, w)
    try {
      const edits: ((v: Work) => void)[] = [
        (v) => (v.results[0]!.attempts[0]!.outcome = "fail"),
        (v) => (v.results[0]!.attempts[0]!.exit = 1),
        (v) => v.results[0]!.attempts[0]!.tests!.skipped++,
        (v) => v.results[0]!.attempts[0]!.tests!.failed++,
        (v) => (v.results[0]!.attempts[0]!.tests!.cases = [{ id: "extra", outcome: "fail" }]),
        (v) => (v.results[0]!.attempts[0]!.kind = "reference"),
        (v) => (v.results[0]!.attempts = []),
        (v) => (v.results = []),
        (v) => (v.results[0]!.comparison = "unchanged"),
      ]
      for (const edit of edits) {
        const x: Work = JSON.parse(raw)
        edit(x)
        write(JSON.stringify(x))
        const tested = work(w)
        assert.notEqual(tested.verdict, "pass", String(edit))
        assert.equal(auditEvidence(tested).intact, false)
        const read = (await open(result.id)).verified!
        assert.equal(read.result.verdict, "inconclusive")
        assert.equal(verifyPackage(makeBundle(read)).ready, false)
      }
      // A plausible but inflated counter also has to agree with the actual TAP log.
      const extra: Work = JSON.parse(raw)
      extra.results[0]!.attempts[0]!.tests!.passed++
      write(JSON.stringify(extra))
      assert.equal(work(w).verdict, "inconclusive")
      assert.equal(auditEvidence(work(w)).intact, false)
      assert.equal((await open(result.id)).verified?.result.ready, false)
      write(raw)
      assert.equal(auditEvidence(work(w)).intact, true)
      assert.deepEqual(makeBundle((await open(result.id)).verified!), makeBundle(done))
    } finally {
      write(raw)
      db.close()
    }
  },
)

test("an intact inventory cannot certify a passing archive with contradictory attempts", linux, async () => {
  register("package")
  const { result } = await execute(input("package"))
  const w = work(result.items[0]!.work!)
  const data = exportBundle(w)
  assert.equal(verifyBundle(data).intact, true)
  function changed(edit: (v: any) => void) {
    const files = unzipSync(data)
    const result = JSON.parse(Buffer.from(files["receipt.json"]!).toString())
    edit(result)
    const value = (files["receipt.json"] = Buffer.from(JSON.stringify(result)))
    const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString())
    const file = manifest.files.find((f: { path: string }) => f.path === "receipt.json")
    file.sha256 = hash(value)
    file.size = value.length
    files["manifest.json"] = Buffer.from(JSON.stringify(manifest))
    return verifyBundle(pack(files))
  }
  for (const edit of [
    (v: any) => (v.bundle.attempts[0].outcome = "fail"),
    (v: any) => (v.bundle.attempts[0].tests.failed = 1),
    (v: any) => (v.bundle.attempts[0].tests.skipped = 1),
    (v: any) => (v.bundle.attempts[0].tests.cases = [{ id: "orphan", outcome: "fail" }]),
    (v: any) => (v.checks[0].outcome = "fail"),
    (v: any) => (v.checks[0].attempts = 2),
    (v: any) => v.tests.passed++,
    (v: any) => v.checks.push(v.checks[0]),
    (v: any) => (v.gaps = ["Independent evidence"]),
    (v: any) => (v.criteria = [{ text: "pass", checks: ["missing"], outcome: "pass" }]),
  ])
    assert.equal(changed(edit).intact, false, edit.toString())
})
