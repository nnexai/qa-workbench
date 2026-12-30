import type { ServerResponse } from "node:http"
import { z } from "zod"
import { InputError } from "../model.ts"
import { attemptFor, auditEvidence, evidence } from "./artifacts.ts"
import { retry, submit, submitTrial } from "./dispatch.ts"
import { patchLimit } from "./git.ts"
import { prepareTrial } from "./trial.ts"
import { exportBundle } from "./export.ts"
import { activity, olderLimit } from "./activity.ts"
import { runReports } from "../verify/records.ts"
import { board } from "./insights.ts"
import { draft, draftInput } from "./intake.ts"
import { planWork, prepareWork } from "./projects.ts"
import { revise } from "./requests.ts"
import { deleteWork, patchFor, stopWork, work } from "./store.ts"
import { sweep } from "./sweep.ts"
import { followup } from "./followup.ts"
import { compareEvidence } from "./compare.ts"
import { calibrate } from "./calibrate.ts"
import { isolate, latestIsolation } from "./isolate.ts"
import { orderSchema, refName, summary } from "./types.ts"

// Called only after the Workbench's origin, method and API key checks.
// Project registration, script installation and host paths stay CLI-only.
// Results polls two lists. `polled` sends one only if the window lacks it.
export function workGet(path: string, res: ServerResponse, polled: (data: unknown) => void) {
  function json(data: unknown) {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.end(JSON.stringify(data))
  }
  if (path === "/api/work") return json(board())
  if (path === "/api/work/activity") return polled(activity())
  if (path === "/api/work/activity/older") return json(activity(olderLimit))
  if (path === "/api/work/run-reports") return polled(runReports())
  const search = /^\/api\/work\/([0-9a-f-]+)\/isolate\/([a-z][a-z0-9-]{0,47})$/.exec(path)
  if (search) return json(latestIsolation(z.uuidv4().parse(search[1]), search[2]) ?? null)
  const match =
    /^\/api\/work\/([0-9a-f-]+)(?:\/(verify|result\.json|change\.patch|(?:summary|evidence|all)\.zip|files\/([a-z0-9-]+)\/([a-z]+)\/(\d+)))?$/.exec(
      path,
    )
  if (!match) throw new InputError("Unknown work resource.")
  const [, id, asset, check, kind, index] = match
  const w = work(id!)
  if (!asset) return json({ ...w, followup: followup(w) })
  if (asset === "verify") return json({ ...auditEvidence(w), work: { ...w, followup: followup(w) } })
  if (asset === "change.patch") {
    if (!w.ended || w.plan.control || !w.plan.source.patch)
      throw new InputError("Choose a completed private patch trial.")
    const change = patchFor(w)
    res.setHeader("Content-Disposition", 'attachment; filename="qa-change-' + w.id + '.patch"')
    res.setHeader("Content-Type", "application/octet-stream")
    res.setHeader("X-QA-SHA256", w.plan.source.patch.sha256)
    res.end(change.bytes)
    return
  }
  if (asset.endsWith(".zip")) {
    const mode = z.enum(["summary", "evidence", "all"]).parse(asset.slice(0, -4))
    const bytes = exportBundle(w, mode)
    res.setHeader("Content-Disposition", 'attachment; filename="qa-work-' + w.id + "-" + asset + '"')
    res.setHeader("Content-Type", "application/zip")
    res.end(bytes)
    return
  }
  if (asset === "result.json") {
    res.setHeader("Content-Disposition", 'attachment; filename="qa-work-' + w.id + '.json"')
    return json(w)
  }
  const attempt = attemptFor(w, check!, kind!)
  const bytes = evidence(w.id, attempt, Number(index))
  const file = attempt.artifacts[Number(index)]!
  const image = file.name.endsWith(".png")
  res.setHeader("Content-Type", image ? "image/png" : "text/plain; charset=utf-8")
  res.setHeader("X-QA-SHA256", file.sha256)
  res.setHeader("Content-Disposition", 'inline; filename="' + file.name.split("/").at(-1) + '"')
  res.end(bytes)
}

export async function workPost(path: string, raw: unknown, signal?: AbortSignal) {
  if (path === "/api/work/compare") {
    const { id, ...input } = z
      .strictObject({
        id: z.uuidv4(),
        check: z.string().min(1).max(48),
        name: z.string().min(1).max(484),
        attempt: z.enum(["confirmation", "reference"]),
      })
      .parse(raw)
    return compareEvidence(work(id), input, true).pairs[0]!
  }
  if (path === "/api/work/draft") {
    const { ref, ...input } = draftInput.extend({ ref: refName.optional() }).parse(raw)
    return draft(input, ref)
  }
  if (path === "/api/work/trial") {
    const { id, change, stamp } = z
      .strictObject({
        id: z.uuidv4(),
        change: z.union([
          z.literal("tracked"),
          z.strictObject({ fromTrial: z.uuidv4() }),
          z.strictObject({
            patch: z
              .base64()
              .min(4)
              .max(4 * Math.ceil(patchLimit / 3)),
          }),
        ]),
        stamp: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
      .parse(raw)
    const edit =
      change === "tracked" || "fromTrial" in change
        ? change
        : { origin: "file" as const, bytes: Buffer.from(change.patch, "base64") }
    if (!stamp) return prepareTrial(id, edit).plan
    return summary(await submitTrial(id, edit, { expect: stamp, background: true }))
  }
  if (path === "/api/work/preview" || path === "/api/work/queue") {
    const { order, previous, tracked, stamp } = z
      .strictObject({
        order: orderSchema,
        previous: z.uuidv4().optional(),
        tracked: z.boolean().optional(),
        stamp: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .parse(raw)
    if (previous && tracked) throw new InputError("Follow up with a committed revision.")
    const input = previous
      ? revise(previous, { criteria: order.criteria, ref: order.ref, against: order.against, key: order.key })
          .order
      : order
    if (input.project !== order.project || input.brief !== order.brief)
      throw new InputError("Follow up with the original project and brief.")
    const change = tracked ? ("tracked" as const) : undefined
    if (path.endsWith("/preview")) return prepareWork(input, change).plan
    if (!stamp) throw new InputError("Preview the current request first.")
    return summary(await submit(input, previous, false, change, stamp))
  }
  if (path === "/api/work/plan") return planWork(raw)
  if (path === "/api/work/submit") return summary(await submit(raw))
  if (path === "/api/work/tracked") return summary(await submit(raw, undefined, false, "tracked"))
  if (path === "/api/work/sweep") return sweep(raw, true)
  if (path === "/api/work/calibrate") return calibrate(raw, true)
  if (path === "/api/work/isolate") {
    const { id, ...options } = z
      .strictObject({
        id: z.uuidv4(),
        check: z.string(),
        limit: z.int().optional(),
        plan: z.boolean().optional(),
        expect: z.string().optional(),
      })
      .parse(raw)
    if (!options.plan && !options.expect) throw new InputError("Preview the regression first.")
    return isolate(id, options, { signal, stopOnSignal: false })
  }
  if (path === "/api/work/retry") {
    const { id, ref, against } = z
      .strictObject({
        id: z.uuidv4(),
        ref: refName.optional(),
        against: refName.optional(),
      })
      .parse(raw)
    return summary(await retry(id, ref, against))
  }
  const { id } = z.strictObject({ id: z.uuidv4() }).parse(raw)
  if (path === "/api/work/stop") return stopWork(id)
  if (path === "/api/work/remove") return deleteWork(id)
  throw new InputError("Unknown operation on project work.")
}
