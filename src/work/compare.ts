import { InputError } from "../model.ts"
import { pixelChanges, threshold } from "../png-changes.ts"
import { attemptFor, auditEvidence, evidence } from "./artifacts.ts"
import { jsonDelta, jsonLimit } from "./json-delta.ts"
import { comparisons, sides, type LocatedFile } from "./pairs.ts"
import type { Work } from "./types.ts"

function pixels(first: Buffer, second: Buffer, overlay: boolean) {
  const width = first.readUInt32BE(16),
    height = first.readUInt32BE(20)
  if (width !== second.readUInt32BE(16) || height !== second.readUInt32BE(20))
    return { notice: "Different image dimensions. Compare the originals at full size." }
  if (width * height > 4000000) return { notice: "Above the four megapixel limit for highlighting." }
  try {
    const { changedPixels, mask } = pixelChanges(first, second, width, height, false, overlay)
    return {
      changedPixels,
      width,
      height,
      threshold,
      mask:
        changedPixels && mask && mask.length <= 2 * 1024 * 1024
          ? "data:image/png;base64," + mask.toString("base64")
          : undefined,
    }
  } catch {
    return { notice: "Could not compare these screenshots." }
  }
}

function fieldsIn(first: Buffer, second: Buffer) {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    return jsonDelta(decoder.decode(first), decoder.decode(second))
  } catch {
    return { rows: [], notice: "Open the originals. A file is not valid UTF-8." }
  }
}

export function compareEvidence(
  w: Work,
  opts: { check?: string; name?: string; attempt?: string },
  overlay = false,
) {
  if (opts.name !== undefined && !opts.check) throw new InputError("Choose --check ID with --name FILE.")
  if (opts.attempt !== undefined && !["reference", "confirmation"].includes(opts.attempt))
    throw new InputError("Compare with --attempt reference or --attempt confirmation.")
  if (!w.ended || w.stopped || w.integrity || (!overlay && !auditEvidence(w).intact))
    throw new InputError("Choose completed work with intact evidence.")
  const pairs = comparisons(w).filter(
    (p) =>
      (opts.check === undefined || p.check === opts.check) &&
      (opts.attempt === undefined || p.against === opts.attempt) &&
      (opts.name === undefined || p.name === opts.name),
  )
  if (!pairs.length)
    throw new InputError(
      "No matching evidence from two attempts. Choose a comparison or a confirmed check with saved files.",
    )
  return {
    format: "qa.evidence.comparison/v1" as const,
    id: w.id,
    verdict: w.verdict,
    commit: w.plan.source.commit,
    reference: w.plan.reference?.commit,
    patch: w.plan.source.patch?.sha256,
    same: pairs.filter((p) => p.status === "same").length,
    changed: pairs.filter((p) => p.status === "changed").length,
    unpaired: pairs.filter((p) => !p.left || !p.right).length,
    pairs: pairs.map((p) => {
      const read = (f: LocatedFile) => evidence(w.id, attemptFor(w, p.check, f.kind), f.index)
      const image =
        opts.name?.endsWith(".png") && p.left && p.right && p.status === "changed"
          ? pixels(read(p.left), read(p.right), overlay)
          : undefined
      const fields =
        opts.name?.endsWith(".json") && p.left && p.right && p.status === "changed"
          ? Math.max(p.left.size, p.right.size) <= jsonLimit
            ? fieldsIn(read(p.left), read(p.right))
            : { rows: [], notice: "File too large for a field preview." }
          : undefined
      return { ...p, labels: sides(p.against, !!w.plan.source.patch, !!w.plan.control), fields, image }
    }),
  }
}
