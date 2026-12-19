import { readFileSync } from "node:fs"
import type { CDPSession } from "playwright-core"
import type { BrowserTiming } from "./metrics.ts"

let source: string | undefined
function script() {
  if (source) return source
  // Use the packaged classic browser build offline, in a separate world.
  const library = readFileSync(new URL("./web-vitals.iife.js", import.meta.resolve("web-vitals")), "utf8")
  source = `(() => {
    if (self !== top) return
    ${library}
    const report = (name, value) => recordTiming(JSON.stringify([name, value]))
    webVitals.onLCP(m=>report("lcpMs",m.value),{reportAllChanges:true})
    webVitals.onCLS(m=>report("cls",m.value),{reportAllChanges:true})
    // Short test sessions can end before a percentile is available.
    // Record the slowest observed interaction directly from Event Timing.
    let peak = -1
    const input = new PerformanceObserver(list=>{
      for(const entry of list.getEntries()) {
        if(entry.interactionId && entry.duration > peak) {
          peak=entry.duration
          report("interactionMs",peak)
        }
      }
    })
    for (const type of ["event","first-input"]) input.observe({type,buffered:true,durationThreshold:16})
  })()`
  return source
}

// The page cannot call the isolated binding. Retain only the largest numeric
// readings across top-level documents in this one browser journey.
export async function watchTiming(client: CDPSession) {
  const values: BrowserTiming = {}
  const worldName = "workbench-timing"
  await client.send("Page.enable")
  await client.send("Runtime.enable")
  await client.send("Runtime.addBinding", { name: "recordTiming", executionContextName: worldName })
  client.on("Runtime.bindingCalled", ({ name, payload }) => {
    if (name !== "recordTiming" || payload.length > 100) return
    try {
      const [key, value] = JSON.parse(payload)
      if (
        (key === "cls" || key === "lcpMs" || key === "interactionMs") &&
        Number.isFinite(value) &&
        value >= 0
      ) {
        const field = key as keyof BrowserTiming
        values[field] = Math.max(
          values[field] ?? 0,
          field === "cls" ? Number(value.toFixed(4)) : Math.round(value),
        )
      }
    } catch {
      /* Optional timing telemetry must not affect browser actions. */
    }
  })
  await client.send("Page.addScriptToEvaluateOnNewDocument", { worldName, source: script() })
  return values
}
