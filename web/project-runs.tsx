import type { RefObject } from "preact"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks"
import { modes, search } from "../src/history-view.ts"
import type { Catalog, Listing, Verdict } from "../src/model.ts"
import {
  isActive, mergeResults, resultTime, runTitle, withOlder,
  type Entry, type Report, type ReportEntry, type RunEntry,
} from "../src/result-list.ts"
import type { RunReport } from "../src/verify/records.ts"
import { isDeployment } from "../src/verify/site-notes.ts"
import type { Activity, activityLimit, olderLimit } from "../src/work/activity.ts"
import { applies } from "./collections.tsx"
import { resultsLink } from "./stability-links.ts"
import { api, displayDate, duration, Icon, Mark, message, Notice, statuses, targetLabel, type Open } from "./ui.tsx"
import { count, runReport } from "./verify-shared.tsx"

type Status = Entry["status"]
const listed: typeof activityLimit = 300
const deepest: typeof olderLimit = 2000
const step = 30

const kinds = { project: "Project", collection: "Collection", environment: "Website or API", android: "Android" }
const has = (item: Report, kind: keyof typeof kinds) => "targets" in item && item.targets.some((t) => t.kind === kind)
const isSuite = (item: Report) => "targets" in item && item.targets.length > 1 && isDeployment(item.targets[0])

function reportKind(item: Report) {
  if (!("targets" in item)) return item.trial ? "Private trial" : "Project run"
  if (isSuite(item)) return "Suite report"
  if (item.targets.length > 1) return "Combined report"
  const kind = item.targets[0]?.kind
  return kind === "environment" || !kind ? "Report" : kinds[kind] + " report"
}
const link = (e: Entry) =>
  "run" in e ? "#runs/" + e.id : "targets" in e.report ? runReport(e.id) : "#projects/" + e.id

// Always say what a row is. A single run must not read like a release result.
function scope(e: Entry) {
  if ("run" in e) {
    const { run, parent } = e
    return [parent ? "Run in " + parent.title : "Single run", targetLabel(run.target), run.saved, run.mode && modes[run.mode]]
      .filter(Boolean)
      .join(" · ")
  }
  const item = e.report
  const about = "targets" in item
    ? [item.targets.map((t) => (isSuite(item) || t.title === item.title ? t.id : t.title)).join(", ")]
    : [item.project !== item.title && item.project, item.commit]
  return [reportKind(item), ...about].filter(Boolean).join(" · ")
}

export function state(status: Status) {
  if (status === "queued") return "Queued"
  if (status === "stopping") return "Stopping…"
  if (status === "interrupted") return "Interrupted"
  if (status === "finished") return "Finished"
  return status === "review" ? "Needs review" : statuses[status]
}
// Opening a report checks its evidence again, which can change the answer.
export const recorded = (status: Status) =>
  !isActive(status) && status !== "interrupted" && status !== "finished"
const spoken = (e: Entry) => state(e.status) + ("report" in e && !e.report.unreadable && recorded(e.status) ? " when recorded" : "")
export function tone(status: Status): Verdict {
  if (status === "queued" || status === "finished") return "cancelled"
  if (status === "stopping") return "running"
  return status === "interrupted" ? "inconclusive" : status
}

// One passing check says nothing the status does not.
function passed({ counts }: Listing) {
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0
  return total > 1 || (total && !counts.pass) ? counts.pass + " of " + count(total, "check") + " passed" : ""
}
const repeats = { pass: "Passed", fail: "Failed", review: "Needs review" }
function detail(e: Entry) {
  const newer = e.newer && repeats[e.newer.status] + " in a newer "
  if ("run" in e) {
    if (e.run.mark?.correction) return "Expectation withdrawn"
    if (isActive(e.status)) return e.run.coverage.required ? e.run.coverage.reached + " of " + e.run.coverage.required + " reached" : ""
    return newer ? newer + "run" : passed(e.run)
  }
  const item = e.report
  if (item.progress) return item.progress
  if (item.unreadable) return "Saved report could not be verified"
  if ("withdrawn" in item && item.withdrawn) return "Expectation withdrawn"
  if (item.changed) return "A newer report ran a changed test"
  if (newer) return newer + "report"
  if (item.status === "interrupted") return "No final result"
  if ("targets" in item && item.targets.length > 1) {
    const open = item.targets.filter((t) => t.status && t.status !== "pass").map((t) => t.title)
    if (open.length)
      return open.slice(0, 2).join(", ") + (open.length > 2 ? " and " + (open.length - 2) + " more" : "") + " did not pass"
  }
  const { passed: done, total } = item.checks ?? { passed: 0, total: 0 }
  return total > 1 || (total && !done) ? done + " of " + count(total, has(item, "android") && !isSuite(item) ? "step" : "check") + " passed" : ""
}

// Repeat the same selection, or choose checks again when nothing was recorded.
function again({ report: item }: ReportEntry) {
  if (!("targets" in item) || isActive(item.status) || item.unreadable) return
  if (item.repeatable) return { label: "Run again", href: runReport(item.id) + "/repeat" }
  const [only, other] = item.targets
  if (other || !only || !isDeployment(only)) return
  return { label: "Choose checks", href: "#runs/" + (only.kind === "android" ? "android/" : "deployment/") + only.id }
}

function when(date: string) {
  const age = Date.now() - Date.parse(date)
  if (age < 0 || age >= 86_400_000)
    return displayDate(date) + (new Date(date).getFullYear() === new Date().getFullYear() ? "" : " " + new Date(date).getFullYear())
  if (age < 60_000) return "Just now"
  return age < 3_600_000 ? Math.floor(age / 60_000) + " min ago" : Math.floor(age / 3_600_000) + " h ago"
}

const types: [id: string, label: string, test: (e: Entry) => boolean][] = [
  ["reports", "Reports", (e) => "report" in e],
  ["runs", "Single runs", (e) => "run" in e],
  ["web", "Websites and APIs", (e) => "run" in e || has(e.report, "environment")],
  ["android", "Android", (e) => "report" in e && has(e.report, "android")],
  ["suite", "Release suites", (e) => "report" in e && isSuite(e.report)],
  ["project", "Projects", (e) => "report" in e && (!("targets" in e.report) || has(e.report, "project"))],
]
const filters: [id: string, label: string, test: (e: Entry) => boolean, short?: string][] = [
  ["all", "All", () => true],
  ["attention", "Needs attention", (e) => e.attention, "Attention"],
  ["active", "Active", (e) => isActive(e.status)],
  ["pass", "Passed", (e) => e.status === "pass"],
  ["pinned", "Pinned", () => true],
]

// Match an ID only from its start. Any short number occurs inside some ID.
function matcher(query: string) {
  const words = search(query)
  const prefix = query.trim().toLowerCase()
  const run = (r: Listing) =>
    (prefix.length > 3 && r.id.startsWith(prefix)) ||
    words([r.target, r.saved, r.goal, r.mark?.title, r.mark?.note, state(r.verdict), statuses[r.verdict],
      r.mode && modes[r.mode], r.previous && "Recheck"])
  const entry = (e: Entry) =>
    (prefix.length > 3 && e.id.startsWith(prefix)) ||
    words([e.title, scope(e), spoken(e), detail(e), ...types.filter(([, , test]) => test(e)).map(([, label]) => label),
      ..."report" in e && "targets" in e.report ? e.report.targets.flatMap((t) => [kinds[t.kind], t.id, t.title]) : []]) ||
    ("run" in e && run(e.run))
  return { run, entry }
}

// Opening a result and coming back returns to the same list.
type View = { query: string; status: string; kind: string; count: number }
const initial: View = { query: "", status: "all", kind: "", count: step }
let remembered = initial
const expanded = new Set<string>()
type Snapshot = { reports: Activity; runs: Listing[]; links?: RunReport[] }
let loaded: Snapshot | undefined
let older: Activity = []

// Coming back from a result finds its row again, wherever it was in the list.
let left: string | undefined
let from = ""
addEventListener("hashchange", (e) => (from = new URL(e.oldURL).hash))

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

function useResults(data: Catalog, list: RefObject<HTMLElement>) {
  const [snapshot, setSnapshot] = useState(loaded)
  const [tail, setTail] = useState(older)
  const [error, setError] = useState("")
  const [news, setNews] = useState("")
  // Without the reports nobody can tell which runs belong to one.
  const partial = !snapshot && !!error
  const { entries, pinned } = useMemo(() => {
    const { reports, runs, links } = snapshot ?? { reports: [], runs: error ? data.runs : [], links: undefined }
    return mergeResults(withOlder(reports, tail), runs, links)
  }, [snapshot, tail, partial && data.runs])
  const [order, setOrder] = useState(() => entries.map((e) => e.id))
  const current = useRef(entries)
  const arriving = useRef(true)
  useEffect(() => {
    document.addEventListener("visibilitychange", rememberLook)
    return () => document.removeEventListener("visibilitychange", rememberLook)
  }, [])
  useEffect(() => {
    const request = new AbortController()
    // Read the links after the runs, so a run never appears without its report.
    Promise.all([
      api<Activity>("work/activity", undefined, request.signal),
      api<RunReport[]>("work/run-reports", undefined, request.signal),
    ])
      .then(([reports, links]) => {
        loaded = { reports, runs: data.runs, links }
        setSnapshot(loaded)
        setError("")
      })
      .catch((e) => {
        if (!request.signal.aborted) setError(message(e))
      })
    return () => request.abort()
  }, [data])
  useLayoutEffect(() => {
    if (current.current === entries) return
    const before = new Map(current.current.map((e) => [e.id, e.status]))
    current.current = entries
    const first = arriving.current
    arriving.current = false
    const ended = entries.filter((e) => {
      const status = before.get(e.id)
      return status && isActive(status) && !isActive(e.status)
    })
    if (ended.length) setNews(ended.slice(0, 3).map((e) => e.title + ". " + spoken(e)).join(". "))
    // Someone who just arrived should see the current list, not the last one.
    if (first || !inUse(list.current)) setOrder(entries.map((e) => e.id))
  }, [entries])
  async function loadOlder() {
    try {
      older = await api<Activity>("work/activity/older")
      setTail(older)
      setOrder((order) => {
        const known = new Set(order)
        return [...order, ...older.flatMap((r) => (known.has(r.id) ? [] : [r.id]))]
      })
    } catch (e) {
      setError(message(e))
    }
  }
  // An older report can be removed while its own page is open.
  useEffect(() => {
    if (older.length) void loadOlder()
  }, [])
  const byId = new Map(entries.map((e) => [e.id, e]))
  const placed = new Set(order)
  return {
    entries,
    pinned,
    rows: order.flatMap((id) => byId.get(id) ?? []),
    waiting: entries.filter((e) => !placed.has(e.id)),
    release: () => setOrder(entries.map((e) => e.id)),
    loading: !snapshot && !error,
    partial,
    more: !tail.length && (snapshot?.reports.length ?? 0) >= listed,
    capped: tail.length >= deepest,
    loadOlder,
    error,
    news,
  }
}

function ChildRun({ run }: { run: Listing }) {
  const name = run.mark?.title || run.saved || runTitle(run)
  return (
    <li>
      <a href={"#runs/" + run.id}>
        <span class="result-state"><Mark value={run.verdict} decorative /> {state(run.verdict)}</span>
        <span class="result-child"><b>{name}</b> <span>{targetLabel(run.target)}</span></span>
        <span class="result-took">{run.durationMs === undefined ? "" : duration(run.durationMs)}</span>
      </a>
    </li>
  )
}

function Row({ entry: e, hits, partial, open }: { entry: Entry; hits?: Listing[]; partial: boolean; open: Open }) {
  const [all, setAll] = useState(expanded.has(e.id))
  const at = resultTime(e)
  const finished = at === e.ended
  const note = detail(e)
  const about = partial ? scope(e).replace("Single run", "Run") : scope(e)
  const runs = "report" in e ? e.runs : []
  const shown = all ? runs : (hits ?? [])
  const next = "report" in e ? again(e) : undefined
  const series = "report" in e && "series" in e.report ? e.report.series : undefined
  const repeat = "run" in e && e.run.ended && !e.run.mark?.correction
  const toggle = () => {
    if (all) expanded.delete(e.id)
    else expanded.add(e.id)
    setAll(!all)
  }
  return (
    <li class={"result " + tone(e.status) + (e.attention ? " attention" : "")}>
      <a
        class="result-link"
        href={link(e)}
        onClick={() => {
          opened.add(e.id)
          left = e.id
        }}
      >
        <span class="result-state">
          {e.status === "queued" ? (
            <span class="mark cancelled"><Icon name="time" size={13} /></span>
          ) : (
            <Mark value={tone(e.status)} decorative />
          )}
          <span>{state(e.status)}{"report" in e && !e.report.unreadable && recorded(e.status) && <small> when recorded</small>}</span>
        </span>
        <span class="result-name">
          <strong title={e.title}>{e.title}</strong>
          {"run" in e && e.run.mark?.pinned && <span class="pin-mark" title="Pinned"><Icon name="pin" size={14} /><span class="sr-only">Pinned</span></span>}
          {e.ended && e.ended > since && !opened.has(e.id) && <span class="result-new">New</span>}
        </span>
        <span class="result-scope" title={about}>{about}</span>
        {note && <span class="result-note" title={note}>{note}</span>}
        <time dateTime={at} title={(finished ? "Finished " : "Started ") + displayDate(at)}>
          {finished ? when(at) : "Started " + when(at).replace("Just", "just")}
        </time>
      </a>
      {series && (
        <a
          class="link result-series"
          href={resultsLink(series.reports, series.runs)}
          title={"Run " + series.number + " of " + series.runs + " in one series. Compare them."}
          aria-label={"Stability · " + series.number + " of " + series.runs + " · " + e.title}
          onClick={() => (left = e.id)}
        >
          Stability · {series.number} of {series.runs}
        </a>
      )}
      {(!!runs.length || next || repeat) && (
        <div class="result-actions">
          {!!runs.length && (all || hits?.length !== runs.length) && (
            <button
              class="link"
              aria-expanded={hits && !all ? undefined : all}
              aria-label={(hits && !all ? "All " : "") + count(runs.length, "run") + " in " + e.title}
              onClick={toggle}
            >
              {hits && !all ? "All " : ""}{count(runs.length, "run")} <Icon name={all ? "down" : "right"} size={14} />
            </button>
          )}
          {next && <a class="link" href={next.href} aria-label={next.label + " · " + e.title}>{next.label}</a>}
          {repeat && (
            <button class="link" aria-label={"Run again · " + e.title} onClick={() => open({ previous: e.id })}>Run again</button>
          )}
        </div>
      )}
      {!!shown.length && (
        <ul class="result-runs" aria-label={(all ? "Runs in " : "Matching runs in ") + e.title}>
          {shown.map((run) => <ChildRun key={run.id} run={run} />)}
        </ul>
      )}
    </li>
  )
}

function Empty({ data, open }: { data: Catalog; open: Open }) {
  return (
    <div class="empty">
      <img height="50" width="50" src="/mark.svg" alt="" />
      <h2>No results yet</h2>
      <p>Test a website, API or Android app. Every report and run appears here.</p>
      <div class="row wrap">
        <a class="btn primary" href="#apps">Choose an app</a>
        <button class="btn" onClick={() => open({ input: data.exampleRequest })}>Try the offline example</button>
      </div>
    </div>
  )
}

const collectionPrefix = "collection:"
export function ResultsPage({ data, open }: { data: Catalog; open: Open }) {
  const list = useRef<HTMLUListElement>(null)
  const results = useResults(data, list)
  const { entries, pinned, rows, waiting, release, error, news } = results
  const [view, setView] = useState(remembered)
  const [busy, setBusy] = useState(false)
  const focusRow = useRef<number>()
  useLayoutEffect(() => {
    if (focusRow.current === undefined) return
    // Older reports can match nothing new. Then stay at the end of the list.
    const links = list.current?.querySelectorAll<HTMLElement>(".result-link")
    const row = links?.[focusRow.current] ?? (busy ? undefined : links?.[links.length - 1])
    if (!row && busy) return
    row?.focus({ preventScroll: focusRow.current > 0 })
    focusRow.current = undefined
  })
  useLayoutEffect(() => {
    const row = left && from.includes(left) && list.current?.querySelector<HTMLElement>('.result-link[href$="' + left + '"]')
    left = undefined
    if (!row) return
    row.focus({ preventScroll: true })
    const { top, bottom } = row.getBoundingClientRect()
    if (top < 0 || bottom > innerHeight) row.scrollIntoView({ block: "center" })
  }, [])
  function change(next: Partial<View>) {
    remembered = { ...view, count: step, ...next }
    setView(remembered)
    if (next.count !== undefined) return
    focusRow.current = undefined
    release()
  }

  const collection = view.kind.startsWith(collectionPrefix) ? view.kind.slice(collectionPrefix.length) : undefined
  const known = !collection || collection === "*" || data.collections.some((g) => g.id === collection)
  const kind = types.find(([id]) => id === view.kind)?.[2]
  const query = view.query.trim()
  const match = useMemo(() => matcher(view.query), [view.query])
  // Return which runs explain why a report is listed when it does not match itself.
  const visible = (e: Entry): { entry: Entry; hits?: Listing[] } | undefined => {
    if (kind && !kind(e)) return
    let runs = "report" in e ? e.runs : [e.run]
    let own = true
    if (collection && known) {
      const inside = runs.filter((r) => applies(data.collections, collection, { run: r.id }))
      const target = "report" in e && "targets" in e.report && e.report.targets.some((t) => t.kind === "collection" && (collection === "*" || t.id === collection))
      if (collection === "*") {
        if (target || inside.length < runs.length) return
      } else if (!target) {
        if (!inside.length) return
        own = inside.length === runs.length
        runs = inside
      }
    }
    if (query && !match.entry(e)) {
      runs = "report" in e ? runs.filter(match.run) : []
      if (!runs.length) return
      own = false
    }
    return { entry: e, hits: own ? undefined : runs }
  }
  const status = filters.find(([id]) => id === view.status)![2]
  const filtering = !!(query || view.kind || view.status !== "all")
  const source = view.status === "pinned" ? pinned : rows
  const found = source.filter(status).flatMap((e) => visible(e) ?? [])
  const arrivals = view.status === "pinned" ? 0 : waiting.filter((e) => status(e) && visible(e)).length
  const rest = found.length - view.count
  const tools = entries.length > 5 || filtering || !!pinned.length
  const available = types.filter(([, , test]) => entries.some(test))

  return (
    <section class="page results" aria-label="Results">
      <div class="results-head">
        <h1>Results</h1>
        <div>
          <a class="link" href="#runs/history">Deployment history</a>
        </div>
      </div>
      {error && (
        <Notice kind="error">
          {results.partial
            ? "Could not load reports. " + error + " Runs are listed below, including any that belong to a report."
            : "Could not refresh results. " + error + " This list may be out of date."}
        </Notice>
      )}
      {results.loading ? <p class="muted" role="status">Loading results…</p> : !entries.length ? !error && <Empty data={data} open={open} /> : (
        <>
          <p class="results-hint">A report covers every check you selected. A single run covers only its own check.</p>
          {tools && (
            <div class="result-tools">
              <div class="result-filters" role="group" aria-label="Filter results">
                {filters.map(([id, label, test, short]) => {
                  // Count waiting results too. Choosing a filter shows them.
                  const n = id === "attention" || id === "active" || id === "pinned"
                    ? (id === "pinned" ? pinned : entries).filter((e) => test(e) && visible(e)).length
                    : 0
                  if (id === "pinned" && !pinned.length && view.status !== id) return
                  return (
                    <button key={id} class={id} aria-pressed={view.status === id} onClick={() => change({ status: id })}>
                      {short ? <><span class="full-label">{label}</span><span class="short-label">{short}</span></> : label}{" "}
                      {n > 0 && <b>{n}</b>}
                    </button>
                  )
                })}
              </div>
              <label class="search">
                <Icon name="find" size={16} />
                <input
                  type="search"
                  aria-label="Search results"
                  placeholder="Search results"
                  value={view.query}
                  onInput={(e) => change({ query: e.currentTarget.value })}
                />
              </label>
              <select aria-label="Type or collection" value={known ? view.kind : ""} onChange={(e) => change({ kind: e.currentTarget.value })}>
                <option value="">All types</option>
                {available.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                {!!data.collections.length && (
                  <optgroup label="Collections">
                    <option value={collectionPrefix + "*"}>Not in a collection</option>
                    {data.collections.map((g) => <option key={g.id} value={collectionPrefix + g.id}>{g.title}</option>)}
                  </optgroup>
                )}
              </select>
            </div>
          )}
          <div class="result-status">
            {filtering && (
              <p>
                <span role="status">{found.length} of {view.status === "pinned" ? count(pinned.length, "pinned run") : count(entries.length, "result")}.</span>{" "}
                {view.status === "attention" && "A result leaves this list once a newer one repeats the checks that did not pass. "}
                <button class="link" onClick={() => change(initial)}>Clear filters</button>
              </p>
            )}
            <span class="sr-only" role="status">
              {news}
              {arrivals > 0 && " " + arrivals + (arrivals === 1 ? " new result is" : " new results are") + " waiting."}
            </span>
          </div>
          {/* It takes no room, so nothing moves under a pointer or while reading. */}
          {arrivals > 0 && (
            <div class="result-arrivals">
              <button
                class="tiny"
                onClick={() => {
                  focusRow.current = 0
                  release()
                }}
              >
                Show {arrivals} new
              </button>
            </div>
          )}
          {found.length ? (
            <ul class="result-list" ref={list}>
              {found.slice(0, view.count).map(({ entry, hits }) => (
                <Row key={entry.id} entry={entry} hits={hits} partial={results.partial} open={open} />
              ))}
            </ul>
          ) : (
            <p class="result-empty">
              {query || view.kind ? "No results match these filters."
                : view.status === "attention" ? "Nothing needs attention."
                : view.status === "active" ? "Nothing is running right now."
                : view.status === "pinned" ? "No pinned runs."
                : "Nothing has passed yet."}
            </p>
          )}
          <div class="result-more">
            {rest > 0 ? (
              <button
                class="btn"
                onClick={() => {
                  focusRow.current = view.count
                  change({ count: view.count + step })
                }}
              >
                Show {Math.min(step, rest)} more
              </button>
            ) : results.more && view.status !== "pinned" && view.kind !== "runs" ? (
              <button
                class="btn"
                disabled={busy}
                onClick={async () => {
                  // This button goes away, so continue at the first added row.
                  focusRow.current = found.length
                  setBusy(true)
                  await results.loadOlder()
                  setBusy(false)
                }}
              >
                {busy ? "Loading…" : "Load older reports"}
              </button>
            ) : results.capped && <p>Only the latest {deepest.toLocaleString("en-GB")} reports are listed here.</p>}
          </div>
        </>
      )}
    </section>
  )
}
