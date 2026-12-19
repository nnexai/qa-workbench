import { randomUUID } from "node:crypto"
import type { Page } from "playwright-core"
import type { Finding } from "./model.ts"

type Watch = { origin: string; phrase: string; masks: string[] }
type Reading = { frames: number; hits: number; first?: number; until: number; limited: boolean }

// This function runs in a private script world from the start of the next
// document. Only counters and times leave the page. A late screenshot of
// the settled page would be poor evidence of a transient message.
function arm(options: Watch) {
  if (self !== top || location.origin !== options.origin) return
  const result: Reading = { frames: 0, hits: 0, until: 0, limited: false }
  const normalize = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase()
  const phrase = normalize(options.phrase)
  const ignore = [
    "script",
    "style",
    "noscript",
    "textarea",
    "option",
    "[contenteditable=true]",
    ...options.masks,
  ].join(",")
  let timer = 0
  function frame() {
    try {
      if (performance.now() > 21000 || result.frames >= 1200 || document.visibilityState !== "visible") {
        result.limited = true
        return
      }
      const body = document.body
      if (body && body.getClientRects().length > 0) {
        const nodes = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        let count = 0
        let hit = false,
          content = false
        while (nodes.nextNode()) {
          if (++count > 5000) {
            result.limited = true
            return
          }
          const node = nodes.currentNode
          const value = normalize(node.nodeValue ?? "")
          if (!value) continue
          const el = node.parentElement
          if (
            !content &&
            el &&
            !el.closest(ignore) &&
            el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          )
            content = true
          if (!value.includes(phrase)) continue
          if (
            !el ||
            el.closest(ignore) ||
            !Array.from(el.getClientRects()).some((b) => b.width > 0 && b.height > 0) ||
            !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          )
            continue
          const area = document.createRange()
          area.selectNodeContents(node)
          if (
            Array.from(area.getClientRects()).some(
              (b) =>
                b.height > 0 &&
                b.width > 0 &&
                b.right > 0 &&
                b.bottom > 0 &&
                b.top < innerHeight &&
                b.left < innerWidth,
            )
          ) {
            hit = true
            break
          }
        }
        if (content) {
          result.frames++
          result.until = Math.round(performance.now())
          if (hit) {
            result.hits++
            result.first ??= result.until
          }
        }
      }
      timer = requestAnimationFrame(frame)
    } catch {
      result.limited = true
    }
  }
  timer = requestAnimationFrame(frame)
  Object.assign(globalThis, {
    finishWatch: () => {
      cancelAnimationFrame(timer)
      return result
    },
  })
}

export async function watchReload(
  page: Page,
  phrase: string,
  masks: string[],
  milliseconds: number,
  reload: () => Promise<void>,
): Promise<Pick<Finding, "status" | "actual">> {
  const client = await page.context().newCDPSession(page)
  const worldName = "workbench-" + randomUUID()
  const readings: number[] = []
  let identifier: string | undefined
  const unavailable = {
    status: "inconclusive" as const,
    actual:
      "The browser could not monitor a single, visible document from the start of reload. Check the final page separately.",
  }
  try {
    await client.send("Page.enable")
    const { frameTree } = await client.send("Page.getFrameTree")
    client.on("Runtime.executionContextCreated", ({ context }) => {
      if (context.name === worldName && context.auxData?.frameId === frameTree.frame.id)
        readings.push(context.id)
    })
    await client.send("Runtime.enable")
    const settings: Watch = { origin: new URL(page.url()).origin, phrase, masks }
    const setup = await client.send("Page.addScriptToEvaluateOnNewDocument", {
      worldName,
      source: `(${arm.toString()})(${JSON.stringify(settings)})`,
    })
    identifier = setup.identifier
    await reload()
    await page.waitForTimeout(milliseconds)
    if (readings.length !== 1) return unavailable
    const response = await client
      .send("Runtime.evaluate", {
        contextId: readings[0]!,
        expression: "globalThis.finishWatch?.()",
        returnByValue: true,
      })
      .catch(() => undefined)
    const result = response?.result.value as Reading | undefined
    if (!result || readings.length !== 1) return unavailable
    const { hits, first, frames, until, limited } = result
    const target = JSON.stringify(phrase)
    if (hits)
      return {
        status: "fail",
        actual: `Found ${target} in ${hits} of ${frames} animation frames during reload. First match ${first} ms after navigation.${limited ? " Monitoring ended early." : ""}`,
      }
    if (limited || frames < 2) return unavailable
    return {
      status: "pass",
      actual: `No match for ${target} in ${frames} animation frames during reload, through ${until} ms after navigation. Checked on-screen text in the main document.`,
    }
  } finally {
    if (identifier)
      await client.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => {})
    await client.detach().catch(() => {})
  }
}
