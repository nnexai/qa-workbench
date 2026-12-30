import { parentPort, workerData } from "node:worker_threads"
import { PNG } from "pngjs"
import { pixelChanges } from "../png-changes.ts"
import type { ScreenChange } from "./phone-diff.ts"
import type { PixelPair } from "./phone-pixels.ts"

const width = 540
const height = 1140
// Android's 24dp status bar at this phone's 240 dpi. It shows the clock, so
// it is counted apart from the app.
const bar = 36

function compare({ before, after }: PixelPair) {
  const a = Buffer.from(before), b = Buffer.from(after)
  return pixelChanges(a, b, width, height, a.equals(b), true).mask!
}
function measure(pair: PixelPair): ScreenChange {
  try {
    const { data } = PNG.sync.read(compare(pair))
    let status = 0, app = 0
    let left = width, top = height, right = 0, bottom = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        if (!data[(y * width + x) * 4 + 3]) continue
        if (y < bar) {
          status++
          continue
        }
        app++
        left = Math.min(left, x)
        right = Math.max(right, x + 1)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y + 1)
      }
    return {
      id: pair.id, app, status, percent: (app / (width * (height - bar))) * 100,
      area: app ? { left, top, right, bottom } : undefined,
    }
  } catch {
    return { id: pair.id, app: 0, status: 0, percent: 0, issue: "These screenshots could not be decoded" }
  }
}

const { pairs, mask } = workerData as { pairs: PixelPair[]; mask: boolean }
try {
  parentPort!.postMessage({ result: mask ? compare(pairs[0]!) : pairs.map(measure) })
} catch {
  parentPort!.postMessage({ error: "These screenshots could not be compared." })
}
