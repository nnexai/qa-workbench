import { createHash } from "node:crypto"
import type { Page } from "playwright-core"
import { regions, type Box } from "./regions.ts"

// Keep only enough local information to resolve a later reference to a
// control. Neither the accessibility tree nor this index enters the prompt,
// scratch directory, event stream or saved report.
type View = { role: string; name: string }
type Index = Map<string, Box | undefined>
const control =
  /^(button|link|checkbox|radio|switch|combobox|listbox|option|tab|textbox|searchbox|slider|spinbutton|menuitem|heading)$/
const identity = (e: View) =>
  createHash("sha256")
    .update(e.role + "\n" + e.name.trim().replace(/\s+/g, " "))
    .digest("hex")
const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && a.y < b.y + b.height && b.x < a.x + a.width && b.y < a.y + a.height

async function snapshot(
  page: Page,
  masks: string[],
  clean: (s: string) => string,
): Promise<Index | undefined> {
  const size = page.viewportSize()
  if (!size) return
  const [tree, hidden] = await Promise.all([
    page.locator("body").ariaSnapshotJSON({ boxes: true, timeout: 600 }),
    masks.length
      ? page.locator(masks.join(",")).evaluateAll((nodes) =>
          nodes
            .map((el) => {
              const { x, y, width, height } = el.getBoundingClientRect()
              return { x, y, width, height }
            })
            .filter((b) => b.width > 0 && b.height > 0),
        )
      : [],
  ])
  const map: Index = new Map()
  const pending: unknown[] = [tree]
  let visited = 0
  while (pending.length) {
    if (++visited > 6000) return
    const node = pending.pop()
    if (Array.isArray(node)) {
      if (node.length > 6000) return
      pending.push(...node)
    } else if (node && typeof node === "object") {
      const { role, name, box, children } = node as Partial<View> & { box?: Box; children?: unknown }
      if (children) pending.push(children)
      if (
        !role ||
        !control.test(role) ||
        !name ||
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 160 ||
        !box
      )
        continue
      if (!intersects(box, { x: 0, y: 0, ...size }) || box.width <= 0 || box.height <= 0) continue
      const key = identity({ role, name })
      if (map.size >= 350) return
      map.set(
        key,
        map.has(key) || hidden.some((h) => intersects(h, box)) || clean(name) !== name ? undefined : box,
      )
    }
  }
  return map
}

// The reviewer may be looking back at a screen the browser has since left.
// Require the same unique control and stable geometry just before and after
// capture. Ambiguity or a missing measurement leaves the image untouched.
export class ReviewTargets {
  private maps = new Map<string, Index>()
  async collect<T extends { evidence?: string }>(
    page: Page,
    masks: string[],
    clean: (s: string) => string,
    capture: () => Promise<T>,
  ) {
    const url = page.url()
    const before = await snapshot(page, masks, clean).catch(() => undefined)
    const result = await capture()
    if (!result.evidence || !before?.size || url !== page.url()) return result
    const after = await snapshot(page, masks, clean).catch(() => undefined)
    if (!after || url !== page.url()) return result
    const stable: Index = new Map()
    for (const [key, a] of before) {
      const b = after.get(key)
      if (
        !a ||
        !b ||
        Math.abs(a.x - b.x) > 1 ||
        Math.abs(a.y - b.y) > 1 ||
        Math.abs(a.width - b.width) > 1 ||
        Math.abs(a.height - b.height) > 1
      )
        continue
      const box = regions([a], page.viewportSize())?.[0]
      if (box) stable.set(key, box)
    }
    if (stable.size) this.maps.set(result.evidence, stable)
    return result
  }
  find(evidence: string | undefined, element: View) {
    const hit = evidence && this.maps.get(evidence)?.get(identity(element))
    return hit ? [hit] : undefined
  }
}
