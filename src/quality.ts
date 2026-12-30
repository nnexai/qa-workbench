import type { Action } from "./actions.ts"
import type { DigitChange } from "./field-edit.ts"
import { httpSummary, type Traffic } from "./browser.ts"
import { httpDetail, httpEvidence } from "./http-observations.ts"
import { hits, pointerControls, probe, type Kit } from "./checks.ts"
import { tabIssue } from "./focus.ts"
import { maskEdits, regions, type Box } from "./regions.ts"
import type { BrowserTiming } from "./metrics.ts"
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

// These are local observations from a short run. Only substantial delays
// and unexpected movement warrant review. Missing data implies no judgment.
export function timingConcerns(t?: BrowserTiming) {
  if (!t) return []
  return [
    t.cls !== undefined &&
      t.cls > 0.1 &&
      `Content shifted unexpectedly (layout shift score ${t.cls.toFixed(3)}).`,
    t.lcpMs !== undefined &&
      t.lcpMs > 4000 &&
      `The largest content took ${(t.lcpMs / 1000).toFixed(1)} seconds to appear.`,
    t.interactionMs !== undefined &&
      t.interactionMs > 500 &&
      `An interaction took ${t.interactionMs} ms to show a response.`,
  ].filter((line): line is string => !!line)
}

export class QualityMonitor {
  private kit: Kit
  private traffic: Traffic
  private inScope: () => boolean
  private record: (f: Finding) => void
  private seen = new Map<string, string>()
  get reported() {
    const signals = [...this.seen.values(), ...timingConcerns(this.traffic.timing)]
    if (this.traffic.failures) signals.push(httpSummary(this.traffic))
    return signals.length ? signals : undefined
  }
  private lastError?: Sample
  private sampledErrors = 0
  private latestSteps: string[] = []
  private lastWasCheck = false
  samples = 0
  missed = 0
  // Only successful samples participate in a recheck. The key describes
  // the steps leading to the sample, never the visible contents or verdict.
  points: { key: string; warnings: string[] }[] = []
  constructor(kit: Kit, traffic: Traffic, inScope: () => boolean, record: (finding: Finding) => void) {
    this.kit = kit
    this.traffic = traffic
    this.inScope = inScope
    this.record = record
  }

  // This is a bounded, passive sample of the live journey. Never click, move
  // focus, run page scripts from the model or create extra browser sessions.
  async sample(steps: string[], action?: Action, evidence?: string, key?: string, edit?: DigitChange) {
    this.latestSteps = steps
    const point = action?.op === "checkpoint" || action?.op === "audit" || action?.op === "observe"
    const skip = point && this.lastWasCheck
    this.lastWasCheck = point
    if (skip || this.samples + this.missed >= 30) return
    if (
      action &&
      !point &&
      ![
        "click",
        "click_text",
        "download",
        "overlap",
        "select",
        "wait",
        "back",
        "reset",
        "reload",
        "watch_reload",
        "fresh_guest",
        "guest_tab",
        "press",
        "scroll",
        "drag",
      ].includes(action.op)
    )
      return
    if (!this.inScope()) return
    const { page } = this.kit
    const issues: Issue[] = []
    if (edit && !this.seen.has("changed-digits"))
      issues.push({
        id: "changed-digits",
        title: "Digits changed after leaving a field",
        expected: "Formatting should preserve the entered digits or explain the correction.",
        actual:
          (edit.label ? "“" + edit.label + "”" : "A text field") +
          " contained different digits after focus moved away. The field was not marked invalid. Separators were ignored.",
        advice: "Check whether this conversion was intended. Compare valid and invalid inputs.",
        boxes: [edit.box],
      })
    const before = page.url()
    try {
      if (
        action?.op === "press" &&
        (action.key === "Tab" || action.key === "Shift+Tab") &&
        !(this.seen.has("modal-focus") && this.seen.has("covered-focus"))
      ) {
        const issue = await tabIssue(page, action.key)
        if (issue && !this.seen.has(issue.id)) issues.push(issue)
      }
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
      if (!this.seen.has("overlap") || !this.seen.has("nested-action")) {
        const controls = page.locator(pointerControls)
        const initial = await hits(controls)
        const conflicts = this.seen.has("overlap") ? [] : initial.overlaps
        const nested = this.seen.has("nested-action") ? [] : initial.nested
        if (conflicts.length || nested.length) {
          // Re-sample after a short transition so a passing animation alone
          // does not generate a finding.
          await page.waitForTimeout(80)
          const near = (a: Box, b: Box) =>
            Math.abs(a.x - b.x) < 2 &&
            Math.abs(a.y - b.y) < 2 &&
            Math.abs(a.width - b.width) < 2 &&
            Math.abs(a.height - b.height) < 2
          const second = await hits(controls)
          const stable = second.nested.filter((b) =>
            nested.some(
              (a) =>
                a.outer === b.outer &&
                a.inner === b.inner &&
                near(a.target, b.target) &&
                near(a.covering, b.covering),
            ),
          )
          const embedded = stable[0]
          if (embedded)
            issues.push({
              id: "nested-action",
              title: "Another action at the center of a control",
              expected: "The center of each control activates the intended action.",
              actual: "The center of a " + embedded.outer + " targets a " + embedded.inner + " inside it.",
              advice: "Check the center and the edge separately. Give each action its own target.",
              boxes: [embedded.target, embedded.covering],
            })
          const still = second.overlaps.filter((b) =>
            conflicts.some((a) => near(a.target, b.target) && near(a.covering, b.covering) &&
              ((a.intercepted > 1 && b.intercepted > 1) || (a.center === "covered" && b.center === "covered"))),
          )
          const pair = still[0]
          if (pair) {
            const center = pair.center === "clear" ? " Its center remained reachable." :
              pair.center === "covered" ? " Its center was covered." : ""
            const positions = pair.positions.map(([x, y]) => `(${x}, ${y})`).join(" and ")
            const size = page.viewportSize()
            issues.push({
              id: "overlap",
              title: "Overlapping controls",
              expected: "Each visible control receives clicks within its own bounds.",
              actual:
                still.length === 1
                  ? `A second control intercepted ${pair.intercepted} of ${pair.samples} pointer samples${pair.side ? " along the " + pair.side + " edge" : ""} of the first control.` + center
                  : `Other controls intercepted pointer samples on ${still.length} controls.`,
              advice: size && still.length === 1
                ? `An overlap can be intentional. If safe, check which action fires near ${positions}, in pixels from the top left of the ${size.width} × ${size.height} viewport.`
                : "An overlap can be intentional. Compare the highlighted areas and check which action fires at each.",
              boxes: still.flatMap((o) => [o.target, o.covering]),
            })
          }
        }
      }
      if (!this.inScope() || page.url() !== before) {
        this.missed++
        return
      }
      this.samples++
      const location = action ? key : "entry"
      if (location) this.points.push({ key: location, warnings: issues.map((i) => i.id) })
    } catch {
      this.missed++
      return
    }
    const errors = this.traffic.failures + this.traffic.exceptions
    const error = this.sampledErrors < errors
    if (!issues.length && !error) return
    // Reuse a checkpoint image. On other screens mask editable fields too.
    const image =
      (action?.op === "download" ? undefined : evidence) ?? (await this.kit.capture({ mask: maskEdits }))
    const at = { steps: steps.slice(-200), evidence: image }
    if (error) {
      this.lastError = at
      this.sampledErrors = errors
    }
    for (const { boxes, ...issue } of issues) {
      this.seen.set(issue.id, issue.actual)
      const action = steps.findLast((s) => !s.startsWith("Wait ") && !s.startsWith("Check "))
      const where = action ? ` After “${action}”.` : steps.length ? "" : " On the opening screen."
      this.record({
        ...issue,
        ...at,
        regions: image && boxes ? regions(boxes, page.viewportSize()) : undefined,
        actual: issue.actual + (issue.id === "modal-focus" || issue.id === "covered-focus" ? "" : where),
        source: "audit",
        status: "review",
      })
    }
  }

  finish() {
    const t = this.traffic
    const timing = timingConcerns(t.timing)
    if (timing.length)
      this.record({
        id: "timing",
        title: "Page movement or delay",
        expected: "Content stays in place and the interface responds promptly.",
        actual: timing.join(" "),
        advice:
          "Repeat this test to check whether the delay or movement recurs. These readings come from this browser session.",
        source: "audit",
        status: "review",
      })
    if (!t.failures && !t.exceptions) return
    const network = httpEvidence(t)
    const matched = this.sampledErrors === t.failures + t.exceptions ? this.lastError : undefined
    const steps = this.latestSteps.slice(
      0,
      Math.max(matched?.steps?.length ?? 0, ...(network ?? []).map((i) => i.step ?? 0)),
    )
    const detail = httpDetail(t, steps)
    this.record({
      id: "health",
      title: "Browser errors during the journey",
      expected: "The journey completes without an uncaught error or an unsuccessful HTTP response.",
      actual: [
        t.exceptions && `${t.exceptions} uncaught exception${t.exceptions === 1 ? "" : "s"}.`,
        t.failures && (detail || httpSummary(t) + "."),
      ]
        .filter(Boolean)
        .join(" "),
      network,
      steps,
      evidence: matched?.evidence,
      advice:
        "Check whether the app handled the response as intended. A failed request alone does not establish a defect.",
      source: "audit",
      status: "review",
    })
  }
}
