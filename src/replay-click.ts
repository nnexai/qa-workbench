import { setTimeout as pause } from "node:timers/promises"
import type { Page, Request } from "playwright-core"

// A single-page app can change its heading while the previous view's controls
// are still live. Let a burst of lazy scripts and data requests from this click finish before
// replay resolves another control. Never retry a click or await global idle.
export async function replayClick<T>(page: Page, signal: AbortSignal, click: () => Promise<T>) {
  const origin = new URL(page.url()).origin
  const inflight = new Set<Request>()
  let lastChange: number | undefined
  function started(r: Request) {
    if (!["fetch", "xhr", "script"].includes(r.resourceType())) return
    if (new URL(r.url()).origin !== origin) return
    inflight.add(r)
    lastChange = performance.now()
  }
  function ended(r: Request) {
    if (inflight.delete(r)) lastChange = performance.now()
  }
  page.on("request", started)
  page.on("requestfinished", ended)
  page.on("requestfailed", ended)
  try {
    const result = await click()
    const until = performance.now() + 2000
    while (lastChange !== undefined && !page.isClosed()) {
      const now = performance.now()
      const left = Math.min(until - now, inflight.size ? 50 : lastChange + 100 - now)
      if (left <= 0) break
      await pause(left, undefined, { signal })
    }
    return result
  } finally {
    page.off("request", started)
    page.off("requestfinished", ended)
    page.off("requestfailed", ended)
  }
}
