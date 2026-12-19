import type { Action } from "./actions.ts"
import { httpSummary, type Traffic } from "./browser.ts"
import { probe, type Kit } from "./checks.ts"
import { regions, type Box } from "./regions.ts"
import type { Finding } from "./model.ts"

type Sample = Pick<Finding, "steps" | "evidence">
type Issue = Pick<Finding, "id" | "title" | "expected" | "actual" | "advice"> & { boxes?: Box[] }
const interactive = new Set([
  "button",
  "link",
  "textbox",
  "combobox",
  "radio",
  "checkbox",
  "switch",
  "spinbutton",
])

// Only role counts and element geometry leave this function. Do not retain the accessibility tree, text,
// attributes, error messages, request URLs or response bodies.
function unnamed(tree: unknown) {
  const counts = new Map<string, number>()
  let position = ""
  const boxes: Box[] = []
  const pending: unknown[] = [tree]
  while (pending.length) {
    const node = pending.pop()
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) pending.push(node[i])
    } else if (node && typeof node === "object") {
      const { role, name, children } = node as Record<string, unknown>
      const box = (node as { box?: Box }).box
      if (
        typeof role === "string" &&
        interactive.has(role) &&
        !name &&
        box &&
        box.width > 0 &&
        box.height > 0
      ) {
        boxes.push(box)
        counts.set(role, (counts.get(role) ?? 0) + 1)
        if (!position)
          position = `First ${role} at (${Math.round(box.x)}, ${Math.round(box.y)}) · ${Math.round(box.width)} × ${Math.round(box.height)} px.`
      }
      if (children) pending.push(children)
    }
  }
  if (!counts.size) return
  const names = [...counts].map(([role, n]) => `${n} ${role}${n === 1 ? "" : /x$/.test(role) ? "es" : "s"}`)
  return { actual: `Controls without accessible names · ${names.join(", ")}. ${position}`, boxes }
}

export class QualityMonitor {
  private kit: Kit
  private traffic: Traffic
  private inScope: () => boolean
  private record: (f: Finding) => void
  private seen = new Map<string, string>()
  get reported() {
    return this.seen.size ? [...this.seen.values()] : undefined
  }
  private firstError?: Sample
  private lastWasCheck = false
  samples = 0
  missed = 0
  constructor(kit: Kit, traffic: Traffic, inScope: () => boolean, record: (finding: Finding) => void) {
    this.kit = kit
    this.traffic = traffic
    this.inScope = inScope
    this.record = record
  }

  // This is a bounded, passive sample of the live journey. Never click, move
  // focus, run page scripts from the model or create extra browser sessions.
  async sample(steps: string[], action?: Action, evidence?: string) {
    const point = action?.op === "checkpoint" || action?.op === "audit" || action?.op === "observe"
    const skip = point && this.lastWasCheck
    this.lastWasCheck = point
    if (skip || this.samples + this.missed >= 30) return
    if (
      action &&
      !point &&
      !["click", "click_text", "select", "wait", "back", "reset", "press"].includes(action.op)
    )
      return
    if (!this.inScope() || this.seen.size === 2) return
    const { page } = this.kit
    const issues: Issue[] = []
    const before = page.url()
    try {
      if (!this.seen.has("layout")) {
        const layout = await probe(page, "layout", this.traffic)
        if (layout.status === "review")
          issues.push({
            id: "layout",
            title: "Unexpected scrolling",
            expected: layout.expected,
            actual: layout.actual,
            advice: layout.advice,
            boxes: layout.boxes,
          })
      }
      if (!this.seen.has("names")) {
        const controls = unnamed(await page.locator("body").ariaSnapshotJSON({ boxes: true, timeout: 1500 }))
        if (controls)
          issues.push({
            id: "names",
            title: "Controls without accessible names",
            expected: "Interactive controls expose a name to assistive technology.",
            ...controls,
            advice: "Check the visible control and its associated label with a screen reader.",
          })
      }
      if (!this.inScope() || page.url() !== before) {
        this.missed++
        return
      }
      this.samples++
    } catch {
      this.missed++
      return
    }
    const error = !this.firstError && (this.traffic.failures || this.traffic.exceptions)
    if (!issues.length && !error) return
    // Reuse a checkpoint image. On other screens mask editable fields too.
    const image =
      evidence ??
      (await this.kit.capture({
        mask: ["input:not([type=button],[type=submit]),textarea,[contenteditable=true]"],
      }))
    const at = { steps: steps.slice(-200), evidence: image }
    if (error) this.firstError = at
    for (const { boxes, ...issue } of issues) {
      this.seen.set(issue.id, issue.actual)
      const action = steps.findLast((s) => !s.startsWith("Wait ") && !s.startsWith("Check "))
      const where = action ? ` After “${action}”.` : steps.length ? "" : " On the opening screen."
      this.record({
        ...issue,
        ...at,
        regions: image && boxes ? regions(boxes, page.viewportSize()) : undefined,
        actual: issue.actual + where,
        source: "audit",
        status: "review",
      })
    }
  }

  finish() {
    const t = this.traffic
    if (!t.failures && !t.exceptions) return
    this.record({
      id: "health",
      title: "Browser errors during the journey",
      expected: "The journey completes without an uncaught error or an unsuccessful HTTP response.",
      actual:
        [
          t.exceptions && `${t.exceptions} uncaught exception${t.exceptions === 1 ? "" : "s"}`,
          t.failures && httpSummary(t),
        ]
          .filter(Boolean)
          .join(" and ") + ".",
      advice:
        "Check whether the app handled the response as intended. A failed request alone does not establish a defect.",
      ...this.firstError,
      source: "audit",
      status: "review",
    })
  }
}
