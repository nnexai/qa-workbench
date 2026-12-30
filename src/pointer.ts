import type { Locator } from "playwright-core"
import { InputError } from "./model.ts"

export const pointerActions = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "summary",
  "label",
  "[role=button]",
  "[role=link]",
  "[role=tab]",
  "[role=option]",
  "[role=switch]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=menuitem]",
  "[role=menuitemcheckbox]",
  "[role=menuitemradio]",
  "[contenteditable=true]",
].join(",")

// getByText can resolve to a decorative span. Hovering the span can even
// change pointer-events. Anchor, guard and click the enclosing action.
export async function textControl(text: Locator) {
  const depth = await text.evaluate((node, selector) => {
    const owner = node.closest(selector)
    let n = 0
    if (owner) for (let el = node; el !== owner; el = el.parentElement!) n++
    return n
  }, pointerActions)
  return depth ? text.locator("xpath=" + Array(depth).fill("..").join("/")) : text
}

// A browser may count a click on a descendant link as a successful click on
// its parent. Only use a point that belongs to the requested control. Never
// guess which action to take on a non-interactive container.
export async function clickPoint(el: Locator, timeout: number) {
  if (!(await el.evaluate((node, selector) => !!node.querySelector(selector), pointerActions))) return
  await el.scrollIntoViewIfNeeded({ timeout })
  const position = await el.evaluate((node, selector) => {
    const root = node.getRootNode()
    const hit = root instanceof ShadowRoot ? root : node.ownerDocument
    const box = node.getBoundingClientRect()
    const owner = node.closest(selector)
    if (!owner || !(node instanceof HTMLElement)) return null
    const direct = (x: number, y: number) => {
      const target = hit.elementFromPoint(x, y)
      return !!target && node.contains(target) && target.closest(selector) === owner
    }
    // Playwright positions are measured from the padding edge. Test the
    // rounded pixel and its neighbours to stay clear of action boundaries.
    for (const fy of [0.5, 0.25, 0.75])
      for (const fx of [0.5, 0.2, 0.8, 0.08, 0.92, 0.35, 0.65]) {
        const x = Math.floor(box.left + box.width * fx),
          y = Math.floor(box.top + box.height * fy)
        if (direct(x, y) && direct(x - 1, y) && direct(x + 1, y) && direct(x, y - 1) && direct(x, y + 1))
          return { x: x - box.left - node.clientLeft, y: y - box.top - node.clientTop }
      }
    return null
  }, pointerActions)
  if (!position)
    throw new InputError(
      "This target contains another action. Select the intended control directly, or use Space on a focused switch or checkbox. No click was sent.",
    )
  return position
}
