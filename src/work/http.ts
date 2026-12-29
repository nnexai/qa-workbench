import type { ServerResponse } from "node:http"
import { z } from "zod"
import { InputError } from "../model.ts"
import { attemptFor, auditEvidence, evidence } from "./artifacts.ts"
import { retry, submit } from "./dispatch.ts"
import { exportBundle } from "./export.ts"
import { board } from "./insights.ts"
import { draft } from "./intake.ts"
import { planWork } from "./projects.ts"
import { deleteWork, stopWork, work } from "./store.ts"
import { sweep } from "./sweep.ts"
import { refName, summary } from "./types.ts"

// Called only after the Workbench's origin, method and API key checks.
// Project registration, script installation and host paths stay CLI-only.
export function workGet(path: string, res: ServerResponse) {
  function json(data: unknown) {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.end(JSON.stringify(data))
  }
  if (path === "/api/work") return json(board())
  const match =
    /^\/api\/work\/([0-9a-f-]+)(?:\/(verify|result\.json|(?:summary|evidence|all)\.zip|files\/([a-z0-9-]+)\/([a-z]+)\/(\d+)))?$/.exec(
      path,
    )
  if (!match) throw new InputError("Unknown work resource.")
  const [, id, asset, check, kind, index] = match
  const w = work(id!)
  if (!asset) return json(w)
  if (asset === "verify") return json({ ...auditEvidence(w), work: w })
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

export async function workPost(path: string, raw: unknown) {
  if (path === "/api/work/draft") return draft(raw)
  if (path === "/api/work/plan") return planWork(raw)
  if (path === "/api/work/submit") return summary(await submit(raw))
  if (path === "/api/work/tracked") return summary(await submit(raw, undefined, false, "tracked"))
  if (path === "/api/work/sweep") return sweep(raw, true)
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
