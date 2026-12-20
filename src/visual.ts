import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PNG } from "pngjs"
import pixelmatch from "pixelmatch"
import { runPath } from "./local.ts"
import { checkpointKey } from "./metrics.ts"
import { sameSelection } from "./data-selection.ts"
import { InputError, type Run, type Row } from "./model.ts"

type ImageRef = { file: string; sha256: string }
type Pair = {
  before: ImageRef
  after: ImageRef
  checks: { key: string; title: string }[]
  width: number
  height: number
  changedPixels: number
  percent: number
}
export type Visual = {
  threshold: number
  pairs: Pair[]
  skipped: { key: string; reason: string }[]
  warnings: string[]
}
const threshold = 0.1
export function evidence(run: Run, row: Row) {
  const file = row.evidence
  if (!file || !/^shot-\d+\.png$/.test(file)) return
  const path = join(runPath(run.id), file)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > 16 * 1024 * 1024 || stat.size < 33) return
  const bytes = readFileSync(path)
  if (bytes.readBigUInt64BE(0) !== 0x89504e470d0a1a0an || bytes.toString("ascii", 12, 16) !== "IHDR") return
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20)
  if (!width || !height || width > 4096 || height > 4096 || width * height > 4194304) return
  return { bytes, width, height, ref: { file, sha256: createHash("sha256").update(bytes).digest("hex") } }
}

function indexed(r: Run) {
  const map = new Map<string, Row | null>()
  for (const row of r.rows) {
    if (row.source === "completion" || !row.evidence) continue
    const key = checkpointKey(row)
    map.set(key, map.has(key) ? null : row)
  }
  return map
}
function differences(a: Run, b: Run) {
  const x = a.plan,
    y = b.plan
  return [
    x.goal !== y.goal && "The test descriptions differ.",
    x.target !== y.target && "These screenshots come from different targets.",
    x.target === y.target && x.contextRevision !== y.contextRevision && "The environment settings changed.",
    x.locale !== y.locale && "The page language settings differ.",
    x.timezone !== y.timezone && "The browser time zones differ.",
    (x.account !== y.account || !sameSelection(x.fixture, y.fixture)) &&
      "The account or test data selection changed.",
    a.browser !== b.browser && "The browser versions differ.",
  ].filter((s): s is string => !!s)
}

// Match by checkpoint and width, never by screenshot number. An overlay is
// generated on demand for just one pair. No derived files enter the evidence.
export function visualCompare(before: Run, after: Run): Visual
export function visualCompare(before: Run, after: Run, overlay: string): Buffer
export function visualCompare(before: Run, after: Run, overlay?: string): Visual | Buffer {
  if (!before.ended || !after.ended) throw new InputError("Wait for both runs to finish.")
  const previous = indexed(before),
    current = indexed(after)
  const pairs = new Map<string, Pair>()
  const skipped: Visual["skipped"] = []
  for (const key of new Set([...current.keys(), ...previous.keys()])) {
    if (overlay !== undefined && key !== overlay) continue
    const a = previous.get(key),
      b = current.get(key)
    if (!a || !b) {
      skipped.push({
        key,
        reason: a === null || b === null ? "Ambiguous checkpoint" : "No matching screenshot",
      })
      continue
    }
    if (a.title !== b.title && a.expected !== b.expected) {
      skipped.push({ key, reason: "The checkpoint changed" })
      continue
    }
    try {
      const first = evidence(before, a),
        last = evidence(after, b)
      if (!first || !last) {
        skipped.push({ key, reason: "Missing or invalid image" })
        continue
      }
      const { width, height } = first
      if (width !== last.width || height !== last.height || width !== b.width) {
        skipped.push({ key, reason: "Different image sizes or a cropped capture" })
        continue
      }
      const pairId = first.ref.sha256 + "/" + last.ref.sha256
      const found = pairs.get(pairId)
      const check = { key, title: b.title }
      if (found) {
        found.checks.push(check)
        continue
      }
      const mask = overlay === undefined ? null : new PNG({ width, height })
      const prior = PNG.sync.read(first.bytes)
      const same = first.ref.sha256 === last.ref.sha256
      const next = same ? prior : PNG.sync.read(last.bytes)
      const changedPixels = same
        ? 0
        : pixelmatch(prior.data, next.data, mask?.data, width, height, {
            threshold,
            includeAA: false,
            diffMask: true,
            diffColor: [224, 10, 95],
          })
      if (mask) return PNG.sync.write(mask)
      pairs.set(pairId, {
        before: first.ref,
        after: last.ref,
        checks: [check],
        width,
        height,
        changedPixels,
        percent: Number(((100 * changedPixels) / (width * height)).toFixed(5)),
      })
    } catch {
      skipped.push({ key, reason: "Could not read the PNG" })
    }
  }
  if (overlay !== undefined) throw new InputError("Matching screenshots are no longer available.")
  return {
    threshold,
    pairs: [...pairs.values()].sort((a, b) => b.percent - a.percent),
    skipped,
    warnings: differences(before, after),
  }
}
