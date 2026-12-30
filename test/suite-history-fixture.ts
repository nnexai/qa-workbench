import { suite } from "./suite-fixture.ts"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { phoneDir, phoneResult } from "../src/android/evidence.ts"
import type { AndroidPlan } from "../src/android/registry.ts"
import { execute } from "../src/verify/jobs.ts"
import { finishRecord, forget, startRecord } from "../src/verify/records.ts"
import { totals, type Target, type Verification } from "../src/verify/result.ts"
import type { Progress } from "../src/verify/run.ts"
import { hash } from "../src/work/projects.ts"
import { plan, screen, type Mark } from "./phone-diff-fixture.ts"

export const link = (v: Verification): Verification["previous"] => ({
  id: v.id, verdict: v.verdict,
  targets: v.items.map(({ kind, id, verdict, android }) => ({ kind, id, verdict, apk: android?.sha256 })),
})
const targets = (items: Target[], phase: Progress["targets"][number]["phase"] = "measured") =>
  items.map(({ kind, id, title, rows }) => ({ kind, id, title, phase, runs: rows.flatMap((r) => (r.run ? [r.run] : [])) }))

// Run the sites for real, then put a phone with a real receipt and
// screenshots in the place the suite kept for it. Only the emulator is absent.
export async function suiteRun(options: {
  sites: unknown[]
  marks?: Mark[]
  app?: Partial<AndroidPlan>
  previous?: Verification
  title?: string
}) {
  const { marks, previous, title = "Release" } = options
  const app = { ...plan, ...options.app }
  const { result: base } = await execute({ input: { ...suite({ android: app.name }, ...options.sites), title } })
  if (!marks && !previous) return base
  const id = randomUUID()
  let [phone, ...rest] = base.items as [Target, ...Target[]]
  if (marks) {
    mkdirSync(phoneDir(id), { recursive: true })
    const observations = marks.map((status, index) => {
      const image = String(index + 1).padStart(2, "0") + ".png"
      writeFileSync(join(phoneDir(id), image), screen(index))
      return { index, title: app.steps[index]!.title, status, image, reason: status === "pass" ? "Observed control." : "The control did not appear." }
    })
    phone = phoneResult(id, app, { observations }, "proof/01/").target
  }
  forget(base.id)
  const items = [phone, ...rest]
  const result: Verification = { ...base, id, stamp: hash(id), previous: previous && link(previous), items, ...totals(items) }
  startRecord({ id, started: result.started, title, stamp: result.stamp, targets: targets(items) })
  finishRecord(id, result)
  return result
}

// A suite that is still being worked on. It holds progress but no result.
export function unfinished(from: Verification, phases: Progress["targets"][number]["phase"][]) {
  const id = randomUUID()
  const list = targets(from.items).map((t, i) => ({ ...t, phase: phases[i]! }))
  startRecord({ id, started: new Date().toISOString(), title: "Next release", stamp: hash(id), targets: list })
  return { id, interrupt: () => finishRecord(id, undefined, "Interrupted.") }
}
