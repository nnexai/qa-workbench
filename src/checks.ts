import { containsPhrase } from "./phrases.ts"
import { captureFor, type Box } from "./regions.ts"
import axe from "axe-core"
import { setTimeout as delay } from "node:timers/promises"
import { type Page, type Locator } from "playwright-core"
import { settle, httpSummary, type Traffic } from "./browser.ts"
import { httpDetail, httpEvidence } from "./http-observations.ts"
import { InputError, type Finding, type Outcome, type Plan, type Step } from "./model.ts"
import { pointerActions } from "./pointer.ts"

export type Kit = {
  page: Page
  width: number
  screenshots?: boolean
  fixture: Record<string, string>
  step: (text: string) => void
  record: (row: Finding) => void
  issue?: (row: Finding, from?: "reviewer") => void
  capture: (options?: {
    mask?: string[]
    clip?: { x: number; y: number; width: number; height: number }
  }) => Promise<string | undefined>
  audit: (probe: string, id: string, title: string) => Promise<void>
  settle: () => Promise<void>
}
type Result = Omit<Finding, "id" | "title" | "evidence" | "regions"> & { boxes?: Box[] }
export const pointerControls =
  "button,a[href],input,select,textarea,[role=button],[role=link],[role=combobox],[role=switch],[role=checkbox],[role=radio]"
export async function hits(locator: Locator) {
  return locator.evaluateAll((controls, { selector, actions }) => {
    const modal = document.querySelector("dialog[open],[role=dialog][aria-modal=true]")
    const visible = controls.filter((el) => {
      if (modal && !modal.contains(el)) return false
      const style = getComputedStyle(el)
      return !(
        el.matches(":disabled,[aria-disabled=true]") ||
        el.closest("[inert],[hidden]") ||
        style.visibility !== "visible" ||
        style.pointerEvents === "none" ||
        Number(style.opacity) === 0
      )
    })
    let count = 0,
      samples = 0,
      intercepted = 0
    const issues: string[] = []
    const boxes: Box[] = []
    const nested: { target: Box; covering: Box; outer: string; inner: string }[] = []
    type Point = { x: number; y: number; dx: number }
    const overlaps: {
      target: Box; covering: Box; intercepted: number; samples: number; side: string
      center?: "clear" | "covered"; positions: [number, number][]
    }[] = []
    for (const [i, el] of visible.slice(0, 200).entries()) {
      const r = el.getBoundingClientRect()
      let left = Math.max(0, r.left),
        right = Math.min(innerWidth, r.right),
        top = Math.max(0, r.top),
        bottom = Math.min(innerHeight, r.bottom)
      for (let node = el.parentElement; node; node = node.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(node),
          box = node.getBoundingClientRect()
        if (overflowX !== "visible") {
          left = Math.max(left, box.left)
          right = Math.min(right, box.right)
        }
        if (overflowY !== "visible") {
          top = Math.max(top, box.top)
          bottom = Math.min(bottom, box.bottom)
        }
      }
      if (right - left < 8 || bottom - top < 8) continue
      count++
      const before = intercepted
      const startSamples = samples
      const conflicts = new Map<Element, Point[]>()
      let center: Element | null = null
      for (const dx of [0.12, 0.5, 0.88])
        for (const dy of [0.15, 0.5, 0.85]) {
          const x = left + (right - left) * dx,
            y = top + (bottom - top) * dy
          const hit = document.elementFromPoint(x, y)
          // Rounded corners and clip paths can put a sample outside the
          // target's actual shape even when the point is in its rectangle.
          if (!el.contains(hit) && !document.elementsFromPoint(x, y).some((node) => el.contains(node)))
            continue
          samples++
          // A clipped rectangle's midpoint may not be the control's center.
          const atCenter = dx === 0.5 && dy === 0.5 &&
            Math.abs(x - (r.left + r.width / 2)) < 1 &&
            Math.abs(y - (r.top + r.height / 2)) < 1
          // Use the same ownership rule as a real click. A menu item or
          // option inside a button does not confirm the outer action.
          if (atCenter) center = hit?.closest(actions) ?? null
          // A nested link can consume a click even though the outer
          // control still contains the hit. Only report an independent
          // action at the actual center, never icons or a label wrapper.
          if (
            atCenter &&
            el.contains(hit) &&
            el.matches("button,a[href],[role=button],[role=link],[role=switch],[role=checkbox],[role=radio]")
          ) {
            const child = center
            if (
              child &&
              child !== el &&
              el.contains(child) &&
              child.matches("a[href],button,[role=link],[role=button],[role^=menuitem]") &&
              !child.matches(":disabled,[aria-disabled=true]") &&
              child.checkVisibility({ opacityProperty: true, visibilityProperty: true })
            ) {
              const outer =
                ["switch", "checkbox", "radio"].find((role) => el.matches("[role=" + role + "]")) ??
                (el.matches("a[href],[role=link]") ? "link" : "button")
              const inner = child.matches("[role^=menuitem]") ? "menu item" :
                child.matches("a[href],[role=link]") ? "link" : "button"
              const rect = child.getBoundingClientRect()
              nested.push({
                target: { x: r.x, y: r.y, width: r.width, height: r.height },
                covering: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                outer,
                inner,
              })
              intercepted++
              if (issues.length < 3)
                issues.push("The center of a " + outer + " targets a nested " + inner + ".")
            }
          }
          if (!el.contains(hit)) {
            intercepted++
            // A label, child icon or custom wrapper can legitimately route
            // input. Only flag a separate control in passive journey checks.
            const other = hit?.closest(selector)
            if (
              other &&
              !other.contains(el) &&
              !el.contains(other) &&
              !el.closest("label")?.contains(other) &&
              !other.closest("label")?.contains(el)
            ) {
              const points = conflicts.get(other) ?? []
              if (atCenter) points.unshift({ x, y, dx })
              else points.push({ x, y, dx })
              conflicts.set(other, points)
            }
            if (issues.length < 3)
              issues.push(
                `${el.localName} ${i + 1} → ${hit?.localName || "none"} at (${Math.round(x)}, ${Math.round(y)})`,
              )
          }
        }
      if (before !== intercepted) {
        const box = { x: left, y: top, width: right - left, height: bottom - top }
        boxes.push(box)
        const pair = [...conflicts].sort((a, b) => b[1].length - a[1].length)[0]
        // One edge sample can be noise, but even a small button can take
        // over the exact center. Journey checks sample it again for stability.
        if (pair && (pair[1].length >= 2 || pair[0] === center)) {
          const [other, points] = pair
          const { x, y, width, height } = other.getBoundingClientRect()
          overlaps.push({
            target: box,
            covering: { x, y, width, height },
            intercepted: points.length,
            samples: samples - startSamples,
            side: points.every((p) => p.dx > 0.5) ? "right" : points.every((p) => p.dx < 0.5) ? "left" : "",
            center: center === el ? "clear" : center === other ? "covered" : undefined,
            positions: points.slice(0, 2).map((p) => [Math.round(p.x), Math.round(p.y)]),
          })
        }
      }
    }
    return { count, samples, intercepted, issues, boxes, overlaps, nested, truncated: visible.length > 200 }
  }, { selector: pointerControls, actions: pointerActions + ",[role=combobox]" })
}
export async function probe(page: Page, id: string, traffic: Traffic): Promise<Result> {
  if (id === "same-document") {
    const n = traffic.documentChanges
    return {
      status: n === undefined ? "inconclusive" : n ? "fail" : "pass",
      expected: "Keep the original page loaded throughout the flow.",
      actual:
        n === undefined
          ? "Document changes were not tracked."
          : `${n} top-level document replacements since entry. In-page routes and hash changes are excluded.`,
    }
  }
  if (id === "render") {
    if (traffic.response !== undefined && traffic.response >= 400)
      return {
        status: "fail",
        expected: "A successful entry response with visible page content.",
        actual: `The entry page returned HTTP ${traffic.response}.`,
        advice: "Check the configured entry link and the availability of this deployment.",
      }
    if (traffic.readyIssue)
      return {
        status: "inconclusive",
        blockedBy: "setup",
        expected: "The first element matching the environment’s ready selector is visible.",
        actual: traffic.readyIssue,
        network: httpEvidence(traffic),
        advice: "Check for startup errors and compare the environment’s ready selector with the current page.",
      }
    const { visible, minimal } = await page.evaluate(() => {
      const shown = (selector: string) =>
        Array.from(document.querySelectorAll(selector)).some((e) => {
          const rect = e.getBoundingClientRect()
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            e.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          )
        })
      const words = document.body.innerText.trim()
      const artwork = shown("canvas,img,svg,video")
      const interactive = shown(
        "button,input,textarea,select,summary,a[href],iframe,[role=button],[role=link],[tabindex],[contenteditable=true]",
      )
      return {
        visible: !!words || artwork || interactive,
        minimal: !artwork && !interactive && words.length < 220 && !shown("h1,h2,[role=heading]"),
      }
    })
    if (minimal && traffic.denied)
      return {
        status: "inconclusive",
        expected: "The application opens with usable page content.",
        actual: `The entry page returned HTTP ${traffic.response ?? "local"}, but Workbench blocked a request during startup. No visible controls or headings appeared.`,
        advice:
          "Review the blocked requests. If the application needs one to start, approve only the required access and repeat this check.",
      }
    return {
      status: visible ? "pass" : "inconclusive",
      expected: "Visible page content after navigation.",
      actual: visible
        ? `Content rendered. HTTP ${traffic.response ?? "local"}.`
        : "No rendered content was observed.",
      ...(!visible && traffic.failures
        ? { network: httpEvidence(traffic), advice: httpDetail(traffic) }
        : {}),
    }
  }
  if (id === "health") {
    const { exceptions, failures } = traffic
    return {
      status: exceptions || failures ? "review" : "pass",
      expected: "No uncaught exceptions or HTTP errors while loading.",
      actual: `${exceptions} uncaught exceptions · ${httpDetail(traffic) || httpSummary(traffic) + "."}`,
      network: httpEvidence(traffic),
      advice:
        exceptions || failures
          ? "Inspect the failing requests in a disposable session. Some applications handle HTTP errors intentionally."
          : undefined,
    }
  }
  if (id === "layout") {
    const { viewport, content, scrollbars, boxes } = await page.evaluate(() => {
      // A one-pixel underline outside a tab bar can create a complete vertical
      // scrollbar even when the page itself fits. Measure the scroll ranges,
      // which are observable with both overlay and classic scrollbars.
      const scrollbars: string[] = []
      const boxes: Box[] = []
      const modal = document.querySelector("dialog[open],[role=dialog][aria-modal=true]")
      const candidates = (modal ?? document).querySelectorAll(
        "nav, [role=navigation], [role=group], [role=toolbar], [role=tablist], :has(> button + button)",
      )
      for (const el of Array.from(candidates).slice(0, 200)) {
        if (!el.clientHeight || el.clientHeight > 120 || !el.clientWidth || el.closest("[hidden],[inert]"))
          continue
        const style = getComputedStyle(el)
        if (style.visibility !== "visible" || style.opacity === "0" || style.scrollbarWidth === "none")
          continue
        const near = (px: number, mode: string) => px > 0 && px <= 3 && (mode === "auto" || mode === "scroll")
        const x = el.scrollWidth - el.clientWidth,
          y = el.scrollHeight - el.clientHeight
        const ranges = []
        if (near(x, style.overflowX)) ranges.push(x + " px horizontal")
        if (near(y, style.overflowY)) ranges.push(y + " px vertical")
        if (!ranges.length) continue
        const box = el.getBoundingClientRect()
        boxes.push({ x: box.x, y: box.y, width: box.width, height: box.height })
        const role = el.getAttribute("role") ?? ""
        const kind = ["tablist", "toolbar", "group", "navigation"].includes(role) ? role : "control strip"
        scrollbars.push(
          `${kind} at (${Math.round(box.left + scrollX)}, ${Math.round(box.top + scrollY)}) · ${ranges.join(", ")} scroll range`,
        )
        if (scrollbars.length >= 5) break
      }
      return {
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
        scrollbars,
        boxes,
      }
    })
    return {
      boxes,
      status: content > viewport + 1 || scrollbars.length ? "review" : "pass",
      expected: "The document fits the viewport and compact controls have no stray scrollbars.",
      actual: [
        `${content} px of content in a ${viewport} px viewport.${content > viewport ? ` Overflow of ${content - viewport} px.` : ""}`,
        ...scrollbars,
      ].join(" "),
      advice: scrollbars.length
        ? "Check these controls with scrollbars set to always show. A border or active indicator may extend beyond the container."
        : undefined,
    }
  }
  if (id === "hit-test") {
    const h = await hits(page.locator(pointerControls))
    return {
      boxes: [...h.boxes, ...h.overlaps.map((o) => o.covering), ...h.nested.map((n) => n.covering)],
      status: h.count === 0 ? "inconclusive" : h.intercepted || h.truncated ? "review" : "pass",
      expected: "Visible controls receive pointer input at sampled points.",
      actual: h.count
        ? `${h.count} controls · ${h.intercepted} of ${h.samples} points intercepted. ${h.issues.join(" · ")}${h.truncated ? " First 200 controls sampled." : ""}`.trim()
        : "No visible controls were available to sample.",
      advice: h.intercepted
        ? "Check the reported positions after scrolling. A partial overlap may be intentional."
        : undefined,
    }
  }
  if (id === "accessibility") {
    await page.evaluate(axe.source)
    const snapshot = await page.evaluate(async () => {
      const result = await (window as any).axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })
      const boxes: Box[] = []
      for (const violation of result.violations) {
        for (const node of violation.nodes.slice(0, 40)) {
          // Cross-frame and shadow selectors are not document selectors.
          const target = node.target
          if (target.length !== 1 || typeof target[0] !== "string") continue
          try {
            const matches = document.querySelectorAll(target[0])
            const el = matches[0]
            if (matches.length !== 1 || !el || el.matches("body,html")) continue
            const { x, y, width, height } = el.getBoundingClientRect()
            boxes.push({ x, y, width, height })
          } catch {
            /* An unresolved node still counts toward the rule. */
          }
        }
      }
      return {
        boxes,
        rules: result.violations.map(
          (v: { id: string; nodes: unknown[] }) => v.id + " (" + v.nodes.length + ")",
        ) as string[],
        passes: result.passes.length as number,
        incomplete: result.incomplete.length as number,
      }
    })
    return {
      boxes: snapshot.boxes,
      status: snapshot.rules.length ? "review" : snapshot.passes ? "pass" : "inconclusive",
      expected: "No automated accessibility violations in this rendered state.",
      actual: [
        snapshot.rules.length ? "Violations: " + snapshot.rules.join(", ") : "No violations reported.",
        `${snapshot.passes} rules passed · ${snapshot.incomplete} incomplete.`,
      ].join(" "),
      advice:
        "Incomplete rules need manual inspection. This scan does not establish accessibility conformance.",
    }
  }
  if (id === "keyboard") {
    const trail = []
    for (const key of ["Tab", "Tab", "Shift+Tab"]) {
      await page.keyboard.press(key)
      await settle(page)
      trail.push(
        await page.evaluate(() => {
          const e = document.activeElement
          if (!e || e === document.body) return { name: "no page focus", visible: false }
          const box = e.getBoundingClientRect(),
            x = box.x + box.width / 2,
            y = box.y + box.height / 2
          return {
            name: e.localName,
            visible: box.width > 0 && box.height > 0 && e.contains(document.elementFromPoint(x, y)),
          }
        }),
      )
    }
    return {
      // A Tab can legitimately leave the document, especially when it has a single control.
      status: trail.every((t) => t.name === "no page focus")
        ? "inconclusive"
        : trail.some((t) => t.name !== "no page focus" && !t.visible)
          ? "review"
          : "pass",
      expected: "Tab twice, then Shift+Tab. Focused controls should be visible.",
      actual: trail
        .map((t) => t.name + (t.visible || t.name === "no page focus" ? "" : " (verify visibility)"))
        .join(" → "),
      advice:
        "This short sample covers focus visibility. Dialog exit and complete keyboard journeys require specific checks.",
    }
  }
  throw new InputError("Unsupported probe.")
}

export async function runSteps(kit: Kit, steps: Step[]) {
  const { page, fixture, record, step } = kit
  for (const s of steps) {
    if (s.op === "audit") {
      await kit.audit(s.probe, s.id, s.title)
      continue
    }
    const el = page.locator(s.selector)
    if (s.op === "click") {
      step("Activate a configured control")
      await el.click()
    }
    if (s.op === "wait") {
      step("Wait for a checkpoint")
      await el.waitFor({ state: "visible" })
    }
    if (s.op === "fill") {
      step("Enter a fixture value")
      await el.fill(fixture[s.from]!)
    }
    if (s.op === "press") {
      step(`Press ${s.key}`)
      await el.press(s.key)
    }
    if (s.op === "expect") {
      step(s.title)
      await el.waitFor({ state: "visible" })
      await kit.settle()
      const value = s.from ? fixture[s.from] : s.text
      const matched =
        s.state === "disabled"
          ? await el.isDisabled()
          : s.state === "enabled"
            ? await el.isEnabled()
            : s.state === "focused"
              ? await el.evaluate((e) => document.activeElement === e)
              : s.state === "checked"
                ? await el.isChecked()
                : s.state === "contains"
                  ? containsPhrase(await el.innerText(), value!)
                  : s.state === "value"
                    ? (await el.inputValue()) === value
                    : await el.isVisible()
      record({
        id: s.id,
        title: s.title,
        status: matched ? "pass" : "fail",
        expected:
          s.state === "contains"
            ? "Contains the expected text."
            : s.state === "value"
              ? "Matches the expected value."
              : `Control is ${s.state}.`,
        actual: matched ? "Condition met." : "Condition not met.",
        ...(await captureFor(kit, el)),
      })
    }
  }
}

export async function runBuiltin(kit: Kit, id: string, title: string, plan: Plan) {
  const { page, fixture, step, record } = kit
  if (id === "validation") {
    const field = page.getByRole("textbox", { name: "Title" }),
      save = page.getByRole("button", { name: "Save", exact: true })
    step("Enter a valid title")
    await field.fill(fixture.title || "Draft")
    const canSave = await save.isEnabled()
    record({
      id: "valid",
      title: "A valid entry can be saved",
      status: canSave ? "pass" : "fail",
      expected: "Save is enabled for a valid title.",
      actual: canSave ? "Save was enabled." : "Save was disabled.",
    })
    step("Clear the title and leave the field")
    await field.clear()
    await field.press("Tab")
    await page.locator("#status.error").waitFor()
    if ((await field.inputValue()) !== "") throw new InputError("The empty state could not be reached.")
    const disabled = await save.isDisabled()
    record({
      id: "empty",
      title: "Empty title prevents saving",
      status: disabled ? "pass" : "fail",
      expected: "Save is disabled when the editor displays a required-field error.",
      actual: disabled
        ? "The empty title disabled Save."
        : "The required-field error appeared, but Save stayed enabled.",
      advice: disabled ? undefined : "Use the same validity rule for the error and the Save action.",
      ...(await captureFor(kit, save)),
    })
  } else if (id === "dialog") {
    const trigger = page.getByRole("button", { name: "Preferences" })
    step("Open Preferences with Enter")
    await trigger.focus()
    await page.keyboard.press("Enter")
    await page.locator("dialog[open]").waitFor()
    const named = (await page.getByRole("combobox", { name: "Paper size" }).count()) === 1
    record({
      id: "name",
      title: "Paper size has an accessible name",
      status: named ? "pass" : "fail",
      expected: "The open dialog exposes a combobox named Paper size.",
      actual: named
        ? "The combobox has the expected name."
        : "The selector has visible text but no matching accessible name.",
      ...(await captureFor(kit, page.getByRole("combobox"))),
    })
    step("Check dismissal and focus return")
    for (const k of ["Tab", "Shift+Tab", "Escape"]) await page.keyboard.press(k)
    await kit.settle()
    const open = (await page.locator("dialog[open]").count()) > 0
    const focus = await trigger.evaluate((e) => e === document.activeElement)
    record({
      id: "escape",
      title: "Escape closes Preferences and restores focus",
      status: !open && focus ? "pass" : "fail",
      expected: "The dialog closes and focus returns to Preferences.",
      actual: open
        ? "The dialog remained open. The Done button is a separate exit."
        : focus
          ? "Focus returned to Preferences."
          : "The dialog closed but focus moved elsewhere.",
      ...(await captureFor(kit, open ? page.locator("dialog[open]") : trigger)),
    })
  } else if (id === "assertions") {
    for (const [i, a] of (plan.request.assertions ?? []).entries()) {
      step(a.title)
      const candidates =
        "role" in a ? page.getByRole(a.role, { name: a.name, exact: true }) : page.locator(a.selector)
      const el = candidates.filter({ visible: true }).first()
      const expectedText = "text" in a ? a.text : undefined
      const end = Date.now() + 2500
      let visible = false
      let pass = false
      do {
        visible = await el.isVisible()
        pass = visible && (!expectedText || containsPhrase(await el.innerText({ timeout: 1000 }), expectedText))
        if (pass || Date.now() >= end) break
        await delay(100)
      } while (true)
      const status: Outcome = pass ? "pass" : "fail"
      record({
        id: "assert-" + (i + 1),
        title: a.title,
        status,
        expected:
          "role" in a
            ? `Visible ${a.role} with accessible name “${a.name}”.`
            : expectedText
              ? "Visible element with the specified text."
              : "Visible element.",
        actual: pass ? "Condition met." : visible ? "The requested text was missing." : "No visible match.",
        ...(await captureFor(kit, visible ? el : undefined)),
      })
    }
  } else await kit.audit(id, id, title)
}
