import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PNG } from "pngjs"
import type { JourneyResult } from "../src/android/driver.ts"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import { finishRecord, startRecord } from "../src/verify/records.ts"
import { totals, type Verification } from "../src/verify/result.ts"
import { hash } from "../src/work/projects.ts"

export const plan: AndroidPlan = {
  name: "notes", title: "Keep a note", package: "org.qa.notes", version: "1.0", size: 34567,
  identity: hash("journey"), sha256: hash("build 1"),
  steps: [
    { action: "visible", title: "The list opens" }, { action: "tap", title: "Save" },
    { action: "visible", title: "Saved note" }, { action: "visible", title: "Note survives a restart" },
  ],
}
export const next = { version: "1.1", sha256: hash("build 2") }
type Box = [left: number, top: number, right: number, bottom: number]

// Flat synthetic screens with optional black boxes, one color per step.
export function screen(index: number, boxes: Box[] = []) {
  const png = new PNG({ width: 540, height: 1140 })
  png.data.fill(255)
  for (let i = 0; i < png.data.length; i += 4) png.data[i] = 170 + index * 20
  for (const [left, top, right, bottom] of boxes)
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) png.data.fill(0, (y * 540 + x) * 4, (y * 540 + x) * 4 + 3)
  return PNG.sync.write(png)
}

export type Mark = "pass" | "fail" | "inconclusive"
export function phoneRun(options: {
  marks: Mark[]
  app?: Partial<AndroidPlan>
  previous?: Verification
  boxes?: Record<number, Box[]>
  cancelled?: boolean
  reason?: string
  error?: string
  bootRetry?: true
}) {
  const app = { ...plan, ...options.app }
  const id = randomUUID()
  const started = new Date().toISOString()
  mkdirSync(phoneDir(id), { recursive: true })
  const data: JourneyResult = { observations: [], error: options.error, bootRetry: options.bootRetry }
  for (const [index, status] of options.marks.entries()) {
    const image = String(index + 1).padStart(2, "0") + ".png"
    writeFileSync(join(phoneDir(id), image), screen(index, options.boxes?.[index]))
    data.observations.push({
      index, title: app.steps[index]!.title, status, image,
      reason: status === "pass" ? "Observed control." : options.reason ?? "The control did not appear.",
    })
  }
  const { target } = phoneResult(id, app, data, "proof/01/", options.cancelled)
  const p = options.previous
  const result: Verification = {
    format: "qa.verification/v1", id, started, title: app.title, stamp: hash(id), ended: new Date().toISOString(),
    previous: p && {
      id: p.id, verdict: p.verdict,
      targets: p.items.map(({ kind, id, verdict, android }) => ({ kind, id, verdict, apk: android?.sha256 })),
    },
    ...totals([target]), items: [target],
  }
  save(result, options.cancelled ? "cancelled" : "measured")
  return result
}
export function save(result: Verification, phase: "measured" | "cancelled" | "blocked" = "measured") {
  const { id, started, title, stamp, items } = result
  startRecord({ id, started, title, stamp, targets: items.map((t) => ({ kind: t.kind, id: t.id, title: t.title, phase })) })
  finishRecord(id, result)
}
