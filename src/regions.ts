import type { Locator } from "playwright-core"
import type { Kit } from "./checks.ts"
import type { Finding, Plan, Profile } from "./model.ts"

export type Box = { x: number; y: number; width: number; height: number }
export const regionLimit = 8
export const maskEdits = ["input:not([type=button],[type=submit]),textarea,select,[contenteditable=true]"]

export function screenshotMasks(profile: Pick<Profile, "masks">, p: Pick<Plan, "agent" | "effect">) {
  return [
    "input[type=password]",
    "input[type=email]",
    "input[autocomplete*='cc-' i],input[autocomplete='one-time-code' i]",
    ...(p.effect === "commit" && p.agent
      ? [
          "input:not([type=button],[type=submit],[type=checkbox],[type=radio]),textarea,[contenteditable=true]",
        ]
      : []),
    ...profile.masks,
  ]
}

// All built-in captures are viewport screenshots. Keep the rectangles on
// observations, since two checks can point at different parts of the same PNG.
export function regions(boxes: Box[], viewport: Pick<Box, "width" | "height"> | null) {
  if (!viewport || !(viewport.width > 0 && viewport.height > 0)) return
  const result: Box[] = []
  for (const { x, y, width, height } of boxes) {
    if (![x, y, width, height].every(Number.isFinite)) continue
    const left = Math.max(0, x)
    const top = Math.max(0, y)
    const right = Math.min(x + width, viewport.width)
    const bottom = Math.min(y + height, viewport.height)
    if (right <= left || bottom <= top) continue
    if (!left && !top && right === viewport.width && bottom === viewport.height) continue
    const box = {
      x: left / viewport.width,
      y: top / viewport.height,
      width: (right - left) / viewport.width,
      height: (bottom - top) / viewport.height,
    }
    if (
      !result.some((b) => b.x === box.x && b.y === box.y && b.width === box.width && b.height === box.height)
    )
      result.push(box)
    if (result.length >= regionLimit) break
  }
  return result.length ? result : undefined
}

// Do not scroll, refocus or wait for a missing control to reappear for an annotation.
async function locate(target: Locator): Promise<Box[]> {
  return target
    .evaluateAll((els) => {
      const el = els[0]
      if (els.length !== 1 || !el || el.matches("body,html")) return []
      const { x, y, width, height } = el.getBoundingClientRect()
      return [{ x, y, width, height }]
    })
    .catch(() => [])
}

export async function captureFor(
  kit: Kit,
  target?: Box[] | Locator,
  mask?: string[],
): Promise<Pick<Finding, "evidence" | "regions">> {
  if (kit.screenshots === false) return {}
  const boxes = !target ? [] : Array.isArray(target) ? target : await locate(target)
  const evidence = await kit.capture(mask ? { mask } : undefined)
  return evidence && boxes.length
    ? { evidence, regions: regions(boxes, kit.page.viewportSize()) }
    : { evidence }
}

// Both viewers use the displayed bitmap as the positioning context. Never
// interpolate report text into styles, even when re-opening an edited file.
export function regionStyle(box: Box) {
  const { x, y, width, height } = box
  if (
    ![x, y, width, height].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) ||
    !width ||
    !height ||
    x + width > 1.000001 ||
    y + height > 1.000001
  )
    return ""
  return `left:${100 * x}%;top:${100 * y}%;width:${100 * width}%;height:${100 * height}%`
}
