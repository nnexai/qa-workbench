import type { Locator, Page } from "playwright-core"
import type { Target } from "./actions.ts"
import type { Box } from "./regions.ts"
import type { Resolved } from "./plan.ts"
import { entry } from "./browser.ts"
import { displayedPrice } from "./prices.ts"
import { InputError } from "./model.ts"
import { labelLimits, normalizedLabels } from "./list-comparison.ts"

export function assertScope(page: Page, res: Resolved, allowCommit = false, approved?: ReadonlySet<string>) {
  const destination = page.url().split("#")[0]!
  if (res.fixtureApp) {
    if (destination === entry(res)) return
  } else {
    const url = new URL(destination)
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
      if (url.origin === new URL(res.profile.url).origin) return
      if (
        allowCommit &&
        url.protocol === "https:" &&
        (res.profile.commitOrigins?.includes(url.origin) || approved?.has(url.origin))
      )
        return
    }
  }
  throw new InputError("The page left the allowed origin. No page data was shared.")
}

const controls =
  "button,a[href],input:not([type=hidden]),select,textarea,summary,dialog,[role]:not([role=presentation]),[contenteditable=true],[tabindex],[draggable=true],[onclick],h1,h2,h3,time,article,li:has(time,button),ul[aria-label]>li,ol[aria-label]>li,tr:has(td),[class*=picker i],[class*=wheel i],[class*=drum i],[class*=slider i]"
type Signature = { path: string; tag: string; type?: string; name: string; role?: string }
export type TextRange = { start: number; end: number; box?: Box }
export type TextPart = TextRange & { context: string }
type ComparisonText = { text: string; truncated: boolean; contexts?: TextPart[]; ranges?: TextRange[] }
export class Observation {
  private last = 0
  private refs = new Map<number, Signature>()
  private indices = new Map<string, number>()
  private page: Page
  private res: Resolved
  private clean: (s: string) => string
  readonly assertScope: () => void
  constructor(
    page: Page,
    res: Resolved,
    clean: (s: string) => string,
    allowCommit = false,
    approved?: ReadonlySet<string>,
  ) {
    this.assertScope = () => assertScope(this.page, res, allowCommit, approved)
    this.page = page
    this.res = res
    this.clean = clean
  }
  replacePage(page: Page) {
    this.page = page
    // Keep numbering upwards. An old ref must never act on the new page.
    this.refs.clear()
    this.indices.clear()
    this.assertScope()
  }
  private async readPage(offset = 0, withContext = false, withBoxes = false) {
    this.assertScope()
    const masks = this.res.profile.masks
    const raw = await this.page.locator(controls).evaluateAll(
      (nodes, { masks, offset, pricePattern, withContext, withBoxes }) => {
        const tidy = (s: string | null | undefined) => s?.replace(/\s+/g, " ").trim().slice(0, 140) ?? ""
        const mask = masks.length ? masks.join(",") : null
        const hidden = (e: Element) => {
          const b = e.getBoundingClientRect(),
            style = getComputedStyle(e)
          return (
            b.width <= 0 ||
            b.height <= 0 ||
            style.visibility !== "visible" ||
            style.display === "none" ||
            Number(style.opacity) === 0 ||
            !!e.closest("[hidden],[inert]") ||
            !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          )
        }
        const masked = (e: Element) => !!mask && !!e.closest(mask)
        // Keep semantic positions from this same read. Comparing fixture
        // text later must not send its unmasked value back into the page.
        const contexts: TextPart[] = []
        const roots = [
          ["li,[role=listitem]", "list item"],
          ["td,th,[role=cell],[role=gridcell]", "table cell"],
          ["tr,[role=row]", "table row"],
          ["article,[role=article]", "article"],
          ["[role=status],[role=alert]", "status or alert"],
          ["button,[role=button]", "button"],
          ["h1,h2,h3,h4,h5,h6,[role=heading]", "heading"],
          ["dialog,[role=dialog]", "dialog"],
        ] as const
        const content = (e: Element, limit = 4000, track = false) => {
          const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
          const parts: string[] = []
          let n = 0,
            position = 0
          while (n < limit && walk.nextNode()) {
            const p = walk.currentNode.parentElement
            if (!p || p.closest("script,style,noscript,textarea,option,[contenteditable=true]") || masked(p))
              continue
            const t = walk.currentNode.textContent?.trim()
            if (!t || hidden(p)) continue
            if (track && contexts.length < 200) {
              const end = position + t.replace(/\s+/g, " ").length
              const root = roots.find(([selector]) => p.closest(selector))
              if (root && end <= limit) {
                const part: TextPart = { start: position, end, context: root[1] }
                if (withBoxes) {
                  const { x, y, width, height } = p.closest(root[0])!.getBoundingClientRect()
                  part.box = { x, y, width, height }
                }
                contexts.push(part)
              }
              position = end + 1
            }
            parts.push(t)
            n += t.length
          }
          return parts.join(" ").replace(/\s+/g, " ").slice(0, limit)
        }
        const selector = (e: Element) => {
          const parts: string[] = []
          let node: Element | null = e
          while (node) {
            if (/^[a-z][\w-]{0,80}$/i.test(node.id)) {
              // An id containing a per-session UUID will not survive replay.
              // Use its stable prefix only when that identifies a single node.
              const volatile = node.id.search(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{16,}/i)
              const key =
                volatile < 0
                  ? "#" + node.id
                  : volatile >= 4
                    ? CSS.escape(node.localName) + '[id^="' + node.id.slice(0, volatile) + '"]'
                    : ""
              if (key && document.querySelectorAll(key).length === 1) {
                parts.unshift(key)
                break
              }
            }
            let i = 1
            for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling)
              if (prev.localName === node.localName) i++
            // Skip the positional suffix on a unique sibling. Deep component
            // trees can otherwise exceed the saved-action selector limit.
            let indexed = i > 1
            for (let next = node.nextElementSibling; !indexed && next; next = next.nextElementSibling)
              indexed = next.localName === node.localName
            parts.unshift(CSS.escape(node.localName) + (indexed ? ":nth-of-type(" + i + ")" : ""))
            node = node.parentElement
          }
          return parts.join(">")
        }
        // Include leaf prices alongside the product headings in DOM order,
        // even if the amount and its currency live in separate spans.
        const pattern = new RegExp(pricePattern, "u")
        const hasPrice = (e: Element) => {
          const text = e.textContent?.trim()
          return !!text && text.length <= 64 && pattern.test(tidy(text))
        }
        const priceFields = new Set<Element>()
        for (const e of document.querySelectorAll(
          "span,div,strong,b,td,p,dd,small,output,[itemprop=price]",
        )) {
          if (
            !hasPrice(e) ||
            Array.from(e.children).some(hasPrice) ||
            masked(e) ||
            (mask && e.querySelector(mask)) ||
            hidden(e)
          )
            continue
          priceFields.add(e)
          if (priceFields.size >= 40) break
        }
        // Give useful static text (summaries, hints) real references too.
        const blocks = Array.from(document.querySelectorAll("p,li,div,td,dt,dd,small,output"))
          .filter(
            (e) =>
              !e.matches("[role],button,[tabindex]") &&
              Array.from(e.childNodes).some((t) => t.nodeType === 3 && !!t.textContent?.trim()) &&
              !masked(e) &&
              !hidden(e),
          )
          .slice(0, 40)
        const interactive = [...new Set([...nodes.filter((e) => !hidden(e)), ...priceFields])]
        if (priceFields.size)
          interactive.sort((a, b) =>
            a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
          )
        const visible = [...new Set([...interactive, ...blocks])]
        const marker = (el: Element, attribute: string) => {
          const value = el.getAttribute(attribute)?.trim().toLowerCase()
          return value && /^(?:true|false|mixed|page|step|location|date|time)$/.test(value)
            ? value
            : undefined
        }
        const results = visible.slice(offset, offset + 70).map((e) => {
          const el = e as HTMLInputElement
          const rect = el.getBoundingClientRect()
          const linked = el
            .getAttribute("aria-labelledby")
            ?.split(" ")
            .map((id) => document.getElementById(id))
            .filter((s) => !!s && !masked(s))
            .map((s) => content(s!, 140))
            .join(" ")
          const labelled =
            el.labels &&
            Array.from(el.labels)
              .filter((l) => !masked(l))
              .map((l) => content(l, 140))
              .join(" ")
          const name = masked(el)
            ? ""
            : tidy(
                linked ||
                  el.getAttribute("aria-label") ||
                  labelled ||
                  el.getAttribute("placeholder") ||
                  el.getAttribute("title") ||
                  (el.matches("input[type=button],input[type=submit]") ? el.value : content(el, 140)),
              )
          const sensitive = masked(el) || el.matches("input[type=password],input[type=email],input[type=tel]")
          const selected = el instanceof HTMLSelectElement && !sensitive
          return {
            path: selector(el),
            tag: el.localName,
            price: priceFields.has(e) || undefined,
            name,
            role: el.getAttribute("role") ?? undefined,
            type: el.localName === "input" ? el.type : undefined,
            focus: el === document.activeElement || undefined,
            disabled: el.matches(":disabled,[aria-disabled=true]") || undefined,
            readOnly: el.matches("input[readonly],textarea[readonly],[aria-readonly=true]") || undefined,
            checked: el.matches("input[type=checkbox],input[type=radio]")
              ? el.checked
              : (el.getAttribute("aria-checked") ?? undefined),
            expanded: el.getAttribute("aria-expanded") ?? undefined,
            pressed: marker(el, "aria-pressed"),
            ariaSelected: marker(el, "aria-selected"),
            current: marker(el, "aria-current"),
            invalid: el.getAttribute("aria-invalid") ?? undefined,
            empty: !sensitive && el.matches("input,textarea") ? el.value.length === 0 : undefined,
            options: selected
              ? Array.from(el.options)
                  .slice(0, 25)
                  .map((o) => tidy(o.text))
              : undefined,
            selected: selected ? tidy(el.selectedOptions[0]?.text) : undefined,
            inView: rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0,
            box: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
            scrollable: el.scrollHeight > el.clientHeight + 1 || undefined,
            activeItem: sensitive
              ? undefined
              : tidy(el.getAttribute("aria-valuetext") || el.getAttribute("aria-valuenow")) || undefined,
          }
        })
        return {
          text: content(document.body, 5000, withContext),
          contexts,
          headings: Array.from(document.querySelectorAll("h1,h2,h3,[role=heading]"))
            .filter((n) => !masked(n) && !hidden(n))
            .slice(0, 15)
            .map((n) => content(n, 100)),
          total: visible.length,
          results,
        }
      },
      { masks, offset, pricePattern: displayedPrice.source, withContext, withBoxes },
    )
    this.assertScope()
    return raw
  }
  async snapshot(offset = 0) {
    const raw = await this.readPage(offset)
    const clean = this.clean
    const elements = raw.results.map(({ path, ...el }) => {
      const dynamic =
        el.role &&
        ["status", "alert", "progressbar", "log", "timer", "slider", "spinbutton"].includes(el.role)
      const signature = {
        path,
        tag: el.tag,
        type: el.type,
        role: el.role,
        name: dynamic ? el.role! : el.name,
      }
      const token = JSON.stringify(signature)
      let ref = this.indices.get(token)
      if (!ref) {
        ref = ++this.last
        this.indices.set(token, ref)
        this.refs.set(ref, signature)
      }
      return {
        ...el,
        name: clean(el.name),
        ref,
        options: el.options?.map(clean),
        selected: el.selected && clean(el.selected),
        activeItem: el.activeItem && clean(el.activeItem),
      }
    })
    return {
      text: clean(raw.text),
      headings: raw.headings.map(clean),
      controls: elements,
      total: raw.total,
      offset,
      more: offset + elements.length < raw.total,
    }
  }
  expand(t: Target): Target {
    if (t.ref === undefined) return t
    if (t.selector || t.role || t.label || t.name || t.nth !== undefined)
      throw new InputError("Use the ref alone or a single locator.")
    const selector = this.refs.get(t.ref)?.path
    if (!selector) throw new InputError("Unknown ref. Inspect the current page first.")
    const { ref, ...rest } = t
    return { ...rest, selector }
  }
  // A transient overlay can move to a new position between visits. Use an
  // accessible name only if it resolves uniquely to the inspected element.
  async namedControl(ref: number): Promise<Target | undefined> {
    const sig = this.refs.get(ref)
    if (!sig?.name || sig.name !== this.clean(sig.name)) return
    const kind = sig.role ?? (sig.tag === "a" ? "link" : /^h[1-6]$/.test(sig.tag) ? "heading" : sig.tag)
    const role = (
      ["button", "link", "radio", "checkbox", "tab", "option", "switch", "menuitem", "heading"] as const
    ).find((v) => v === kind)
    if (!role) return
    const candidate = { role, name: sig.name }
    const named = this.locate(candidate)
    if ((await named.count()) === 1 && (await named.and(this.locate({ ref })).count()) === 1) return candidate
  }
  // Bind assertions about a heading to its position in the interface,
  // independent of its text and any id generated when a dialog opens. A
  // measurement must still fail if the heading's contents change on replay.
  async headingTarget(ref: number): Promise<Target | undefined> {
    const sig = this.refs.get(ref)
    if (!sig) return
    const heading = sig.role === "heading" ? "[role=heading]" : /^h[1-6]$/.test(sig.tag) ? sig.tag : undefined
    if (!heading) return
    const inspected = this.locate({ ref })
    if ((await inspected.count()) !== 1) return
    const region = await inspected.evaluate((el) => {
      const area = el.closest(
        "dialog,[role=dialog],main,[role=main],form,article,[role=article],nav,[role=navigation]",
      )
      if (!area) return ""
      if (area.matches("dialog,[role=dialog]")) return ":is(dialog,[role=dialog]) "
      if (area.matches("main,[role=main]")) return ":is(main,[role=main]) "
      if (area.matches("article,[role=article]")) return ":is(article,[role=article]) "
      if (area.matches("nav,[role=navigation]")) return ":is(nav,[role=navigation]) "
      return "form "
    })
    if (!region) return
    const candidate = { selector: region + heading }
    const matched = this.locate(candidate)
    if ((await matched.count()) === 1 && (await inspected.and(matched).count()) === 1) return candidate
  }
  describe(t: Target) {
    const ref = t.ref && this.refs.get(t.ref)
    return this.clean(
      ref ? ref.name || ref.tag : t.label || t.name || t.role || t.selector || "the page",
    ).slice(0, 135)
  }
  locate(t: Target, visible = true): Locator {
    const p = this.page
    const { selector, role, name, label, nth } = this.expand(t)
    if ([selector, role || name, label].filter(Boolean).length !== 1)
      throw new InputError("Choose one target by ref, role and name, label, or CSS selector.")
    let loc = selector
      ? p.locator("css=" + selector)
      : role
        ? p.getByRole(role, { name, exact: true })
        : label
          ? p
              .getByLabel(label, { exact: true })
              .or(p.getByRole("combobox", { name: label, exact: true }))
              // Many search boxes only have a placeholder. It counts when it
              // is also the field's accessible name.
              .or(
                p
                  .getByRole("textbox", { name: label, exact: true })
                  .or(p.getByRole("searchbox", { name: label, exact: true }))
                  .and(p.getByPlaceholder(label, { exact: true })),
              )
          : p.getByText(name!, { exact: true })
    if (visible) loc = loc.filter({ visible: true })
    return nth === undefined ? loc : loc.nth(nth)
  }
  async priceField(el: Locator) {
    const field = await el.evaluate((e, masks) => {
      const mask = masks.join(",")
      const privateText = (n: Element) => !!mask && !!(n.closest(mask) || n.querySelector(mask))
      if (privateText(e) || e.matches("input,textarea,[contenteditable=true],html,body")) return null
      const display = (e as HTMLElement).innerText?.trim().slice(0, 128) ?? ""
      // Inspect a local product card or table row, never use a distant page title.
      for (
        let box = e.parentElement;
        box && !box.matches("html,body,main,[role=main]");
        box = box.parentElement
      ) {
        const labels = new Set<string>()
        for (const h of box.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading],th[scope=row]")) {
          if (privateText(h) || !h.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
            continue
          const text = (h as HTMLElement).innerText?.trim().replace(/\s+/g, " ").slice(0, 160)
          if (text) labels.add(text)
          if (labels.size > 1) break
        }
        if (labels.size) return { display, item: labels.size === 1 ? [...labels][0] : undefined }
        if (box.matches("article,li,tr,[role=row],[role=listitem]")) break
      }
      return { display, item: undefined }
    }, this.res.profile.masks)
    if (!field) throw new InputError("Select one unmasked price field.")
    return { ...field, item: field.item && this.clean(field.item) }
  }
  // An accessible name can come from another subtree, including a hidden
  // label. Never copy a masked label or editable value into a finding.
  async canQuoteName(el: Locator) {
    return el
      .evaluate((node, masks) => {
        const mask = [
          ...masks,
          'input:is([type=password],[type=file],[type=email],[type=tel],[autocomplete*="cc-" i],[autocomplete="one-time-code" i])',
          "textarea,[contenteditable]:not([contenteditable=false])",
        ].join(",")
        const privateNode = (e: Element) => !!(e.closest(mask) || e.querySelector(mask))
        if (privateNode(node)) return false
        const sources: Element[] = [...((node as HTMLInputElement).labels ?? [])]
        for (const id of node.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? []) {
          const label = (node.getRootNode() as Document | ShadowRoot).getElementById(id)
          if (!label) return false
          sources.push(label)
        }
        return !sources.some(privateNode)
      }, this.res.profile.masks)
      .catch(() => false)
  }
  // Context for a sighted user is distinct from an accessible name. A
  // nearby caption can identify a control without making it accessible.
  async visibleCaption(el: Locator) {
    const caption = await el
      .evaluate(
        (control, masks) => {
          if (
            !control.matches(
              "select,textarea,input,[role=combobox],[role=listbox],[role=textbox],[role=spinbutton]",
            ) ||
            control.matches(
              'input[type="password"],input[type="email"],input[type="tel"],input[autocomplete^="cc-"]',
            )
          )
            return
          const label = control.previousElementSibling
          if (
            !(label instanceof HTMLElement) ||
            !label.matches("div,span,p,strong,label,legend,dt") ||
            label.childElementCount ||
            label.isContentEditable ||
            label.closest("[hidden],[inert]") ||
            !label.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          )
            return
          if (masks.length && (label.closest(masks.join(",")) || control.closest(masks.join(",")))) return
          const a = label.getBoundingClientRect(),
            b = control.getBoundingClientRect()
          if (
            a.width <= 0 ||
            a.height <= 0 ||
            a.bottom <= 0 ||
            a.top >= innerHeight ||
            a.right <= 0 ||
            a.left >= innerWidth
          )
            return
          const above =
            b.top >= a.bottom - 1 && b.top - a.bottom <= 24 && b.left < a.right && b.right > a.left
          const beside =
            b.left >= a.right - 1 && b.left - a.right <= 24 && a.top < b.bottom && a.bottom > b.top
          if (!above && !beside) return
          const text = label.innerText.replace(/\s+/g, " ").trim()
          if (!text || text.length > 80 || /@|\d{5}/.test(text)) return
          return text
        },
        this.res.profile.masks,
        { timeout: 300 },
      )
      .catch(() => undefined)
    if (caption) return this.clean(caption)
  }
  // Read every field together so a render between two locator calls cannot
  // mix versions of the list. Never silently omit a masked or truncated label.
  async comparisonLabels(fields: Locator, first?: Locator) {
    const leading = await first?.elementHandle({ timeout: 1500 })
    const snapshot = await fields
      .evaluateAll(
        (elements, { masks, limits, leading }) => {
          if (leading) elements.unshift(leading)
          if (!elements.length || elements.length > limits.entries) return null
          const selected = new Set(elements)
          if (selected.size !== elements.length) return null
          const protectedFields = [
            "input",
            "textarea",
            "select",
            "[contenteditable]",
            "[hidden]",
            "[inert]",
            ...masks,
          ].join(",")
          const texts: string[] = []
          const boxes = []
          let size = 0
          for (const field of elements) {
            if (
              !(field instanceof HTMLElement) ||
              !field.isConnected ||
              field.matches("html,body") ||
              field.getRootNode() !== document ||
              field.closest(protectedFields) ||
              field.querySelector(protectedFields) ||
              !field.checkVisibility({ opacityProperty: true, visibilityProperty: true })
            )
              return null
            for (let parent = field.parentElement; parent; parent = parent.parentElement)
              if (selected.has(parent)) return null
            const value = field.innerText
            size += value.length
            if (value.length > limits.length || size > limits.total) return null
            texts.push(value)
            const { x, y, width, height } = field.getBoundingClientRect()
            boxes.push({ x, y, width, height })
          }
          return { labels: texts, boxes }
        },
        { masks: this.res.profile.masks, limits: labelLimits, leading },
      )
      .finally(() => leading?.dispose().catch(() => {}))
    if (!snapshot)
      throw new InputError(
        "Choose 1 to 500 separate, visible, unmasked text labels. No partial list was recorded.",
      )
    const { labels, boxes } = snapshot
    const normalized = normalizedLabels(labels)
    if (labels.some((s, i) => this.clean(s) !== s || this.clean(normalized[i]!) !== normalized[i]))
      throw new InputError("A label contains protected data. Use a public list.")
    return { labels: normalized, boxes }
  }
  // A page reading stops after a fixed length. Search the rest of a long page
  // for one phrase. Undefined means neither presence nor absence is certain.
  async findText(phrase: string, matches: (text: string) => boolean): Promise<ComparisonText | undefined> {
    const found = this.page
      .getByText(phrase)
      .and(this.page.locator(":not(input,textarea,option)"))
      .filter({ visible: true })
    const count = await found.count()
    if (count > 50) return
    for (let i = 0; i < count; i++) {
      const { text, truncated } = await this.comparisonText(found.nth(i))
      if (matches(text)) return { text, truncated: false }
      if (truncated) return
    }
    return { text: "", truncated: false }
  }
  // Only for comparisons inside the browser host. Never expose the raw text to tools or scripts.
  async comparisonText(el?: Locator, withBoxes = false): Promise<ComparisonText> {
    if (!el) {
      const { text, contexts } = await this.readPage(0, true, withBoxes)
      return { text, contexts, ranges: withBoxes ? contexts : undefined, truncated: text.length >= 5000 }
    }
    const result = await el.evaluate(
      (e, { masks, withBoxes }) => {
        if (masks.length && e.closest(masks.join(","))) return null
        if (e.matches("html,body")) return false
        if (masks.length && e.querySelector(masks.join(","))) return null
        if (e.matches("input,textarea,[contenteditable=true]")) return null
        const text = (e as HTMLElement).innerText?.trim().slice(0, 5001) ?? ""
        const ranges: TextRange[] = []
        // Never send the expected phrase into the page or collect additional
        // strings. Point into the measured text only for unambiguous blocks.
        if (withBoxes && text && text.length <= 5000) {
          const blocks = e.querySelectorAll<HTMLElement>(
            "li,[role=listitem],td,th,[role=cell],[role=gridcell],tr,[role=row],article,[role=article],p,[role=status],[role=alert]",
          )
          for (let i = 0; i < Math.min(blocks.length, 200); i++) {
            const block = blocks[i]!
            if (
              block.closest("[hidden],[inert],[contenteditable=true]") ||
              !block.checkVisibility({ opacityProperty: true, visibilityProperty: true })
            )
              continue
            const part = block.innerText?.trim()
            if (!part) continue
            const start = text.indexOf(part)
            if (start < 0 || text.lastIndexOf(part) !== start) continue
            const { x, y, width, height } = block.getBoundingClientRect()
            if (width > 0 && height > 0)
              ranges.push({ start, end: start + part.length, box: { x, y, width, height } })
          }
        }
        return { text, ranges, truncated: text.length > 5000 }
      },
      { masks: this.res.profile.masks, withBoxes },
    )
    if (result === false) return this.comparisonText(undefined, withBoxes)
    if (result === null) throw new InputError("Text is masked. Use a fixture comparison or a state check.")
    return result
  }
}
