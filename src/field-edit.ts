import type { Locator } from "playwright-core"
import type { Box } from "./regions.ts"

export type DigitChange = { box: Box; label?: string }
export type DigitEntry = { field: Locator; label?: string }

// Inspect the state only after the normal action has stopped. A field that
// unlocks during loading must still benefit from Playwright's built-in wait.
// Never pass a browser exception, field value or attempted input to the agent.
export async function blockedEdit(field: Locator) {
  const reason = await field
    .evaluate(
      (el) => {
        if (
          el.matches(":disabled") ||
          el.closest("[aria-disabled]")?.getAttribute("aria-disabled") === "true"
        )
          return "disabled"
        if (el.matches("input[readonly],textarea[readonly],[aria-readonly=true]")) return "read-only"
        return undefined
      },
      undefined,
      { timeout: 350 },
    )
    .catch(() => undefined)
  if (reason)
    return (
      "The field was " +
      reason +
      " when the edit stopped. Check for an edit action or an earlier choice that enables changes."
    )
}

// Keep both values in the page. Only inspect the exact text input that
// was edited and only on a real focus transfer. This is supplementary
// evidence, never a reason to interrupt the user's test.
export async function beforeTab({ field, label }: DigitEntry, masks: string[]) {
  const snapshot = await field
    .evaluateHandle(
      (node, masks) => {
        if (
          !(node instanceof HTMLInputElement) ||
          node.type !== "text" ||
          !node.matches(":focus") ||
          node.readOnly ||
          node.disabled ||
          node.matches(
            '[role=combobox],[role=spinbutton],[autocomplete*="cc-" i],[autocomplete="one-time-code" i],[aria-autocomplete]',
          ) ||
          (masks.length && node.closest(masks.join(",")))
        )
          return null
        const digits = node.value.trim().replace(/(?<=\d)[ ./-]+(?=\d)/g, "")
        if (!/^\d{4,12}$/.test(digits)) return null
        return { node, digits }
      },
      masks,
      { timeout: 300 },
    )
    .catch(() => undefined)
  if (!snapshot) return
  return {
    async changed(): Promise<DigitChange | undefined> {
      const box = await snapshot
        .evaluate((data) => {
          if (!data) return
          const { node, digits } = data
          if (
            !node.isConnected ||
            node.matches(":focus,:invalid") ||
            node.type !== "text" ||
            node.closest("[aria-invalid]:not([aria-invalid=false]),[inert],[hidden]") ||
            !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          )
            return
          const current = node.value.trim().replace(/(?<=\d)[ ./-]+(?=\d)/g, "")
          if (!/^\d+$/.test(current) || current === digits) return
          const { x, y, width, height } = node.getBoundingClientRect()
          if (width > 0 && height > 0) return { x, y, width, height }
        })
        .catch(() => undefined)
      if (box) return { box, label }
    },
    dispose: () => snapshot.dispose().catch(() => {}),
  }
}
