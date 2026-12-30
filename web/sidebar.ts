const gap = 20

// A column beside the main content scrolls with the document and never on its
// own. A column that fits stays at the top. A taller one moves up with the page
// until its end is visible and stays there.
function fit(panel: HTMLElement) {
  panel.style.setProperty("--sidebar-top", Math.min(gap, innerHeight - panel.offsetHeight - gap) + "px")
}

// Scrolling by the usual distance does not reveal the start of a tall column
// that is held in place. Return to the position where that part belongs.
function bringIntoView(target: HTMLElement, panel: HTMLElement) {
  const { top } = target.getBoundingClientRect()
  if (top >= 0 && top < innerHeight * 0.75) return
  if (getComputedStyle(panel).position !== "sticky") return target.scrollIntoView({ block: "start" })
  const inside = top - panel.getBoundingClientRect().top
  scrollBy(0, panel.parentElement!.getBoundingClientRect().top + inside - gap)
}

/** Use as the ref of an aside, or call it from an effect and return the result. */
export function sidebar(panel: HTMLElement | null) {
  if (!panel) return
  const update = () => fit(panel)
  // A pointer already shows what it uses. Moving the page would lose the click.
  const follow = ({ target }: FocusEvent) =>
    requestAnimationFrame(() => {
      if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return
      if (target.getBoundingClientRect().top < 0) bringIntoView(target, panel)
    })
  const observer = new ResizeObserver(update)
  observer.observe(panel)
  addEventListener("resize", update)
  panel.addEventListener("focusin", follow)
  return () => {
    observer.disconnect()
    removeEventListener("resize", update)
    panel.removeEventListener("focusin", follow)
  }
}

/** Focus a panel or something inside it, and show where it starts. */
export function revealPanel(target: HTMLElement) {
  const panel = target.closest("aside")!
  fit(panel)
  target.focus({ preventScroll: true })
  bringIntoView(target, panel)
}
