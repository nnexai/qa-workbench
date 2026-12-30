import { PNG } from "pngjs"
import pixelmatch from "pixelmatch"

export const threshold = 0.1
// Compare at native size. The optional overlay is disposable. Screenshots
// and their recorded hashes always refer to the unmodified source bytes.
export function pixelChanges(
  first: Buffer,
  second: Buffer,
  width: number,
  height: number,
  same: boolean,
  overlay: boolean,
) {
  const mask = overlay ? new PNG({ width, height }) : undefined
  const prior = PNG.sync.read(first)
  const next = same ? prior : PNG.sync.read(second)
  if ([prior, next].some((p) => p.width !== width || p.height !== height))
    throw new Error("Different PNG dimensions.")
  const changedPixels = same
    ? 0
    : pixelmatch(prior.data, next.data, mask?.data, width, height, {
        threshold,
        includeAA: false,
        diffMask: true,
        diffColor: [224, 10, 95],
      })
  return { changedPixels, mask: mask ? PNG.sync.write(mask) : undefined }
}
