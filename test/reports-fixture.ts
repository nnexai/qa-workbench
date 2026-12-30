import { temp } from "./support.ts"
import { randomUUID } from "node:crypto"
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PNG } from "pngjs"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import { init, runPath } from "../src/local.ts"
import { editMarker } from "../src/marker.ts"
import { plan } from "../src/plan.ts"
import { start } from "../src/run.ts"
import { finishRecord, startRecord, updateRecord } from "../src/verify/records.ts"
import { overall, totals, type Target } from "../src/verify/result.ts"
import type { Progress } from "../src/verify/run.ts"
import { hash } from "../src/work/projects.ts"

init()
export const minutes = 60_000
export const hours = 60 * minutes
export const days = 24 * hours
const at = (ago: number) => new Date(Date.now() - ago).toISOString()

type Status = "pass" | "fail" | "review" | "inconclusive"
type Site = { id: string; runs?: string[]; kind?: Target["kind"]; title?: string; checks: Record<string, Status> }
type Report = { title?: string; ago: number; took?: number; sites: Site[] }

function begin({ title, ago, sites }: Report) {
  const p: Progress = {
    id: randomUUID(),
    started: at(ago),
    title: title ?? sites[0]!.title ?? sites[0]!.id,
    stamp: hash(randomUUID()),
    targets: sites.map((s) => ({ kind: s.kind ?? "environment", id: s.id, title: s.title ?? s.id, phase: "pending" })),
  }
  startRecord(p)
  return p
}
// Use the real ledger and its validation. Only the measurements are invented.
export function report(input: Report) {
  const p = begin(input)
  return complete(p, input)
}
export function complete(p: Progress, { sites, ago, took = 2 * minutes }: Report) {
  const items: Target[] = sites.map((s, i) => {
    const kind = s.kind ?? "environment"
    const project = kind === "project"
    const rows = Object.entries(s.checks).map(([id, status], index) => ({
      id, title: id, status, ...(!project && { run: s.runs?.[index] ?? randomUUID() }),
    }))
    const target = p.targets[i]!
    target.phase = "measured"
    if (project) target.work = randomUUID()
    else target.runs = rows.map((r) => r.run!)
    return {
      id: s.id, kind, title: s.title ?? s.id, issues: [], rows,
      verdict: overall(rows.map((r) => r.status)),
      proof: { folder: "proof/" + String(i + 1).padStart(2, "0") + "/", verified: rows.length },
      ...(project && { work: target.work, commit: "a".repeat(40), tests: { passed: rows.length, failed: 0, skipped: 0 } }),
    }
  })
  updateRecord(p)
  finishRecord(p.id, {
    format: "qa.verification/v1", id: p.id, title: p.title, stamp: p.stamp,
    started: p.started, ended: at(Math.max(0, ago - took)), ...totals(items), items,
  })
  return p.id
}
// Use a real receipt and screenshots. Only the emulator is absent.
export function phone({ ago, version, passes }: { ago: number; version: string; passes: boolean }) {
  const steps = [{ action: "visible" as const, title: "See Welcome" }]
  const app = {
    name: "first-launch", title: "First launch", package: "com.example.app", version,
    sha256: hash("apk " + version), size: 100, identity: hash("journey"), steps,
  }
  const p = begin({ title: "Phone " + version, ago, sites: [{ id: app.name, kind: "android", title: app.title, checks: {} }] })
  mkdirSync(phoneDir(p.id), { recursive: true })
  writeFileSync(join(phoneDir(p.id), "01.png"), PNG.sync.write(new PNG({ width: 540, height: 1140 })))
  const status = passes ? ("pass" as const) : ("fail" as const)
  const { target } = phoneResult(p.id, app, {
    observations: [{ index: 0, title: "See Welcome", status, reason: "Observed.", image: "01.png" }],
  }, "proof/01/")
  p.targets[0]!.phase = "measured"
  updateRecord(p)
  const items: Target[] = [JSON.parse(JSON.stringify(target))]
  finishRecord(p.id, {
    format: "qa.verification/v1", id: p.id, title: p.title, stamp: p.stamp,
    started: p.started, ended: at(ago - minutes), ...totals(items), items,
  })
  return p.id
}
export function running(input: Report, done = 0) {
  const p = begin(input)
  p.targets.forEach((t, i) => (t.phase = i < done ? "measured" : i === done ? "running" : "pending"))
  updateRecord(p)
  return p
}
export function interrupted(input: Report) {
  const p = begin(input)
  finishRecord(p.id, undefined, "Stopped while reading " + temp + "/private")
  return p.id
}

// Measure one page, then copy its evidence under other names and dates.
export async function browserRuns(total: number, name: (i: number) => { goal: string; ago: number; pin?: string }) {
  const p = await plan({ target: "control", goal: "Original page", checks: ["render"], widths: [320] })
  const original = await start(p).done
  return Array.from({ length: total }, (_, i) => {
    const id = randomUUID()
    const { goal, ago, pin } = name(i)
    cpSync(runPath(original.id), runPath(id), { recursive: true })
    for (const file of readdirSync(runPath(id)).filter((f) => f.endsWith(".json"))) {
      const path = join(runPath(id), file)
      const text = readFileSync(path, "utf8")
        .replaceAll(original.id, id).replaceAll("Original page", goal)
        .replaceAll(original.started, at(ago)).replaceAll(original.ended!, at(ago - 4000))
      writeFileSync(path, text)
    }
    if (pin) editMarker({ id, title: pin, pinned: true })
    return id
  })
}
