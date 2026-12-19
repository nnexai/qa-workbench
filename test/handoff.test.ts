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
