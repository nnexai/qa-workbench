// Runs inside the inspected page. It returns selectors built from markup names,
// boxes and fixed codes. Page text, labels and values never leave the browser.
export type Kind = "test" | "id" | "name" | "class"
export type Problem = "page" | "hidden" | "transient" | "private" | "mount"
export type Facts = {
  what: string
  problem?: Problem
  /** Already in the HTML of a page that renders most of its content later. */
  early: boolean
  /** Shared page furniture often stays visible when the main content fails. */
  frame: boolean
  below: boolean
  box: { x: number; y: number; width: number; height: number }
}
export type Candidate = Facts & { selector: string; kind: Kind; element: number }
export type Look = {
  html: boolean
  blank: boolean
  password: boolean
  invalid?: true
  matches?: number
  facts?: Facts
  candidates: Candidate[]
}

export function look({ masks, served, selector }: { masks: string[]; served?: string; selector?: string }): Look {
  const transient =
    /(?:^|[-_])(?:load(?:ing|er)?|spinner|skeleton|splash|placeholder|progress|pending|error|errors|fail(?:ed|ure)?|offline|maintenance|cookies?|consent|gdpr|banner|promo|toast|snackbar|notification|alert|modal|dialog|popup|popover|overlay|tooltip|captcha|challenge)(?:$|[-_])/
  const dashed = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase()
  const names = (e: Element) =>
    ["data-testid", "data-test-id", "data-test", "data-qa", "data-cy", "id", "class"].flatMap((a) =>
      (e.getAttribute(a) ?? "").split(/\s+/).filter(Boolean),
    )
  const visible = (e: Element) => {
    const r = e.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  }
  const words = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
  const media = "img,svg,canvas,video,input:not([type=hidden]),button,select,textarea"
  const units = [...document.body.querySelectorAll("*")].filter(
    (e) =>
      !e.closest("script,style,noscript,template") &&
      (e.matches(media) || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) &&
      visible(e),
  )
  let original: Document | undefined
  try {
    if (served) original = new DOMParser().parseFromString(served, "text/html")
    original?.querySelectorAll("script,style,noscript,template").forEach((e) => e.remove())
  } catch {
    // Trusted Types can refuse this. The later live test still decides.
  }
  const shell =
    !!original && words(original.body.textContent).length < words(document.body.innerText).length / 2
  const labels: [string, string][] = [
    ["main,[role=main]", "Main content"], ["form,[role=search]", "Form"], ["nav,[role=navigation]", "Navigation"],
    ["h1,h2,h3,h4,h5,h6,[role=heading]", "Heading"], ["table,[role=grid],[role=table]", "Table"],
    ["ul,ol,dl,[role=list]", "List"], ["button,[role=button]", "Button"], ["a[href]", "Link"],
    ["input,select,textarea", "Field"], ["section,[role=region]", "Section"], ["article", "Article"],
    ["header", "Header"], ["footer", "Footer"], ["img,canvas,video,svg", "Image or media"],
  ]

  function facts(e: Element, css: string): Facts {
    const inside = units.filter((u) => e.contains(u)).length
    const before = original?.querySelector(css)
    const r = e.getBoundingClientRect()
    const mask = masks.join(",")
    let problem: Problem | undefined
    if (e.matches("html,head,body") || (e.childElementCount > 0 && inside >= units.length * 0.95)) problem = "page"
    else if (!visible(e)) problem = "hidden"
    else if (mask && e.closest(mask)) problem = "private"
    else if (before && !before.childElementCount && !before.textContent!.trim() && e.childElementCount)
      problem = "mount"
    else {
      const states =
        "[role=alert],[role=status],[role=progressbar],[role=dialog],[role=alertdialog],[aria-modal=true],[aria-busy=true],dialog,progress"
      const busy = "[role=progressbar],[aria-busy=true]"
      let n: Element | null = e
      if (e.closest(states) || [...e.querySelectorAll(busy)].some(visible)) problem = "transient"
      for (; !problem && n && n !== document.body; n = n.parentElement)
        if (names(n).some((s) => transient.test(dashed(s)))) problem = "transient"
    }
    return {
      what: labels.find(([css]) => e.matches(css))?.[1] ?? "Page area",
      problem,
      early: shell && !!before,
      frame: !!e.closest("header,footer,nav,aside,[role=banner],[role=contentinfo],[role=navigation]"),
      below: r.top >= innerHeight,
      box: { x: r.left / innerWidth, y: r.top / innerHeight, width: r.width / innerWidth, height: r.height / innerHeight },
    }
  }

  // Keep readable names a developer chose. Skip generated values, record IDs
  // and anything that could carry a token or repeat the content on the page.
  function readable(value: string, e: Element) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{2,47}$/.test(value)) return false
    if (/\d{3}|\d[a-z]|^(?:css|sc|jsx|emotion|radix|headlessui|mui|chakra|ember|react|svelte)-/i.test(value)) return false
    if (/token|secret|session|nonce|csrf|password|credential/i.test(value)) return false
    const parts = dashed(value).split(/[-_\d]+/).filter(Boolean)
    if (parts.some((p) => p.length > 18 || (p.length > 3 && !/[aeiouy]/.test(p)))) return false
    if (parts.length > 2 && parts.join("").length / parts.length < 2.5) return false
    if (/^(?:root|app|page|wrapper|container|content|layout|main|body|site|__next|__nuxt|___gatsby)$/i.test(value))
      return false
    return words(value).length < 3 || words(e.textContent) !== words(parts.join(" "))
  }
  const utility =
    /^(?:-?m[trblxy]?|p[trblxy]?|w|h|min|max|flex|grid|gap|space|text|font|leading|tracking|bg|border|rounded|shadow|items|justify|self|place|content|col|row|order|inset|top|left|right|bottom|z|overflow|object|opacity|transition|duration|ease|animate|cursor|sr|not|is|has|js|d|align|btn|float|position)[-_]/
  const styled = (value: string) => /[a-z][-_][a-z]/i.test(value) && !utility.test(value)

  const result: Look = {
    html: /html/.test(document.contentType),
    blank: !units.length,
    password: [...document.querySelectorAll("input[type=password]")].some(visible),
    candidates: [],
  }
  if (selector !== undefined) {
    try {
      const found = document.querySelectorAll(selector)
      result.matches = found.length
      if (found[0]) result.facts = facts(found[0], selector)
    } catch {
      result.invalid = true
    }
    return result
  }
  if (!result.html) return result
  const all = [...document.body.querySelectorAll<HTMLElement>("*")].slice(0, 20000)
  for (const [element, e] of all.entries()) {
    if (!(e instanceof HTMLElement) || !visible(e)) continue
    const options: [string, Kind][] = []
    for (const a of ["data-testid", "data-test-id", "data-test", "data-qa", "data-cy"]) {
      const value = e.getAttribute(a)
      if (value && readable(value, e)) options.push([`[${a}="${value}"]`, "test"])
    }
    if (e.id && readable(e.id, e)) options.push(["#" + e.id, "id"])
    const field = e.matches("form,input:not([type=hidden]),select,textarea") && e.getAttribute("name")
    if (field && readable(field, e)) options.push([`${e.localName}[name="${field}"]`, "name"])
    for (const c of e.classList) if (styled(c) && readable(c, e)) options.push(["." + c, "class"])
    for (const [css, kind] of options) {
      if (document.querySelectorAll(css).length !== 1) continue
      const found = facts(e, css)
      if (!found.problem) result.candidates.push({ ...found, selector: css, kind, element })
      if (result.candidates.length >= 400) return result
    }
  }
  return result
}
