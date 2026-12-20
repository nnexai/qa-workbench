import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { PNG } from "pngjs"
import { cliArgs } from "./cli-input.ts"
import { withScreenshots } from "./handoff.ts"
import { runId } from "./library-cli.ts"
import { getRun, init } from "./local.ts"
import { getMarker } from "./marker.ts"
import { compare } from "./metrics.ts"
import { InputError, type Row } from "./model.ts"
import { regionStyle } from "./regions.ts"
import { report } from "./report.ts"
import { withSummary } from "./reporter.ts"
import { observationRef } from "./scopes.ts"
import { evidence, visualCompare } from "./visual.ts"

function save(output: string, data: Buffer | string) {
  const path = resolve(output)
  try {
    writeFileSync(path, data, { mode: 0o600, flag: "wx" })
  } catch {
    throw new InputError("Choose a new file in a writable directory. Existing files are never replaced.")
  }
  return { path, bytes: Buffer.byteLength(data), sha256: createHash("sha256").update(data).digest("hex") }
}

// Use the same normalized regions as the HTML overlay. Only the exported
// copy is marked. Adjacent checks often share one original capture.
function annotated(bytes: Buffer, row: Row) {
  const boxes = row.regions?.filter((b) => regionStyle(b))
  if (!boxes?.length) throw new InputError("This observation has no recorded element region.")
  const { width, height, data } = PNG.sync.read(bytes)
  const color = row.status === "fail" ? [191, 30, 55] : [20, 98, 178]
  for (const box of boxes) {
    const x0 = Math.round(box.x * width),
      x1 = Math.ceil((box.x + box.width) * width) - 1
    const y0 = Math.round(box.y * height),
      y1 = Math.ceil((box.y + box.height) * height) - 1
    for (let y = Math.max(0, y0 - 4); y <= Math.min(height - 1, y1 + 4); y++)
      for (let x = Math.max(0, x0 - 4); x <= Math.min(width - 1, x1 + 4); x++) {
        const d = Math.max(x0 - x, x - x1, y0 - y, y - y1)
        if (d >= -1)
          data.set(d === -1 || d === 4 ? [255, 255, 255, 255] : [...color, 255], 4 * (y * width + x))
      }
  }
  return PNG.sync.write({ width, height, data } as PNG)
}

export function evidenceCommand(command: string, args: string[]) {
  const { v, p, only } = cliArgs(
    args,
    ["out", "shot", "finding", "check"],
    ["include-images", "annotate", "visual"],
  )
  init()
  if (command === "compare") {
    only("visual", "out", "check")
    if (p.length !== 2) throw new InputError("Use compare BEFORE AFTER.")
    const before = getRun(runId(p[0])),
      after = getRun(runId(p[1]))
    if (v.out !== undefined || v.check !== undefined) {
      if (!v.visual || !v.out || !v.check)
        throw new InputError("Use --visual --check KEY --out FILE for a difference image.")
      return { check: v.check, ...save(v.out, visualCompare(before, after, v.check)) }
    }
    const result = compare(before, after)
    return v.visual ? { ...result, visual: visualCompare(before, after) } : result
  }
  if (p.length !== 1) throw new InputError("Choose a run ID or latest.")
  const run = getRun(runId(p[0]))
  const id = run.id
  if (command === "report") {
    only("out", "include-images")
    if (!v.out) throw new InputError("Use report ID --out FILE.html [--include-images].")
    const html = report(withSummary(run), getMarker(id)?.correction, !!v["include-images"])
    return { id, ...save(v.out, html) }
  }
  only("shot", "finding", "out", "annotate")
  if (v.shot !== undefined && v.finding !== undefined)
    throw new InputError("Choose either --shot or --finding.")
  if (v.annotate && !v.finding)
    throw new InputError("Choose a specific observation with --finding REF to annotate.")
  const rows = run.rows.filter(
    (row) =>
      row.evidence &&
      (v.shot === undefined || row.evidence === v.shot) &&
      (v.finding === undefined || observationRef(row) === v.finding),
  )
  if (!rows.length && (v.shot !== undefined || v.finding !== undefined))
    throw new InputError(
      "No matching screenshot. See qa evidence ID for filenames and observation references.",
    )
  if (!v.out) {
    if (v.annotate) throw new InputError("Use --out FILE.png to save an annotated copy.")
    const { imageHashes } = withScreenshots({ ...run, rows })
    return {
      id,
      screenshots: Array.from(new Set(rows.map((r) => r.evidence!)), (file) => ({
        file,
        sha256: imageHashes[file],
        available: !!imageHashes[file],
        observations: rows
          .filter((row) => row.evidence === file)
          .map((row) => ({
            ref: observationRef(row),
            title: row.title,
            width: row.width,
            status: row.status,
            regions: row.regions,
          })),
      })),
    }
  }
  if (!v.shot && !v.finding) throw new InputError("Choose --shot FILE or --finding REF for --out.")
  if (v.finding && rows.length !== 1)
    throw new InputError("The reference is ambiguous. Choose a screenshot filename.")
  const row = rows[0]!
  const shot = evidence(run, row)
  if (!shot) throw new InputError("Screenshot is unavailable or invalid.")
  const bytes = v.annotate ? annotated(shot.bytes, row) : shot.bytes
  return { id, original: shot.ref, annotated: !!v.annotate, ...save(v.out, bytes) }
}
