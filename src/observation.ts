import type { Locator, Page } from "playwright-core"
import type { Target } from "./actions.ts"
import type { Resolved } from "./plan.ts"
import { entry } from "./browser.ts"
import { InputError } from "./model.ts"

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
  "button,a[href],input:not([type=hidden]),select,textarea,summary,dialog,[role]:not([role=presentation]),[contenteditable=true],[tabindex],[draggable=true],[onclick],h1,h2,h3,time,li:has(time,button),tr:has(td),[class*=picker i],[class*=wheel i],[class*=drum i],[class*=slider i]"
type Signature = { path: string; tag: string; type?: string; name: string; role?: string }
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
    this.assertScope = () => assertScope(page, res, allowCommit, approved)
    this.page = page
    this.res = res
    this.clean = clean
  }
  private async readPage(offset = 0) {
    this.assertScope()
    const masks = this.res.profile.masks
    const raw = await this.page.locator(controls).evaluateAll(
      (nodes, { masks, offset }) => {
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
        const content = (e: Element, limit = 4000) => {
          const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
          const parts: string[] = []
          let n = 0
          while (n < limit && walk.nextNode()) {
            const p = walk.currentNode.parentElement
            if (!p || p.closest("script,style,noscript,textarea,option,[contenteditable=true]") || masked(p))
              continue
            const t = walk.currentNode.textContent?.trim()
            if (!t || hidden(p)) continue
            parts.push(t)
            n += t.length
          }
          return parts.join(" ").replace(/\s+/g, " ").slice(0, limit)
        }
        const selector = (e: Element) => {
          const parts: string[] = []
          let node: Element | null = e
          while (node) {
            if (
              node.id &&
              /^[a-z][\w-]{0,80}$/i.test(node.id) &&
              document.querySelectorAll("#" + node.id).length === 1
            ) {
              parts.unshift("#" + node.id)
              break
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
        // Give useful static text (summaries, prices, hints) real references too.
        const blocks = Array.from(document.querySelectorAll("p,li,div,td,dt,dd,small,output"))
          .filter(
            (e) =>
              !e.matches("[role],button,[tabindex]") &&
              Array.from(e.childNodes).some((t) => t.nodeType === 3 && !!t.textContent?.trim()) &&
              !masked(e) &&
              !hidden(e),
          )
          .slice(0, 40)
        const visible = [...new Set([...nodes.filter((e) => !hidden(e)), ...blocks])]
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
          const name = tidy(
            linked ||
              el.getAttribute("aria-label") ||
              labelled ||
              el.getAttribute("placeholder") ||
              el.getAttribute("title") ||
              (masked(el)
                ? ""
                : el.matches("input[type=button],input[type=submit]")
                  ? el.value
                  : content(el, 140)),
          )
          const sensitive = masked(el) || el.matches("input[type=password],input[type=email],input[type=tel]")
          const selected = el instanceof HTMLSelectElement && !sensitive
          return {
            path: selector(el),
            tag: el.localName,
            name,
            role: el.getAttribute("role") ?? undefined,
            type: el.localName === "input" ? el.type : undefined,
            focus: el === document.activeElement || undefined,
            disabled: el.matches(":disabled,[aria-disabled=true]") || undefined,
            checked: el.matches("input[type=checkbox],input[type=radio]")
              ? el.checked
              : (el.getAttribute("aria-checked") ?? undefined),
            expanded: el.getAttribute("aria-expanded") ?? undefined,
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
          text: content(document.body, 5000),
          headings: Array.from(document.querySelectorAll("h1,h2,h3,[role=heading]"))
            .filter((n) => !masked(n) && !hidden(n))
            .slice(0, 15)
            .map((n) => content(n, 100)),
          total: visible.length,
          results,
        }
      },
      { masks, offset },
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
  describe(t: Target) {
    const ref = t.ref && this.refs.get(t.ref)
    return this.clean(
      (ref ? ref.name || ref.tag : t.label || t.name || t.role || t.selector || "the page").slice(0, 135),
    )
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
          ? p.getByLabel(label, { exact: true }).or(p.getByRole("combobox", { name: label, exact: true }))
          : p.getByText(name!, { exact: true })
    if (visible) loc = loc.filter({ visible: true })
    return nth === undefined ? loc : loc.nth(nth)
  }
  // Only for comparisons inside the browser host. Never expose the raw text to tools or scripts.
  async comparisonText(el?: Locator): Promise<{ text: string; truncated: boolean }> {
    if (!el) {
      const { text } = await this.readPage()
      return { text, truncated: text.length >= 5000 }
    }
    const text = await el.evaluate((e, masks) => {
      if (masks.length && e.closest(masks.join(","))) return null
      if (e.matches("html,body")) return false
      if (masks.length && e.querySelector(masks.join(","))) return null
      if (e.matches("input,textarea,[contenteditable=true]")) return null
      return (e as HTMLElement).innerText?.trim().slice(0, 5001) ?? ""
    }, this.res.profile.masks)
    if (text === false) return this.comparisonText()
    if (text === null) throw new InputError("Text is masked. Use a fixture comparison or a state check.")
    return { text, truncated: text.length > 5000 }
  }
}
