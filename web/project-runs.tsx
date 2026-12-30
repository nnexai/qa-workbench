import type { ComponentChildren, RefObject } from "preact"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { search } from "../src/history-view.ts"
import type { Catalog, Verdict } from "../src/model.ts"
import type { Activity, activityLimit } from "../src/work/activity.ts"
import { api, displayDate, Icon, Mark, message, statuses, type IconName } from "./ui.tsx"
import { isDeployment } from "../src/verify/site-notes.ts"
import { link as reportLink, runReport } from "./verify-shared.tsx"
import { firstCheckRoute } from "./first-check.tsx"

type Item = Activity[number]
type Status = Item["status"]
const listed: typeof activityLimit = 300
const kinds = { project: "Project", collection: "Collection", environment: "Environment", android: "Android" }

function reportPath(item: Item) {
  if (!("targets" in item)) return "#projects/" + item.id
  return isDeployment(item.targets[0]) ? runReport(item.id) : reportLink(item.id)
}
const isSuite = (item: Item) => "targets" in item && item.targets.length > 1 && isDeployment(item.targets[0])

function scope(item: Item) {
  if ("targets" in item && isSuite(item)) return "Release suite · " + item.targets.map((t) => t.id).join(", ")
  if ("targets" in item)
    return item.targets
      .map((t) => kinds[t.kind] + " · " + (t.title === item.title ? t.id : t.title))
      .join(" / ")
  return [
    item.trial ? "Private trial" : "Project run",
    item.project !== item.title && item.project,
    item.commit,
  ]
    .filter(Boolean)
    .join(" · ")
}

const isActive = (status: Status) => status === "running" || status === "queued" || status === "stopping"
function state(status: Status) {
  if (status === "queued") return "Queued"
  if (status === "stopping") return "Stopping…"
  if (status === "interrupted") return "Interrupted"
  if (status === "finished") return "Finished"
  if (status === "running") return statuses.running
  return statuses[status] + " when recorded"
}
function tone(status: Status): Verdict {
  if (status === "queued" || status === "finished") return "cancelled"
  if (status === "stopping") return "running"
  return status === "interrupted" ? "inconclusive" : status
}

const repeats = { pass: "Passed", fail: "Failed", review: "Needs review" }
function detail(item: Item) {
  if (item.progress) return item.progress
if (item.newer) return repeats[item.newer.status] + " in a newer report"
  if (item.status === "interrupted") return "No final result"
  if ("targets" in item && item.targets.length > 1) {
    const open = item.targets.filter((t) => t.status && t.status !== "pass").map((t) => t.title)
    if (open.length)
      return open.slice(0, 2).join(", ") + (open.length > 2 ? " and " + (open.length - 2) + " more" : "") + " did not pass"
  }
  const { passed, total } = item.checks ?? { passed: 0, total: 0 }
  const unit = has(item, "android") && !isSuite(item) ? "step" : "check"
  return total ? passed + " of " + total + " " + unit + (total === 1 ? "" : "s") + " passed" : ""
}

function when(date: string) {
  const age = Date.now() - Date.parse(date)
  if (age < 0 || age >= 86_400_000)
    return displayDate(date) + (new Date(date).getFullYear() === new Date().getFullYear() ? "" : " " + new Date(date).getFullYear())
  if (age < 60_000) return "Just now"
  return age < 3_600_000 ? Math.floor(age / 60_000) + " min ago" : Math.floor(age / 3_600_000) + " h ago"
}

const categories: [id: string, label: string, test: (item: Item) => boolean][] = [
  ["web", "Websites and APIs", (item) => has(item, "environment")],
  ["android", "Android", (item) => has(item, "android")],
  ["suite", "Release suites", isSuite],
  ["project", "Projects", (item) => !("targets" in item) || has(item, "project")],
  ["collection", "Collections", (item) => has(item, "collection")],
]
const has = (item: Item, kind: keyof typeof kinds) => "targets" in item && item.targets.some((t) => t.kind === kind)

const filters: [id: string, label: string, test: (item: Item) => boolean, short?: string][] = [
  ["all", "All", () => true],
  ["attention", "Needs attention", (item) => item.attention, "Attention"],
  ["active", "Active", (item) => isActive(item.status)],
  ["pass", "Passed", (item) => item.status === "pass"],
]

// Opening a report and coming back returns to the same filter and list.
type View = { query: string; status: string; kind: string; count?: number }
const initial: View = { query: "", status: "all", kind: "" }
let remembered = initial
let loaded: Activity = []

// "New" means finished since this page was last on screen. Only the time of
// that look is kept, on this computer.
const lookKey = "qa-runs-seen"
function lastLook() {
  try {
    return localStorage.getItem(lookKey) ?? new Date().toISOString()
  } catch {
    return new Date().toISOString()
  }
}
let since = lastLook()
const opened = new Set<string>()
function rememberLook() {
  if (!document.hidden) {
    since = lastLook()
    return
  }
  try {
    localStorage.setItem(lookKey, new Date().toISOString())
  } catch {
    // Without storage, only results from this visit are marked.
  }
}

// Rows must not move under a pointer or a focused link, or push the page
// around while someone reads further down.
const inUse = (list: HTMLElement | null) =>
  !!list && (list.matches(":hover, :focus-within") || list.getBoundingClientRect().top < 0)

function useReports(data: Catalog, list: RefObject<HTMLElement>) {
  const [items, setItems] = useState(loaded)
  const [order, setOrder] = useState(() => loaded.map((item) => item.id))
  const [error, setError] = useState("")
  const [news, setNews] = useState("")
  useEffect(() => {
    document.addEventListener("visibilitychange", rememberLook)
    return () => document.removeEventListener("visibilitychange", rememberLook)
  }, [])
  useEffect(() => {
    const request = new AbortController()
    api<Activity>("work/activity", undefined, request.signal)
      .then((next) => {
        const before = new Map(loaded.map((item) => [item.id, item.status]))
        const ended = next.filter((item) => {
          const status = before.get(item.id)
          return status && isActive(status) && !isActive(item.status)
        })
        if (ended.length) setNews(ended.slice(0, 3).map((item) => item.title + ". " + state(item.status)).join(". "))
        loaded = next
        setItems(next)
        if (!inUse(list.current)) setOrder(next.map((item) => item.id))
        setError("")
      })
      .catch((e) => {
        if (!request.signal.aborted) setError(message(e))
      })
    return () => request.abort()
  }, [data])
  const byId = new Map(items.map((item) => [item.id, item]))
  const placed = new Set(order)
  return {
    items,
    rows: order.flatMap((id) => byId.get(id) ?? []),
    waiting: items.filter((item) => !placed.has(item.id)),
    release: () => setOrder(items.map((item) => item.id)),
    error,
    news,
  }
}

function Action({ href, icon, title, children }: { href: string; icon: IconName; title: string; children: ComponentChildren }) {
  return (
    <li>
      <Icon name={icon} size={18} />
      <a href={href}>{title}</a>
      <p>{children}</p>
    </li>
  )
}
function Actions({ history }: { history: boolean }) {
  return (
    <ul class="run-actions" aria-label="Start or compare checks">
      <Action href="#runs/deployment" icon="play" title="Test a deployment">Run saved checks on a site, API or app.</Action>
      <Action href={firstCheckRoute} icon="globe" title="Test a URL">Check a new page or JSON endpoint.</Action>
      <Action href="#runs/android" icon="phone" title="Test an Android app">Run a journey on a private emulator.</Action>
      {history && (
        <Action href="#runs/history" icon="line" title="Deployment history">See what changed between releases.</Action>
      )}
    </ul>
  )
}

function Row({ item }: { item: Item }) {
  // An interruption is dated when Workbench found it, which can be much later.
  const finished = item.status === "interrupted" ? undefined : item.ended
  const at = finished ?? item.started
  const note = detail(item)
  return (
    <li>
      <a
        class={"report-row " + tone(item.status) + (item.attention ? " attention" : "")}
        href={reportPath(item)}
        onClick={() => opened.add(item.id)}
      >
        <span class="report-state">
          {item.status === "queued" ? (
            <span class="mark cancelled"><Icon name="time" size={13} /></span>
          ) : (
            <Mark value={tone(item.status)} decorative />
          )}
          <span>{state(item.status)}</span>
        </span>
        <span class="report-name">
          <strong title={item.title}>{item.title}</strong>
          {item.ended && item.ended > since && !opened.has(item.id) && <span class="report-new">New</span>}
        </span>
        <span class="report-scope" title={scope(item)}>{scope(item)}</span>
        {note && <span class="report-note" title={note}>{note}</span>}
        <time dateTime={at} title={(finished ? "Finished " : "Started ") + displayDate(at)}>
          {finished ? when(at) : "Started " + when(at).replace("Just", "just")}
        </time>
        <Icon name="right" />
      </a>
    </li>
  )
}

const step = 20
// Read once. Turning a phone must not change how much of the list is shown.
const previewSize = () => (innerWidth > 540 ? 6 : innerHeight < 700 ? 2 : 4)

export function RecentReports({ data }: { data: Catalog }) {
  const list = useRef<HTMLUListElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const { items, rows, waiting, release, error, news } = useReports(data, list)
  const [view, setView] = useState(remembered)
  const [preview] = useState(previewSize)
  const focusFirst = useRef(false)
  const collapsed = useRef(false)
  useLayoutEffect(() => {
    if (focusFirst.current) list.current?.querySelector("a")?.focus()
    if (collapsed.current) more.current?.scrollIntoView({ block: "center" })
    focusFirst.current = collapsed.current = false
  })
  function change(next: Partial<View>) {
    remembered = { ...view, count: undefined, ...next }
    setView(remembered)
    release()
  }

  if (!items.length && !error) return <Actions history={false} />

  const words = search(view.query)
  // Match an ID only from its start. Any short number occurs inside some ID.
  const prefix = view.query.trim().toLowerCase()
  const kind = categories.find(([id]) => id === view.kind)?.[2]
  const matches = (item: Item) =>
    (!kind || kind(item)) &&
    ((prefix.length > 3 && item.id.startsWith(prefix)) ||
      words([
        item.title,
        scope(item),
        state(item.status),
        detail(item),
        ...categories.filter(([, , test]) => test(item)).map(([, label]) => label),
      ]))
  const status = filters.find(([id]) => id === view.status)![2]
  const filtering = !!(view.query.trim() || view.kind || view.status !== "all")
  const found = rows.filter((item) => matches(item) && status(item))
  const arrivals = waiting.filter((item) => matches(item) && status(item)).length
  const start = filtering ? step : preview
  const count = view.count ?? start
  const left = found.length - count
  const available = categories.filter(([, , test]) => items.some(test))
  return (
    <>
      <Actions history />
      <section class="recent-reports" aria-label="Recent reports">
        <div class="report-head">
          <h2>Recent reports</h2>
          {arrivals > 0 && (
            <button
              class="tiny"
              onClick={() => {
                focusFirst.current = true
                release()
              }}
            >
              Show {arrivals} new
            </button>
          )}
          <span class="sr-only" role="status">
            {news}
            {arrivals > 0 && " " + arrivals + (arrivals === 1 ? " new report is" : " new reports are") + " waiting."}
          </span>
        </div>
        {error && <p class="report-hint" role="status">Could not refresh reports. {error}</p>}
        {(items.length > 5 || filtering) && (
          <div class="report-tools">
            <div class="report-filters" role="group" aria-label="Filter reports">
              {filters.map(([id, label, test, short]) => {
                // Count waiting reports too. Choosing a filter shows them.
                const n = items.filter((item) => matches(item) && test(item)).length
                return (
                  <button key={id} class={id} aria-pressed={view.status === id} onClick={() => change({ status: id })}>
                    {short ? <><span class="full-label">{label}</span><span class="short-label">{short}</span></> : label}{" "}
                    {(id === "attention" || id === "active") && n > 0 && <b>{n}</b>}
                  </button>
                )
              })}
            </div>
            <label class="search">
              <Icon name="find" size={16} />
              <input
                type="search"
                aria-label="Search reports"
                placeholder="Search reports"
                value={view.query}
                onInput={(e) => change({ query: e.currentTarget.value })}
              />
            </label>
            {(available.length > 1 || view.kind) && (
              <select aria-label="Report type" value={view.kind} onChange={(e) => change({ kind: e.currentTarget.value })}>
                <option value="">All types</option>
                {available.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            )}
          </div>
        )}
        {filtering && (
          <p class="report-hint">
            <span role="status">{found.length} of {rows.length} reports.</span>{" "}
            {view.status === "attention" && "A report leaves this list once a newer one repeats the checks that did not pass. "}
            <button class="link" onClick={() => change(initial)}>Clear filters</button>
          </p>
        )}
        {found.length ? (
          <ul class="report-list" ref={list}>
            {found.slice(0, count).map((item) => <Row key={item.id} item={item} />)}
          </ul>
        ) : (
          filtering && (
            <p class="report-empty">
              {view.query.trim() || view.kind ? "No reports match these filters."
                : view.status === "attention" ? "No recent report needs attention."
                : view.status === "active" ? "Nothing is running right now."
                : "No recent report passed."}
            </p>
          )
        )}
        {found.length > start && (
          <div class="report-more">
            <button
              ref={more}
              class="link"
              onClick={() => {
                collapsed.current = left <= 0
                change({ count: left <= 0 ? undefined : left <= step ? found.length : count + step })
              }}
            >
              {left <= 0 ? "Show fewer reports" : left <= step ? "Show all " + found.length + " reports" : "Show " + step + " more reports"}
            </button>
            {left > 0 && count > start && (
              <button
                class="link"
                onClick={() => {
                  collapsed.current = true
                  more.current?.focus({ preventScroll: true })
                  change({ count: undefined })
                }}
              >
                Show fewer reports
              </button>
            )}
          </div>
        )}
        {items.length >= listed && left <= 0 && (
          <p class="report-hint">Only the latest {listed} reports are listed here.</p>
        )}
      </section>
    </>
  )
}
