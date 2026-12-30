import assert from "node:assert/strict"
import type { Page } from "playwright-core"

export async function accessible(page: Page) {
  const issues = await page.evaluate(async () => {
    // Preact can reuse a primary button as a link. Measure the settled
    // colors rather than an intermediate frame of the CSS transition.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished),
    )
    const { violations } = await (window as any).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })
    return violations.map((v: { id: string; nodes: { html: string; failureSummary: string }[] }) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.html + " " + n.failureSummary),
    }))
  })
  assert.deepEqual(issues, [])
}

export async function fits(page: Page) {
  for (const width of [320, 390, 812, 1024, 1320]) {
    await page.setViewportSize({ width, height: 825 })
    const overflow = await page.evaluate(() => {
      const dialog = document.querySelector("dialog")
      const nav = document.querySelector("nav")
      return (
        document.documentElement.scrollWidth > document.documentElement.clientWidth ||
        !!(nav && nav.scrollWidth > nav.clientWidth + 1) ||
        !!(dialog && dialog.scrollWidth > dialog.clientWidth)
      )
    })
    assert.equal(overflow, false, "Horizontal overflow at " + width)
  }
}
