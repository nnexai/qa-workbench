import { type Traffic } from "./browser.ts"
import { type Kit, probe } from "./checks.ts"
import { type Check, type Finding } from "./model.ts"
import { timingSummary } from "./metrics.ts"
import { timingConcerns } from "./quality.ts"
import { regions } from "./regions.ts"

import { smokeGoal } from "./request.ts"
const pages = [
  ["render", "Page readiness"],
  ["layout", "Layout and overflow"],
  ["hit-test", "Pointer targets"],
  ["accessibility", "Accessibility scan"],
  ["keyboard", "Keyboard navigation"],
  ["health", "Browser errors"],
] as const
export const smokeTitles = [...pages.map(([, title]) => title), "Loading and layout stability"]
export const smokeCheck: Check = {
  id: "smoke",
  title: smokeGoal,
  effect: "inspect",
  required: [...pages.map(([id]) => id), "timing"],
  instructions: [
    "Open the page in a fresh guest browser at each width.",
    "Check rendering, scrolling, pointer targets and accessibility without activating controls.",
    "Sample keyboard focus, browser errors and loading performance.",
  ],
}

// One document per width. The keyboard sample runs after the passive checks
// so it cannot change the layout observed by the accessibility scan.
export async function smoke(kit: Kit, traffic: Traffic) {
  const { page } = kit
  // Capture an unmet readiness condition immediately. Otherwise leave a
  // short observation window for delayed rendering and layout shifts.
  if (!traffic.readyIssue) {
    await page.waitForLoadState("load", { timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(300)
  }
  let screenshot: string | undefined
  for (const [id, title] of pages) {
    kit.step(title)
    let observation: Finding
    try {
      const { boxes, ...data } = await probe(page, id, traffic)
      if (id === "render" || id === "keyboard" || boxes?.length) screenshot = await kit.capture()
      const evidence = id === "health" ? undefined : screenshot
      observation = {
        id,
        title,
        ...data,
        evidence,
        regions: evidence && boxes ? regions(boxes, page.viewportSize()) : undefined,
      }
    } catch {
      observation = {
        id,
        title,
        status: "inconclusive",
        expected: "Run the browser check on the loaded page.",
        actual: "The browser could not complete this check.",
      }
    }
    kit.record(observation)
    if (id === "render" && observation.status !== "pass") return
  }
  const concerns = timingConcerns(traffic.timing)
  const reading = timingSummary(traffic.timing ?? {})
  kit.record({
    id: "timing",
    title: "Loading and layout stability",
    status: !reading ? "inconclusive" : concerns.length ? "review" : "pass",
    expected: "The page shows its content promptly and avoids unexpected movement.",
    actual: concerns.join(" ") || reading || "No browser timings were available.",
    advice: concerns.length ? "Repeat this test to see whether the signal persists." : undefined,
  })
}
