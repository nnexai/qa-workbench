import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { unzipSync } from "fflate"
import { init, root, runPath, write } from "../src/local.ts"
import {
  archive,
  exportTo,
  handoff,
  handoffSchema,
  markdown,
  saveHandoff,
  schemaDocument,
} from "../src/handoff.ts"
import { plan } from "../src/plan.ts"
import {
  collectionHandoff,
  collectionSchema,
  exportArchive,
  exportMarkdown,
  saveExport,
} from "../src/collection-handoff.ts"
import { editMarker } from "../src/marker.ts"
import { coverage, summary } from "../src/results.ts"
import type { Run, Row } from "../src/model.ts"

init()
async function example(): Promise<Run> {
  const p = await plan({
    target: "https://site.invalid/private",
    goal: "Editor <title> at https://site.invalid/private",
    checks: ["layout", "keyboard"],
    widths: [320, 1024],
  })
  p.account = "account-canary"
  p.fixture = "fixture-canary"
  const row: Row = {
    check: "layout",
    id: "layout",
    time: Date.now(),
    width: 320,
    title: "Draft editor",
    status: "fail",
    expected: "Editor fits",
    actual: "Clipped on the right",
    steps: ["Open the editor", "Type a title"],
    advice: "Keep controls visible.",
    evidence: "shot-1.png",
  }
  const r: Run = {
    id: randomUUID(),
    started: new Date().toISOString(),
    ended: new Date().toISOString(),
    plan: p,
    verdict: "fail",
    rows: [
      row,
      { ...row, width: 1024, status: "pass", actual: "No clipping", evidence: undefined },
      {
        ...row,
        id: "keyboard",
        check: "keyboard",
        status: "pass",
        title: "Focus",
        actual: "Visible",
        evidence: undefined,
      },
    ],
    events: [{ kind: "agent", at: Date.now(), text: "timeline-canary" }],
    notes: { reviewer: "model-canary" },
    coverage: { required: 0, reached: 0, missing: [] },
  }
  r.coverage = coverage(r)
  const dir = runPath(r.id)
  write(join(dir, "run.json"), r)
  write(join(dir, "summary.json"), summary(r))
  writeFileSync(join(dir, "shot-1.png"), "example bytes")
  writeFileSync(join(dir, "shot-2.png"), "unreferenced")
  return r
}

test("agent handoff separates observations from suggestions and preserves negative and positive evidence", async () => {
  const r = await example(),
    b = handoff(r),
    md = markdown(b)
  assert.equal(b.format, "qa-workbench/v1")
  assert.equal(b.run.signedInRequested, true)
  assert.equal(b.findings.length, 1)
  assert.equal(b.passed.length, 1)
  assert.deepEqual(
    b.findings[0]!.observations.map((o) => [o.ref, o.status]),
    [
      ["layout/layout@320", "fail"],
      ["layout/layout@1024", "pass"],
    ],
  )
  assert.deepEqual(b.coverage.missing, ["keyboard/keyboard @ 1024px"])
  assert.match(md, /3\/4 required/)
  assert.match(md, /1\. Open the editor/)
  assert.match(md, /&lt;title&gt;/)
  for (const s of [
    "site.invalid",
    "account-canary",
    "fixture-canary",
    "model-canary",
    "timeline-canary",
    "unreferenced",
    "<title>",
  ])
    assert(!md.includes(s))
  assert(!JSON.stringify(b).includes("canary"))
  assert(!JSON.stringify(b).includes("site.invalid"))
  assert.equal(
    b.findings[0]!.observations[0]!.evidence!.sha256,
    createHash("sha256").update("example bytes").digest("hex"),
  )
  const schema = schemaDocument()
  assert.equal(schema.type, "object")
  // Strict JSON Schema consumers require a local type on constrained values.
  const walk = (item: unknown) => {
    if (!item || typeof item !== "object") return
    if ("pattern" in item) assert.equal((item as { type?: string }).type, "string")
    if ("exclusiveMinimum" in item) assert.equal((item as { type?: string }).type, "number")
    Object.values(item).forEach(walk)
  }
  walk(schema)
  assert.throws(() => handoffSchema.parse({ ...b, format: "unknown" }))
  assert.throws(() => handoff({ ...r, verdict: "running" }), /finish/)
  saveHandoff(r)
  assert.equal(readFileSync(join(runPath(r.id), "brief.md"), "utf8"), md)
  assert.deepEqual(JSON.parse(readFileSync(join(runPath(r.id), "findings.json"), "utf8")), b)
  assert.equal(statSync(join(runPath(r.id), "brief.md")).mode & 0o777, 0o600)
})
test("portable exports only include referenced screenshots on request and do not replace files", async () => {
  const r = await example(),
    b = handoff(r)
  const files = ["brief.md", "findings.json", "findings.schema.json"]
  assert.deepEqual(Object.keys(unzipSync(archive(b))).sort(), files)
  const path = exportTo(b, join(temp, "out"))
  assert.deepEqual(readdirSync(path).sort(), files)
  assert.throws(() => exportTo(b, path), /never replaced/)
  const zip = exportTo(b, join(temp, "out.zip"), true)
  const bundle = unzipSync(readFileSync(zip))
  assert.deepEqual(Object.keys(bundle).sort(), [...files, "shot-1.png"])
  assert.equal(Buffer.from(bundle["shot-1.png"]!).toString(), "example bytes")
  assert.equal(statSync(zip).mode & 0o777, 0o600)
  writeFileSync(join(runPath(r.id), "shot-1.png"), "changed")
  assert.throws(() => archive(b, true), /changed/)
})

test("a collection selects one actual result per goal and target and isolates its evidence", async () => {
  const [first, latest, other, outside, pending, cancelled] = await Promise.all([
    example(),
    example(),
    example(),
    example(),
    example(),
    example(),
  ] as const)
  first.started = new Date(Date.parse(latest.started) - 5000).toISOString()
  first.plan.widths = [320, 1024, 1440]
  other.plan.target = "https://elsewhere.invalid/team"
  outside.plan.goal = "outside-canary"
  outside.started = new Date(Date.parse(latest.started) + 5000).toISOString()
  write(join(runPath(other.id), "run.json"), other)
  write(join(runPath(outside.id), "run.json"), outside)
  writeFileSync(join(runPath(other.id), "shot-1.png"), "different bytes")
  editMarker({ id: latest.id, title: "title-canary", note: "note-canary", pinned: true })
  const history = [
    summary(first),
    summary(latest),
    summary(other),
    summary(outside),
    summary({ ...pending, ended: undefined, verdict: "running" }),
    summary({ ...cancelled, verdict: "cancelled" }),
  ]
  const group = {
    runs: [first.id, latest.id, other.id, pending.id, cancelled.id, randomUUID()],
    title: "group-canary",
    description: "description-canary",
  }
  const b = collectionHandoff(group, history)
  assert.equal(b.format, "qa-workbench/collection-v1")
  assert.deepEqual(b.skipped, { earlier: 1, cancelled: 1, running: 1, unavailable: 1 })
  assert.deepEqual(new Set(b.results.map((r) => r.result.run.id)), new Set([latest.id, other.id]))
  assert.deepEqual(b.results.find((r) => r.result.run.id === latest.id)?.earlierWidths, [1440])
  assert(!JSON.stringify(b).includes("canary"))
  assert(!JSON.stringify(b).includes(".invalid"))
  assert(!exportMarkdown(b).includes("canary"))
  assert.match(exportMarkdown(b), /Clipped on the right/)
  const text = unzipSync(exportArchive(b))
  assert(!Object.keys(text).some((f) => f.endsWith(".png")))
  assert(text["findings.schema.json"])
  const data = JSON.parse(Buffer.from(text["findings.json"]!).toString())
  assert.deepEqual(collectionSchema.parse(data), b)
  const files = unzipSync(exportArchive(b, true))
  for (const r of [latest, other]) {
    const dir = "runs/" + r.id + "/"
    assert(files[dir + "brief.md"] && files[dir + "findings.json"] && files[dir + "findings.schema.json"])
    assert(Buffer.from(files[dir + "shot-1.png"]!).equals(readFileSync(join(runPath(r.id), "shot-1.png"))))
    assert(!files[dir + "shot-2.png"])
  }
  const path = saveExport(b, join(temp, "group-output"), true)
  assert.equal(statSync(join(path, "runs", other.id, "shot-1.png")).mode & 0o777, 0o600)
  assert.throws(() => saveExport(b, path, true), /never replaced/)
  editMarker({ id: latest.id, correction: { reason: "wrong-expectation", correctedBy: outside.id } })
  const current = collectionHandoff(group, history)
  assert.deepEqual(current.withdrawn, [{ id: latest.id, correctedBy: outside.id }])
  assert.deepEqual(
    current.results.map((r) => r.result.run.id),
    [other.id],
  )
  assert(!exportMarkdown(current).includes("outside-canary"))
  assert(!exportMarkdown(current).includes(first.id))
  writeFileSync(join(runPath(other.id), "shot-1.png"), "unexpected change")
  assert.throws(() => exportArchive(current, true), /changed/)
})
test("CLI exports a versioned record or Markdown without starting another browser run", async () => {
  const r = await example()
  const run = (...options: string[]) =>
    execFileSync(process.execPath, [join(root, "src/cli.ts"), "export", ...options], { encoding: "utf8" })
  const exported = JSON.parse(run(r.id, "--json"))
  assert.equal(exported.run.id, r.id)
  assert.equal(run(r.id), markdown(handoff(r)))
  assert.deepEqual(JSON.parse(run("--schema")), schemaDocument())
  assert.equal(JSON.parse(run("latest", "--json")).format, exported.format)
})
