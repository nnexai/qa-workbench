import type { Page } from "playwright-core"

// A page-level Escape belongs to the single named modal it dismisses.
// The element that received Tab can legitimately change after a fix.
// Keep normal control identity when there is another possible recipient.
export async function dismissTarget(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement
    if (
      !active ||
      !document.hasFocus() ||
      active.matches("input,textarea,select,iframe,[contenteditable=true],[role=combobox]") ||
      document.querySelector(":popover-open,[aria-expanded=true]:focus-within")
    )
      return
    const visible = (el: Element) =>
      el.getClientRects().length && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    const modal = [
      ...document.querySelectorAll(
        "dialog:modal,dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox]",
      ),
    ].filter(visible)
    if (modal.length !== 1) return
    const d = modal[0]!
    if (
      !d.matches(
        "dialog:modal,dialog[open][aria-modal=true],[role=dialog][aria-modal=true],[role=alertdialog][aria-modal=true]",
      )
    )
      return
    const refs = d.getAttribute("aria-labelledby")?.trim()
    const label = refs
      ? refs
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
          .join(" ")
          .trim()
      : d.getAttribute("aria-label")?.trim()
    if (!label || label.length > 250) return
    return ["dismiss", location.href, d.localName, d.getAttribute("role"), label]
  })
}

// Observe only focus that a real Tab action has left in the page. Return
// geometry and a small set of generic names, never DOM text or attributes.
export async function tabIssue(page: Page, key: "Tab" | "Shift+Tab") {
  const match = await page.evaluate(async () => {
    const target = document.activeElement
    if (
      !(target instanceof HTMLElement) ||
      !document.hasFocus() ||
      !target.matches(
        "a[href],button,input,textarea,select,[role=button],[role=link],[tabindex],[contenteditable=true]",
      ) ||
      target.matches("html,body,iframe") ||
      target.closest("[inert],[hidden],[popover], [role=listbox],[role=menu]")
    )
      return
    const name = target.matches("button,[role=button]")
      ? "a button"
      : target.matches("a,[role=link]")
        ? "a link"
        : target.matches("input,textarea,select")
          ? "a field"
          : "a control"
    function box(element: Element) {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    function visible(el: Element) {
      const r = el.getBoundingClientRect()
      return (
        r.width >= 4 &&
        r.height >= 4 &&
        r.right > 0 &&
        r.bottom > 0 &&
        r.top < innerHeight &&
        r.left < innerWidth &&
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
    }
    function sample(el: HTMLElement) {
      if (document.activeElement !== el || !document.hasFocus() || !visible(el)) return
      const modals = [
        ...document.querySelectorAll(
          "dialog:modal,dialog[open][aria-modal=true],[role=dialog][aria-modal=true],[role=alertdialog][aria-modal=true]",
        ),
      ].filter((d) => !d.closest("[inert],[hidden],[aria-hidden=true]") && visible(d))
      if (modals.length > 1) return
      const modal = modals[0]
      if (modal && !modal.contains(el) && !modal.matches(":focus-within")) {
        // Popup content may be rendered in a separate portal.
        const owners = [modal, ...modal.querySelectorAll("[aria-owns],[aria-controls]")]
        if (
          owners.some((node) =>
            ["aria-owns", "aria-controls"].some((attr) =>
              node
                .getAttribute(attr)
                ?.split(/\s+/)
                .some((id) => document.getElementById(id)?.contains(el)),
            ),
          )
        )
          return
        return { kind: "outside" as const, element: modal }
      }
      if (
        getComputedStyle(el).pointerEvents === "none" ||
        el.matches("input[type=radio],input[type=checkbox]")
      )
        return
      const b = el.getBoundingClientRect()
      if (b.x < 0 || b.y < 0 || b.right > innerWidth || b.bottom > innerHeight) return
      let cover = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
      while (cover && !["fixed", "sticky"].includes(getComputedStyle(cover).position))
        cover = cover.parentElement
      if (
        !cover ||
        el.contains(cover) ||
        cover.contains(el) ||
        cover.closest("label,[popover]") ||
        !visible(cover)
      )
        return
      // Only flag a single solid layer intercepting the entire target.
      if (!getComputedStyle(cover).backgroundColor.startsWith("rgb(")) return
      for (let node: Element | null = cover; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.opacity !== "1" || style.filter !== "none" || style.clipPath !== "none") return
      }
      for (const x of [b.x + 1, b.right - 1, b.x + b.width / 2])
        for (const y of [b.y + 1, b.bottom - 1, b.y + b.height / 2])
          if (!cover.contains(document.elementFromPoint(x, y))) return
      return { kind: "covered" as const, element: cover }
    }
    const a = sample(target)
    if (!a) return
    const bounds = () => [box(target), box(a.element)]
    const first = bounds()
    await new Promise((resolve) => setTimeout(resolve, 110))
    const b = sample(target)
    if (
      !b ||
      a.kind !== b.kind ||
      a.element !== b.element ||
      JSON.stringify(first) !== JSON.stringify(bounds())
    )
      return
    return { name, kind: a.kind, boxes: first }
  })
  if (!match) return
  const { name, boxes } = match
  return match.kind === "outside"
    ? {
        id: "modal-focus",
        title: "Keyboard focus outside an open dialog",
        expected: "Tab and Shift+Tab keep keyboard focus inside the modal until it closes.",
        actual: key + " left focus on " + name + " outside the dialog while it was still open.",
        advice:
          "Follow the Tab order in both directions. Check whether a keyboard user can interact with the page behind the dialog.",
        boxes,
      }
    : {
        id: "covered-focus",
        title: "Keyboard focus behind another element",
        expected: "The focused control stays in view during keyboard navigation.",
        actual:
          key +
          " focused " +
          name +
          " behind a fixed or sticky layer. The same layer covered all nine points checked on the control.",
        advice: "Follow the Tab order at this width and check whether the focused control is visible.",
        boxes,
      }
}
