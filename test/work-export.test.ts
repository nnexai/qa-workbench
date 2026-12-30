import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { unzipSync, zipSync } from "fflate"
import { PNG } from "pngjs"
import { InputError } from "../src/model.ts"
import { collect, evidenceDir } from "../src/work/artifacts.ts"
import { exportBundle, portableText, verifyBundle } from "../src/work/export.ts"
import { hash } from "../src/work/projects.ts"
import type { Attempt, CheckSpec, Work } from "../src/work/types.ts"

const now = "2026-03-16T10:33:00.000Z"
const spec: CheckSpec = {
  id: "ledger",
  title: "Record & export",
  report: "tap",
  timeout: 10,
  command: ["node", "/home/example/private-command"],
}
const commit = "a".repeat(40),
  base = "b".repeat(40)
const png = PNG.sync.write(new PNG({ width: 2, height: 2 }))
const json = (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString())
const pack = (files: Record<string, Uint8Array>) =>
  Buffer.from(zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }))

function example(): Work {
  const id = randomUUID()
  const check = spec.id
  function attempt(kind: Attempt["kind"]): Attempt {
    const dir = join(temp, id, kind)
    mkdirSync(dir, { recursive: true })
    if (kind === "candidate") {
      mkdirSync(join(dir, "reports", "tmp"), { recursive: true })
      writeFileSync(join(dir, "reports", "tmp", "detail.json"), '{"balance":"private-evidence"}')
      writeFileSync(join(dir, "screen.png"), png)
    }
    const fail = kind !== "reference"
    const exit = fail ? 1 : 0
    const saved = collect(
      id,
      { check, kind },
      dir,
      { exit, setup: "", stdout: "private-output", stderr: "" },
      spec,
      fail ? commit : base,
    )
    assert.equal(saved.issues, undefined)
    return {
      check,
      kind,
      started: now,
      durationMs: 200,
      outcome: fail ? "fail" : "pass",
      exit,
      reason: fail ? "One test failed." : "Passed.",
      ...saved,
      tests: {
        passed: fail ? 1 : 2,
        failed: fail ? 1 : 0,
        skipped: 0,
        failures: fail ? ["<small> adds 2 & 2"] : [],
        diagnostics: fail ? [{ test: "adds", message: "private-diagnostic", location: "test.js" }] : [],
      },
    }
  }
  return {
    id,
    format: "qa.work/v1",
    submitted: now,
    started: now,
    ended: now,
    verdict: "fail",
    plan: {
      order: {
        project: "demo",
        budget: 60,
        confirm: true,
        criteria: [{ text: "Save <two> & verify", checks: [check] }, { text: "Manual review" }],
      },
      profile: "a".repeat(64),
      title: 'Review </title><script>alert("hi")</script> /home/example/title file:///home/example/file',
      project: "Demo",
      source: { ref: "HEAD", commit, checkout: commit, trackedChanges: true },
      reference: { ref: "main", commit: base, checkout: commit, trackedChanges: true },
      checks: [spec, { ...spec, id: "unstarted" }],
      omitted: ["widget"],
      gaps: ["Manual review"],
    },
    results: [
      {
        id: check,
        title: spec.title,
        outcome: "fail",
        reason: "One test failed.",
        attempts: [attempt("candidate"), attempt("confirmation"), attempt("reference")],
        confirmation: "reproduced",
        comparison: "regression",
      },
    ],
  }
}

test("summary exports are repeatable, script-free handoffs with explicit scope and no raw data", () => {
  const w = example()
  const bytes = exportBundle(w)
  assert.deepEqual(bytes, exportBundle(w, "summary"))
  const files = unzipSync(bytes)
  assert.deepEqual(Object.keys(files).sort(), ["brief.md", "index.html", "manifest.json", "receipt.json"])
  assert.deepEqual(verifyBundle(bytes), {
    intact: true,
    id: w.id,
    include: "summary",
    checked: 3,
    evidence: 0,
    logs: 0,
    reasons: [],
  })
  for (const data of Object.values(files))
    assert.doesNotMatch(
      Buffer.from(data).toString(),
      /private-|diagnostics|\/home\/|detail\.json|screen\.png|\.log/,
    )
  const receipt = json(files["receipt.json"]!)
  assert.equal(receipt.format, "qa.work.receipt/v1")
  assert.equal(receipt.id, w.id)
  assert.deepEqual(receipt.tests, { passed: 1, failed: 1, skipped: 0 })
  assert.equal(receipt.criteria[1].outcome, "inconclusive")
  assert.equal(receipt.bundle.attempts.length, 3)
  for (const file of ["index.html", "brief.md"]) {
    const text = Buffer.from(files[file]!).toString()
    assert.doesNotMatch(text, /<script|<small> adds|<two>/i)
    for (const label of [
      "&lt;script&gt;",
      "&lt;small&gt; adds 2 &amp; 2",
      "&lt;two&gt;",
      "reproduced",
      "regression",
      commit,
      base,
      "widget",
      "unstarted",
      "tracked changes",
      "No check assigned",
    ])
      assert.ok(text.includes(label), label)
  }
  assert.equal(w.results[0]!.attempts[0]!.tests?.diagnostics?.[0]?.message, "private-diagnostic")
})

test("evidence mode links the original PNG and JSON, only all includes command logs and excerpts", () => {
  const w = example()
  for (const include of ["evidence", "all"] as const) {
    const bytes = exportBundle(w, include)
    const files = unzipSync(bytes)
    const logs = include === "all" ? 6 : 0
    assert.deepEqual(verifyBundle(bytes), {
      intact: true,
      id: w.id,
      include,
      checked: 5 + logs,
      evidence: 2,
      logs,
      reasons: [],
    })
    const html = Buffer.from(files["index.html"]!).toString()
    assert.match(html, /<img [^>]+src="evidence\/ledger-candidate-03.png"/)
    assert.match(html, /href="evidence\/ledger-candidate-02.json">reports\/tmp\/detail.json<\/a>/)
    assert.deepEqual(Buffer.from(files["evidence/ledger-candidate-03.png"]!), png)
    assert.equal(json(files["evidence/ledger-candidate-02.json"]!).balance, "private-evidence")
    for (const marker of ["private-output", "private-command", "private-diagnostic"])
      assert.equal(bytes.includes(marker), include === "all", marker)
    const manifest = json(files["manifest.json"]!)
    assert.equal(manifest.format, "qa.work.bundle/v1")
    for (const entry of manifest.files) {
      const file = Buffer.from(files[entry.path]!)
      assert.equal(entry.size, file.length)
      assert.equal(entry.sha256, hash(file))
      if (entry.path.startsWith("logs/")) assert.ok(html.includes('href="' + entry.path + '"'))
    }
  }
})

test("exports require completion and separately recheck every original, even for excluded files", () => {
  const w = example()
  assert.throws(() => exportBundle({ ...w, ended: undefined, verdict: "running" }), /finish/)
  assert.throws(() => exportBundle({ ...w, integrity: { recorded: "fail", damaged: ["lost"] } }), InputError)
  assert.throws(() => exportBundle({ ...w, results: [] }), InputError)
  assert.throws(() => exportBundle(w, "unknown" as never), InputError)
  exportBundle(w)
  writeFileSync(join(evidenceDir(w.id), "ledger", "reference", "1"), "private-change")
  assert.throws(() => exportBundle(w), /Missing or changed/)
  assert.throws(() => exportBundle(w, "evidence"), /Missing or changed/)
  const lost = example()
  unlinkSync(join(evidenceDir(lost.id), "ledger", "candidate", "3"))
  for (const mode of ["summary", "evidence", "all"] as const)
    assert.throws(() => exportBundle(lost, mode), /Missing or changed/)
})

test("verification reports damage, missing and extra files, changed mode or ID and invalid ZIP layouts", () => {
  const zip = exportBundle(example(), "evidence")
  function reject(data: Buffer) {
    const audit = verifyBundle(data)
    assert.equal(audit.intact, false)
    assert.equal(audit.reasons.length, 1)
  }
  reject(Buffer.from("not a ZIP"))
  reject(zip.subarray(0, -1))
  const damaged = Buffer.from(zip)
  damaged.write("X", damaged.indexOf("private-evidence"))
  reject(damaged)
  const header = Buffer.from(zip)
  header.write("x", 30) // Only the local filename changed.
  reject(header)
  const oversized = Buffer.from(zip)
  const central = oversized.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  oversized.writeUInt32LE(9 * 1024 * 1024, central + 24)
  reject(oversized)
  const files = unzipSync(zip)
  reject(Buffer.from(zipSync(files, { level: 6 })))
  reject(pack({ ...files, "../extra.txt": Buffer.from("unused") }))
  reject(pack({ ...files, "logs/ledger-candidate-04.log": Buffer.from("unused") }))
  reject(pack({ ...files, "index.html": Buffer.from("<body>changed</body>") }))
  for (const patch of [{ id: randomUUID() }, { format: "unknown" }, { include: "all" }]) {
    const manifest = { ...json(files["manifest.json"]!), ...patch }
    reject(pack({ ...files, "manifest.json": Buffer.from(JSON.stringify(manifest)) }))
  }
  delete files["evidence/ledger-candidate-03.png"]
  reject(pack(files))
  delete files["receipt.json"]
  reject(pack(files))
})

test("the receipt must agree with the inventory even if a damaged receipt has a fresh file hash", () => {
  const files = unzipSync(exportBundle(example(), "evidence"))
  const receipt = json(files["receipt.json"]!)
  const manifest = json(files["manifest.json"]!)
  const update = () => {
    const bytes = Buffer.from(JSON.stringify(receipt))
    const entry = manifest.files.find((f: { path: string }) => f.path === "receipt.json")
    Object.assign(entry, { size: bytes.length, sha256: hash(bytes) })
    return verifyBundle(
      pack({ ...files, "manifest.json": Buffer.from(JSON.stringify(manifest)), "receipt.json": bytes }),
    )
  }
  assert.equal(update().intact, true)
  receipt.bundle.files[0].kind = "reference"
  assert.equal(update().intact, false)
  receipt.bundle.files[0].kind = "candidate"
  receipt.bundle.attempts.shift()
  assert.equal(update().intact, false)
})

test("exports hide temporary folders on Linux and macOS but keep app routes", () => {
  for (const path of ["/tmp/qa-1/a.png", "/private/tmp/qa-phone-abc123/tmp", "/var/folders/zz/zyx_n0/T/qa-1", "/private/var/folders/zz/zyx_n0/T/qa-1"])
    assert.equal(portableText("Stopped at " + path + " early"), "Stopped at [local path] early")
  for (const route of ["/private/orders", "/var/items", "https://app.example/tmp/a"]) assert.equal(portableText(route), route)
})
